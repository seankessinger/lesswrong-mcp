import { describe, expect, it } from "vitest";
import { DATE_FIELDS, UNREADABLE_DATE, readForumDates, usableDate } from "../../src/forum/dates";

describe("readForumDates (the one place a forum date is read)", () => {
  it("keeps a text date in the forum's form within the years a query can carry", () => {
    for (const d of ["2024-05-03T00:00:00.000Z", "2009-01-01T00:00:00Z", "2019-02-14T10:00:00.123+01:00", "1000-01-01T00:00:00.000Z", "9998-12-31T23:59:59.999Z"]) {
      expect(usableDate(d)).toBe(true);
    }
  });

  it("rejects numbers, other text forms and years at or past either edge", () => {
    for (const d of [1_714_608_000_000, "2024-05-03", "May 3, 2024", "1.5", "+010000-01-01T00:00:00.000Z", "-000001-01-01T00:00:00.000Z",
      "+275760-09-13T00:00:00.000Z", "9999-06-01T00:00:00.000Z", "0000-01-01T00:00:00.000Z", "2024-13-40T00:00:00.000Z", {}, true]) {
      expect(usableDate(d)).toBe(false);
    }
  });

  it("marks every unusable date field at any depth; a null stays null only where null means not set", () => {
    const answer = {
      results: [
        { _id: "a", postedAt: "+010000-01-01T00:00:00.000Z", curatedDate: null, lastEditedAt: 5, title: "+010000-01-01T00:00:00.000Z" },
        { _id: "b", postedAt: null, contents: { editedAt: "2024-05-03T00:00:00.000Z" }, user: { createdAt: "yesterday" } },
      ],
      cutoff: null,
    };
    expect(readForumDates(answer)).toEqual({
      results: [
        { _id: "a", postedAt: UNREADABLE_DATE, curatedDate: null, lastEditedAt: UNREADABLE_DATE, title: "+010000-01-01T00:00:00.000Z" },
        { _id: "b", postedAt: UNREADABLE_DATE, contents: { editedAt: "2024-05-03T00:00:00.000Z" }, user: { createdAt: UNREADABLE_DATE } },
      ],
      cutoff: null,
    });
    expect(Number.isNaN(Date.parse(UNREADABLE_DATE))).toBe(true);
  });
});

describe("DATE_FIELDS covers every Date field the server's queries select", () => {
  /** Every field name the forum's schema types as Date (or a list of dates), on any object type. */
  const schemaDateFields = async (): Promise<Set<string>> => {
    const { forumSchema } = await import("../schema");
    const { isObjectType, getNamedType } = await import("graphql");
    const names = new Set<string>();
    for (const type of Object.values(forumSchema.getTypeMap())) {
      if (!isObjectType(type) || type.name.startsWith("__")) continue;
      for (const f of Object.values(type.getFields())) if (getNamedType(f.type).name === "Date") names.add(f.name);
    }
    return names;
  };

  it("each field the forum's schema types as Date and the query templates name is read by the step", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    const dateFields = await schemaDateFields();
    const dir = new URL("../../src/forum/templates/", import.meta.url);
    // Only the query text names fields; "date" appears in the templates' comments and code, never as a field selected. Queries
    // written outside the templates, and aliases, are checked by type in the tests below and on every request a test sends.
    const code = readdirSync(dir).map((n) => readFileSync(new URL(n, dir), "utf8").replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, "")).join("\n");
    // `date` is the schema's name of some Date fields, and the templates' word for a date literal (`str(bound, "date")`): never selected.
    const selected = [...dateFields].filter((n) => n !== "date" && new RegExp(`\\b${n}\\b`).test(code));
    expect(selected.length).toBeGreaterThan(5);
    expect(selected.filter((n) => !DATE_FIELDS.has(n))).toEqual([]);
  });

  it("each Date field of every catalogued request arrives under a key the step reads, aliases and fragments included", async () => {
    const { parse } = await import("graphql");
    const { documentFor } = await import("../../src/forum/templates/op");
    const { CATALOG } = await import("../support/templateCatalog");
    const { dateViolations } = await import("../support/schemaCheck");
    let checked = 0;
    for (const entry of CATALOG) {
      const ops = entry.build();
      const doc = parse(documentFor(ops[0]!.template, ops));
      expect(dateViolations(doc), entry.name).toEqual([]);
      checked += 1;
    }
    expect(checked).toBeGreaterThan(10);
  });

  it("a Date field under an alias, or one the step does not list, is caught by type, not by name", async () => {
    const { parse } = await import("graphql");
    const { dateViolations } = await import("../support/schemaCheck");
    const { lintGraphql } = await import("../support/lint");
    const { forumSchema } = await import("../schema");
    const { getNamedType, isObjectType } = await import("graphql");
    const post = forumSchema.getType("Post");
    if (!isObjectType(post)) throw new Error("the schema has no Post type");
    const unlisted = Object.values(post.getFields()).find((f) => getNamedType(f.type).name === "Date" && !DATE_FIELDS.has(f.name))?.name;
    expect(unlisted).toBeDefined();
    const query = `query Q { p: post(selector: {_id: "uMQ3cqWDPHhjtiesc"}, allowNull: true) { result { _id published: postedAt ${unlisted} postedAt } } }`;
    const expected = [
      "date-field Post.postedAt arrives as published, which the date step does not read",
      `date-field Post.${unlisted} arrives as ${unlisted}, which the date step does not read`,
    ];
    expect(dateViolations(parse(query))).toEqual(expected);
    // The request lint, which the fake forum runs on every request any test sends, reports it too.
    expect(lintGraphql(parse(query), { confirmed: new Set() })).toEqual(expect.arrayContaining(expected));
    // And the step itself would indeed pass the aliased date through unread.
    expect(readForumDates({ published: "+010000-01-01T00:00:00.000Z" })).toEqual({ published: "+010000-01-01T00:00:00.000Z" });
  });
});

import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";
import { gqlEntry, rawPostCard, searchEntry } from "../support/builders";
import type { FixtureEntry } from "../support/fixtures";
import type { SearchHit } from "../../src/types";

// A form is named in quotes as every other quoted echo is (`inQuotes`): a backslash in it is escaped (a double quote never
// reaches a form), so the subject, the request echo and each verdict line name it alike.
const FAMILIES = ["search", "posts", "comments", "revisions", "users"] as const;
const hit = (id: string, body: string, postedAt = "2015-01-01T00:00:00.000Z"): SearchHit => ({ objectID: id, _id: id, title: "T", postedAt, body, af: false });
const postsFound = (query: string, hits: SearchHit[], nbHits = hits.length, page?: number): FixtureEntry =>
  searchEntry({ index: "posts_oldest_first", query, ...(page !== undefined && { page }) }, { hits, nbHits }, "escape");
const noComments = (query: string): FixtureEntry => searchEntry({ index: "comments_oldest_first", query }, { hits: [], nbHits: 0 }, "escape");
const hydrated = (...ids: string[]): FixtureEntry =>
  gqlEntry({ root: "posts", view: "default", terms: { exactPostIds: ids } }, { results: ids.map((_id) => rawPostCard({ _id, title: "T" })) }, "escape");
const run = async (forms: string[], extra: FixtureEntry[]) => (await createHarness({ families: FAMILIES, extra }).call("first_use", { forms })).text;

describe("first_use names a form holding a backslash escaped", () => {
  it("the subject, the echo (searched as) and the empty line", async () => {
    const out = await run(["a\\b", "c\\d"], [
      searchEntry({ index: "posts_oldest_first" }, { hits: [], nbHits: 0 }, "escape"),
      searchEntry({ index: "comments_oldest_first" }, { hits: [], nbHits: 0 }, "escape"),
    ]);
    expect(out.split("\n")[0]).toBe('first_use — "a\\\\b" (also: "c\\\\d")');
    expect(out).toContain('forms ["a\\\\b" (searched as "a b"), "c\\\\d" (searched as "c d")]');
    expect(out).toContain('The forum\'s search found no post or comment using "a\\\\b" (or the other forms).');
  });
  it("a loose form: the echo and the empty line", async () => {
    const out = await run(["Goodhart's\\law"], [
      searchEntry({ index: "posts_oldest_first" }, { hits: [], nbHits: 0 }, "escape"),
      searchEntry({ index: "comments_oldest_first" }, { hits: [], nbHits: 0 }, "escape"),
    ]);
    expect(out).toContain('forms ["Goodhart\'s\\\\law" (searched loosely)]');
    expect(out).toContain('No post or comment the forum\'s search found holds "Goodhart\'s\\\\law" as written.');
  });
  it("the quoted-only line", async () => {
    const out = await run(["zorblax\\quux"], [
      postsFound('"zorblax quux"', [hit("quotedHit00000001", "> the zorblax\\quux here\n\nMy reply.")]), noComments('"zorblax quux"'), hydrated("quotedHit00000001"),
    ]);
    expect(out).toContain('The forum\'s search found "zorblax\\\\quux" only inside quoted passages (1 hit)');
  });
  it("the line for hits read without the phrase", async () => {
    const other = (k: number) => hit(`otherHit000000${k}0`, "zorblax and quux apart", `202${k}-06-01T00:00:00.000Z`);
    const out = await run(["zorblax\\quux"], [
      postsFound('"zorblax quux"', [other(2)], 500, 0), postsFound('"zorblax quux"', [other(3)], 500, 1), noComments('"zorblax quux"'),
    ]);
    expect(out).toContain('None of the oldest hits read holds "zorblax\\\\quux" as an exact phrase.');
  });
  it("the other apostrophe form and a possessive form", async () => {
    const plain = await run(["Newcomb\\problem"], [postsFound('"Newcomb problem"', [hit("NewcombPossHit001", "Newcomb's\\problem again.")]), noComments('"Newcomb problem"')]);
    expect(plain).toContain('Not counted (only a possessive form of "Newcomb\\\\problem"): 1 hit.');
    const possessive = await run(["Newcomb's\\problem"], [
      searchEntry({ index: "posts_oldest_first" }, { hits: [hit("NewcombPlainHit01", "Newcomb\\problem again.")], nbHits: 1 }, "escape"),
      searchEntry({ index: "comments_oldest_first" }, { hits: [], nbHits: 0 }, "escape"),
    ]);
    expect(possessive).toContain('Not counted (only the other apostrophe form, "Newcomb\\\\problem"): 1 hit.');
  });
});

describe("search labels a hit without the possessive with the form escaped", () => {
  it("matches without the possessive", async () => {
    const h = createHarness({ families: ["posts", "comments", "joins", "users", "tags", "sequences", "search"], extra: [
      searchEntry({ index: "posts" }, { hits: [hit("NewcombPlainHit01", "Newcomb\\problem again.")], nbHits: 1 }, "escape"), hydrated("NewcombPlainHit01"),
    ] });
    const out = (await h.call("search", { phrases: ["Newcomb's\\problem"] })).text;
    expect(out).toContain('matches without the possessive ("Newcomb\\\\problem")');
  });
});

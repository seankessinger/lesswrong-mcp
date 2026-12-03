// find, request 2: a part the forum fails (one alias error) fails only the items that read it. Each such item prints a
// Partial line saying how to read it again; the other items are listed (S5a-1).
import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";
import { manyTagHitsFor } from "../support/builders";
import { printedCursor } from "../support/requests";

const FAMS = ["posts", "users", "tags", "sequences", "search", "comments"] as const;
const AGI_RUIN = "AGI Ruin: A List of Lethalities";

describe("find: one part of request 2 failing", () => {
  it("a forum error on one tag hit's alias keeps the post item's candidates; the tag item says it was not read", async () => {
    const h = createHarness({
      families: FAMS,
      extra: [{ source: "S5a", match: { root: "tag", id: "compInSupTag00001" }, error: { message: "Internal server error" } }],
    });
    const out = await h.call("find", { items: [{ kind: "post", query: AGI_RUIN }, { kind: "tag", query: "mech interp" }] });
    expect(out.isError).toBe(false);
    expect(out.text).toContain("post_id uMQ3cqWDPHhjtiesc");
    expect(out.text).toContain(
      'Item 2 · tag "mech interp"\n  Partial: candidates unavailable (forum_error: The forum returned an error while reading the candidates (Internal server error). Try again later). Call find again with this item to read it.\n',
    );
    // Neither the failed hit nor the item's other hits are listed, so no best match is claimed from a part of them.
    expect(out.text).not.toContain("compInSupTag00001");
    expect(out.text).not.toContain("56yXXrcxRjrQs6z9R");
    expect(out.text).not.toMatch(/No candidates match: tag/);
  });

  it("the collections listing failing fails the sequence item only", async () => {
    const h = createHarness({
      families: FAMS,
      extra: [{ source: "S5a", match: { root: "collections", view: "default" }, error: { message: "Something went wrong" } } as never],
    });
    const out = await h.call("find", { items: [{ kind: "sequence", query: "Map and Territory" }, { kind: "post", query: AGI_RUIN }] });
    expect(out.isError).toBe(false);
    expect(out.text).toContain('Item 1 · sequence "Map and Territory"\n  Partial: candidates unavailable (forum_error:');
    expect(out.text).toContain("post_id uMQ3cqWDPHhjtiesc");
  });

  it("a forum error on a user item's slug guess fails that item only", async () => {
    const h = createHarness({
      families: FAMS,
      extra: [{ source: "S5a", match: { root: "GetUserBySlug", args: { slug: "eliezer_yudkowsky" } }, error: { message: "Internal server error" } } as never],
    });
    const out = await h.call("find", { items: [{ kind: "user", query: "Eliezer Yudkowsky" }, { kind: "post", query: AGI_RUIN }] });
    expect(out.isError).toBe(false);
    expect(out.text).toContain('Item 1 · user "Eliezer Yudkowsky"\n  Partial: candidates unavailable (forum_error:');
    expect(out.text).toContain("post_id uMQ3cqWDPHhjtiesc");
  });

  it("a collection identifier with the listing failing is its Partial line, not its bare echo", async () => {
    const h = createHarness({
      families: FAMS,
      extra: [{ source: "S5a", match: { root: "collections", view: "default" }, error: { message: "Something went wrong" } } as never],
    });
    const out = await h.call("find", { items: [{ kind: "sequence", query: "https://www.lesswrong.com/rationality" }, { kind: "post", query: AGI_RUIN }] });
    expect(out.isError).toBe(false);
    expect(out.text).toContain('Item 1 · sequence "https://www.lesswrong.com/rationality"\n  Partial: candidates unavailable (forum_error:');
    expect(out.text).not.toContain("collection_slug rationality");
    expect(out.text).toContain("post_id uMQ3cqWDPHhjtiesc");
  });

  it("a caller's mistake in request 2 (a commented_on slug two posts hold) is still the call's bad_input, not a Partial line", async () => {
    const h = createHarness({ families: FAMS });
    const out = await h.call("find", { items: [{ kind: "user", query: "Paul Christiano", commented_on: "duplicate-slug" }, { kind: "post", query: AGI_RUIN }] });
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/^Error \(bad_input\): commented_on: the slug "duplicate-slug" names more than one post/);
    expect(out.text).not.toContain("Partial:");
  });

  it("on a continuation the item's line is printed again from its category alone, never as an empty result", async () => {
    const h = createHarness({
      families: FAMS,
      extra: [
        ...manyTagHitsFor("alignment", 10),
        { source: "S5a", match: { root: "tag", id: "compInSupTag00001" }, error: { message: "Internal server error" } },
      ],
    });
    const first = (await h.call("find", { items: [{ kind: "tag", query: "alignment" }, { kind: "tag", query: "mech interp" }], max_tokens: 2000 })).text;
    expect(first).toContain("More available");
    expect(first).not.toContain('Item 2 · tag "mech interp"');
    let out = first;
    while (out.includes("More available")) out = (await h.call("find", { cursor: printedCursor(out), max_tokens: 2000 })).text;
    expect(out).toContain('Item 2 · tag "mech interp"\n  Partial: candidates unavailable (forum_error). Call find again with this item to read it.\n');
    expect(out).not.toMatch(/No candidates match: tag "mech interp"/);
  });
});

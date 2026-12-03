// find, request 3: the commented_on discussion failing to load fails only the item that needs it. That item prints the
// Partial line (no candidate, no "No candidates match"); the other items are listed (A5, as S5a-1 for request 2).
import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";
import { manyTagHitsFor, paulCommentsOnAgiRuin } from "../support/builders";
import { printedCursor } from "../support/requests";

const FAMS = ["posts", "users", "tags", "sequences", "search", "comments"] as const;
const AGI_RUIN = "AGI Ruin: A List of Lethalities";
const PARTIAL = /Partial: candidates unavailable \(forum_error: [^\n]*\)\. Call find again with this item to read it\./;

/** The forum answers 500 to every GraphQL request after the first (request 3 and its one transient retry). */
function failForest(h: ReturnType<typeof createHarness>): void {
  let n = 0;
  h.forum.inject({ endpoint: "graphql", when: () => ++n >= 2, status: 500, times: 2 });
}

describe("find: the commented_on discussion failing", () => {
  it("keeps the post item and gives the commenter item a Partial line", async () => {
    const h = createHarness({ families: FAMS, extra: paulCommentsOnAgiRuin() });
    failForest(h);
    const out = await h.call("find", { items: [{ kind: "post", query: AGI_RUIN }, { kind: "user", query: "Paul Christiano", commented_on: "item:1" }] });
    expect(out.isError).toBe(false);
    expect(h.forum.requests.map((r) => r.endpoint)).toEqual(["search", "graphql", "graphql", "graphql"]);
    expect(out.text).toContain("post_id uMQ3cqWDPHhjtiesc");
    const item2 = out.text.slice(out.text.indexOf('Item 2 · user "Paul Christiano"'));
    expect(item2.split("\n")[0]).toBe('Item 2 · user "Paul Christiano"');   // no "commenters of post_id … first"
    expect(item2.split("\n")[1]).toMatch(new RegExp(`^  ${PARTIAL.source}$`));
    expect(out.text).not.toContain("paulfchristiano");
    expect(out.text).not.toContain("No candidates match: user");
    expect(out.text).not.toContain("commented on this post");
  });

  it("two items on the same failed discussion both get the Partial line; it is not read twice", async () => {
    const h = createHarness({ families: FAMS, extra: paulCommentsOnAgiRuin() });
    failForest(h);
    const out = await h.call("find", { items: [
      { kind: "post", query: AGI_RUIN },
      { kind: "user", query: "Paul Christiano", commented_on: "item:1" },
      { kind: "user", query: "ChristianKl", commented_on: "item:1" },
    ] });
    expect(out.isError).toBe(false);
    expect(h.forum.requests.map((r) => r.endpoint)).toEqual(["search", "graphql", "graphql", "graphql"]);
    expect(out.text.match(new RegExp(PARTIAL.source, "g"))).toHaveLength(2);
    expect(out.text).toContain("post_id uMQ3cqWDPHhjtiesc");
  });

  it("a continuation prints the item's line again from its category alone", async () => {
    const h = createHarness({ families: FAMS, extra: [...manyTagHitsFor("alignment", 10), ...paulCommentsOnAgiRuin()] });
    failForest(h);
    const items = [{ kind: "tag", query: "alignment" }, { kind: "post", query: AGI_RUIN }, { kind: "user", query: "Paul Christiano", commented_on: "item:2" }];
    let out = (await h.call("find", { items, max_tokens: 2000 })).text;
    expect(out).toContain("More available");
    expect(out).not.toContain('Item 3 · user "Paul Christiano"');
    while (out.includes("More available") && !out.includes('Item 3 · user "Paul Christiano"')) {
      out = (await h.call("find", { cursor: printedCursor(out), max_tokens: 2000 })).text;
    }
    expect(out).toContain('Item 3 · user "Paul Christiano"\n  Partial: candidates unavailable (forum_error). Call find again with this item to read it.\n');
    expect(out).not.toContain("No candidates match: user");
  });
});

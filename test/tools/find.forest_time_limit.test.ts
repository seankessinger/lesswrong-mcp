// find, request 3: the commented_on discussion stopped at the 40 s mark (its one transient retry refused, or the request
// itself unable to start) fails only the item that needs it, as a forum failure there does: that item prints the Partial line
// and the other items are listed (S7-1).
import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";
import { paulCommentsOnAgiRuin } from "../support/builders";

const FAMS = ["posts", "users", "tags", "sequences", "search", "comments"] as const;
const AGI_RUIN = "AGI Ruin: A List of Lethalities";
const ITEMS = [{ kind: "post", query: AGI_RUIN }, { kind: "user", query: "Paul Christiano", commented_on: "item:1" }];
const PARTIAL = "  Partial: candidates unavailable (timeout: find ran out of time before its next forum request could go out (no new request starts after 40 s of a call): earlier answers were slow, or it waited behind other calls (the server sends one request at a time, at least 3 s apart). Try again, make fewer calls at once, or narrow the request). Call find again with this item to read it.";

function item2(text: string): string[] {
  return text.slice(text.indexOf('Item 2 · user "Paul Christiano"')).split("\n");
}

describe("find: the commented_on discussion stopped at the 40 s mark", () => {
  it("a transient 500 whose retry would start after 40 s keeps the post item; the user item has the Partial line", async () => {
    const h = createHarness({ families: FAMS, extra: paulCommentsOnAgiRuin() });
    // Request 2 is answered at 37 s; request 3 answers 500 and its one retry would start past the mark.
    h.forum.inject({ endpoint: "graphql", when: () => h.forum.requests.length === 2, delayMs: 37_000 });
    h.forum.inject({ endpoint: "graphql", when: () => h.forum.requests.length === 3, status: 500 });
    const out = await h.call("find", { items: ITEMS });
    expect(h.forum.requests.map((r) => r.endpoint)).toEqual(["search", "graphql", "graphql"]);
    expect(out.isError).toBe(false);
    expect(out.text).toContain("post_id uMQ3cqWDPHhjtiesc");
    expect(item2(out.text)[0]).toBe('Item 2 · user "Paul Christiano"');
    expect(item2(out.text)[1]).toBe(PARTIAL);
    expect(out.text).not.toContain("No candidates match: user");
    expect(out.text).not.toContain("paulfchristiano");
  });

  it("request 3 that cannot start after the 40 s mark keeps the post item; the user item has the Partial line", async () => {
    const h = createHarness({ families: FAMS, extra: paulCommentsOnAgiRuin() });
    h.forum.inject({ endpoint: "graphql", when: () => h.forum.requests.length === 2, delayMs: 41_000 });
    const out = await h.call("find", { items: ITEMS });
    expect(h.forum.requests.map((r) => r.endpoint)).toEqual(["search", "graphql"]);
    expect(out.isError).toBe(false);
    expect(out.text).toContain("post_id uMQ3cqWDPHhjtiesc");
    expect(item2(out.text)[1]).toBe(PARTIAL);
    expect(out.text).not.toContain("No candidates match: user");
  });
});

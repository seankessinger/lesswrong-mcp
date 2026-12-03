import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";
import { printedCursor } from "../support/requests";
import { rawCommentList, rawPostRef } from "../support/builders";

// F-r15: list_comments site-wide sort top pages by offset; a comment cut by max_tokens (always the first item of its page)
// resumes at a stored character offset with no check that the next page's first comment is the one that was cut
// (the D-r14-1 pattern, guarded for get_feed only).
const FAMILIES = ["users", "posts", "comments", "lists", "joins"] as const;
const words = (tag: string, n: number) => Array.from({ length: n }, (_, w) => `${tag}w${w}`).join(" ");
const mk = (i: number, score: number, n: number) => rawCommentList({
  _id: `TopSlc${String(i).padStart(11, "0")}`, postedAt: `2024-03-1${i}T00:00:00.000Z`, baseScore: score,
  post: rawPostRef({ _id: "uMQ3cqWDPHhjtiesc" }), postId: "uMQ3cqWDPHhjtiesc",
  contents: { markdown: words(`k${i}`, n), wordCount: n } as never,
});
const body = (rows: unknown[]) => JSON.stringify({ data: { t: { results: rows } } });
const isTop = (b: string) => b.includes("allRecentComments") && b.includes("top");

describe("list_comments sort top: a comment cut by max_tokens, the ranking changed before the next page", () => {
  it("does not show another comment's text from the middle as the rest of the cut one", async () => {
    const h = createHarness({ families: FAMILIES });
    const rows = [mk(0, 100, 1500), mk(1, 90, 1500), mk(2, 80, 1500)];
    h.forum.inject({ endpoint: "graphql", when: isTop, times: 1, body: body(rows) });
    const one = await h.call("list_comments", { sort: "top", date_from: "2024-03-01", date_to: "2024-03-31", limit: 3, max_tokens: 2000 });
    expect(one.text).toContain("comment_id TopSlc00000000000");
    expect(one.text).not.toContain("k1w0 ");
    expect(one.text).not.toContain("k0w1499");      // comment 0 is cut inside
    // Ten minutes later (raw cache gone) comment 1 has overtaken comment 0.
    h.clock.advance(10 * 60_000);
    const reranked = [mk(1, 120, 1500), mk(0, 100, 1500), mk(2, 80, 1500)];
    h.forum.inject({ endpoint: "graphql", when: isTop, times: 5, body: body(reranked) });
    const two = await h.call("list_comments", { cursor: printedCursor(one.text)!, max_tokens: 2000 });
    const firstWord = two.text.indexOf("k1w");
    const header = two.text.indexOf("comment_id TopSlc00000000001");
    // Comment 1's words must not appear before its own header (as the "rest" of comment 0).
    expect(firstWord === -1 || (header !== -1 && header < firstWord)).toBe(true);
  });
});

describe("list_comments sort new (keyset): a comment cut by max_tokens is deleted before the next page", () => {
  it("does not show the next comment's text from the middle as the rest of the cut one", async () => {
    const h = createHarness({ families: FAMILIES });
    const isNew = (b: string) => b.includes("allRecentComments") && b.includes("new");
    const rows = [mk(2, 100, 1500), mk(1, 90, 1500), mk(0, 80, 1500)];
    h.forum.inject({ endpoint: "graphql", when: isNew, times: 1, body: body(rows).replace('"t"', '"l"') });
    const one = await h.call("list_comments", { date_from: "2024-03-01", date_to: "2024-03-31", limit: 3, max_tokens: 2000 });
    expect(one.text).toContain("comment_id TopSlc00000000002");
    expect(one.text).not.toContain("k2w1499");
    h.clock.advance(10 * 60_000);
    h.forum.inject({ endpoint: "graphql", when: isNew, times: 5, body: body(rows.slice(1)).replace('"t"', '"l"') });
    const two = await h.call("list_comments", { cursor: printedCursor(one.text)!, max_tokens: 2000 });
    const firstWord = two.text.indexOf("k1w");
    const header = two.text.indexOf("comment_id TopSlc00000000001");
    expect(firstWord === -1 || (header !== -1 && header < firstWord)).toBe(true);
  });
});

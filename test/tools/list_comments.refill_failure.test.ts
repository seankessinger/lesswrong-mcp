// list_comments, light sets: a refill hydrate the forum fails keeps the rows already read; the page says the comments after
// them are unavailable (a Partial line) and its cursor reads the refill's rows again.
import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";
import { printedCursor } from "../support/requests";
import { gqlEntry, rawCommentLight, rawCommentList, rawPostRef } from "../support/builders";

const EY = "nmk3nLpQE89dMRzzN";
const FAMILIES = ["users", "posts", "comments", "lists", "joins"] as const;

describe("list_comments: a light set's refill failing", () => {
  const light = [
    rawCommentLight({ _id: "GapTopA0000000001", baseScore: 90, userId: EY, postedAt: "2025-01-01T00:00:00.000Z" }),
    rawCommentLight({ _id: "GapOnHiddenPost01", baseScore: 80, userId: EY, postedAt: "2025-01-02T00:00:00.000Z" }),
    rawCommentLight({ _id: "GapTopB0000000001", baseScore: 70, userId: EY, postedAt: "2025-01-03T00:00:00.000Z" }),
    rawCommentLight({ _id: "GapTopC0000000001", baseScore: 60, userId: EY, postedAt: "2025-01-04T00:00:00.000Z" }),
  ];
  const doc = (id: string, baseScore: number, hidden = false) =>
    rawCommentList({ _id: id, userId: EY, baseScore, ...(hidden && { post: { ...rawPostRef(), rejected: true } }) });
  const extra = [
    gqlEntry({ root: "comments", view: "allRecentComments", terms: { userId: EY, sortBy: "new" }, limit: 2000 }, { results: light, totalCount: 4 }, "list_comments.refill_failure"),
    gqlEntry({ root: "comments", view: "default", terms: { commentIds: ["GapTopA0000000001", "GapOnHiddenPost01"] } },
      { results: [doc("GapTopA0000000001", 90), doc("GapOnHiddenPost01", 80, true)] }, "list_comments.refill_failure"),
    gqlEntry({ root: "comments", view: "default", terms: { commentIds: ["GapTopB0000000001"] } }, { results: [doc("GapTopB0000000001", 70)] }, "list_comments.refill_failure"),
    gqlEntry({ root: "comments", view: "default", terms: { commentIds: ["GapTopB0000000001", "GapTopC0000000001"] } },
      { results: [doc("GapTopB0000000001", 70), doc("GapTopC0000000001", 60)] }, "list_comments.refill_failure"),
  ];

  it("keeps the row read, says the rest is unavailable, and the cursor reads the refill's rows again", async () => {
    const h = createHarness({ families: FAMILIES, extra });
    // The refill's hydrate answers 500 twice (the request and its one transient retry).
    h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("GapTopB0000000001"), status: 500, times: 2 });
    const out = await h.call("list_comments", { user: "eliezer_yudkowsky", sort: "top", limit: 2 });
    expect(out.isError).toBe(false);
    expect(out.text).toContain("comment_id GapTopA0000000001");
    expect(out.text).not.toContain("GapTopB0000000001");
    expect(out.text).not.toContain("GapOnHiddenPost01");
    expect(out.text).toMatch(/^Partial: comments after 1 unavailable \(forum_error: /m);
    expect(out.text.split("\n").at(-1)).toMatch(/^More available: call list_comments with cursor "c_[A-Za-z0-9_-]{22}" \(next: items 2–3\)\. Order can shift between pages as votes arrive\.$/);
    const next = await h.call("list_comments", { cursor: printedCursor(out.text) });
    expect(next.text).toContain("comment_id GapTopB0000000001");
    expect(next.text).toContain("comment_id GapTopC0000000001");
    expect(next.text).not.toContain("GapTopA0000000001");
    expect(next.text).not.toContain("Partial:");
  });
  it("a page max_tokens cuts before the failed refill leaves its Partial line out and continues after its last row", async () => {
    const long = "Long body text about alignment. ".repeat(150);
    const body = (id: string, baseScore: number, hidden = false) =>
      rawCommentList({ _id: id, userId: EY, baseScore, contents: { html: `<p>${long}</p>`, markdown: long, plaintextMainText: long, wordCount: 2000 } as never,
        ...(hidden && { post: { ...rawPostRef(), rejected: true } }) });
    const set = [
      gqlEntry({ root: "comments", view: "allRecentComments", terms: { userId: EY, sortBy: "new" }, limit: 2000 }, { results: light, totalCount: 4 }, "list_comments.refill_failure"),
      gqlEntry({ root: "comments", view: "default", terms: { commentIds: ["GapTopA0000000001", "GapOnHiddenPost01", "GapTopB0000000001"] } },
        { results: [body("GapTopA0000000001", 90), body("GapOnHiddenPost01", 80, true), body("GapTopB0000000001", 70)] }, "list_comments.refill_failure"),
      gqlEntry({ root: "comments", view: "default", terms: { commentIds: ["GapOnHiddenPost01", "GapTopB0000000001", "GapTopC0000000001"] } },
        { results: [body("GapOnHiddenPost01", 80, true), body("GapTopB0000000001", 70), body("GapTopC0000000001", 60)] }, "list_comments.refill_failure"),
    ];
    const h = createHarness({ families: FAMILIES, extra: set });
    h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("GapTopC0000000001"), status: 500, times: 2 });
    const out = await h.call("list_comments", { user: "eliezer_yudkowsky", sort: "top", limit: 3, max_tokens: 2000 });
    expect(out.isError).toBe(false);
    expect(out.text).toContain("comment_id GapTopA0000000001");
    expect(out.text).not.toContain("comment_id GapTopB0000000001");
    expect(out.text).not.toContain("Partial:");
    expect(out.text.split("\n").at(-1)).toMatch(/^More available: /);
    const next = await h.call("list_comments", { cursor: printedCursor(out.text), max_tokens: 2000 });
    expect(next.text).toContain("comment_id GapTopB0000000001");
    expect(next.text).not.toContain("comment_id GapTopA0000000001");
  });
  it("a page holding every row read, the last one cut only because of the Partial line, keeps the line", async () => {
    // A's length is where the page fits A whole without the Partial line but not with it.
    const long = "Long body text about alignment. ".repeat(148);
    const mk = (id: string, baseScore: number, hidden = false) =>
      rawCommentList({ _id: id, userId: EY, baseScore, contents: { html: `<p>${long}</p>`, markdown: long, plaintextMainText: long, wordCount: 740 } as never,
        ...(hidden && { post: { ...rawPostRef(), rejected: true } }) });
    const h = createHarness({ families: FAMILIES, extra: [
      gqlEntry({ root: "comments", view: "allRecentComments", terms: { userId: EY, sortBy: "new" }, limit: 2000 }, { results: light.slice(0, 3), totalCount: 3 }, "list_comments.refill_failure"),
      gqlEntry({ root: "comments", view: "default", terms: { commentIds: ["GapTopA0000000001", "GapOnHiddenPost01"] } },
        { results: [mk("GapTopA0000000001", 90), mk("GapOnHiddenPost01", 80, true)] }, "list_comments.refill_failure"),
      gqlEntry({ root: "comments", view: "default", terms: { commentIds: ["GapTopB0000000001"] } }, { results: [mk("GapTopB0000000001", 70)] }, "list_comments.refill_failure"),
    ] });
    h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("GapTopB0000000001"), status: 500, times: 2 });
    const out = await h.call("list_comments", { user: "eliezer_yudkowsky", sort: "top", limit: 2, max_tokens: 2000 });
    expect(out.isError).toBe(false);
    expect(out.text).toContain("comment_id GapTopA0000000001");
    expect(out.text).toMatch(/^Partial: comments after 1 unavailable \(forum_error: /m);
    expect(out.text.split("\n").at(-1)).toMatch(/^More available: /);
    const next = await h.call("list_comments", { cursor: printedCursor(out.text), max_tokens: 20000 });
    expect(next.text).toContain("comment_id GapTopB0000000001");
    expect(next.text).not.toContain("Partial:");
  });
});

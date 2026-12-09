import { it, expect } from "vitest";
import { createHarness } from "../support/harness";
import { gqlEntry, rawCommentRef, rawPostFull, rawUserRef } from "../support/builders";

const FAMS = ["posts", "comments", "sequences", "users", "tags"] as const;
const pad = (n: number, w: number): string => String(n).padStart(w, "0");

// include_body false, a long reviews block continued with the cursor, and the post edited between the pages: the continuation
// shows no text at all, yet says "continuing at the same character position".
it("get_post: no 'continuing at the same character position' on a continuation that shows no text", async () => {
  const id = "manyReviewPost001";
  const rows = Array.from({ length: 50 }, (_, i) => ({
    ...rawCommentRef({ _id: `manyReviewCmnt${pad(i + 1, 3)}`, postId: id, af: false, user: rawUserRef({ _id: `manyReviewerU${pad(i + 1, 4)}`, slug: `reviewer-${i + 1}`, displayName: `Reviewer ${i + 1}` }) }),
    baseScore: 10, reviewingForReview: "2023",
  }));
  const doc = (version: string) => {
    const base = rawPostFull({ _id: id, title: "Reviewed", slug: "reviewed", reviewCount: 50 });
    return { ...base, contents: { ...base.contents, version } };
  };
  const h = createHarness({
    families: FAMS,
    extra: [
      gqlEntry({ root: "post", id }, { result: doc("1.0.0") }, "get_post.edited_note_no_text"),
      gqlEntry({ root: "comments", view: "reviews", terms: { postId: id }, limit: 50 }, { results: rows }, "get_post.edited_note_no_text"),
    ],
  });
  const p1 = await h.call("get_post", { post: id, include_body: false, max_tokens: 2000 });
  const cursor = /cursor "(c_[A-Za-z0-9_-]{22})"/.exec(p1.text)![1];
  expect(p1.text).toMatch(/next: reviews from \d+/);
  h.clock.advance(300_001);
  h.forum.inject({ endpoint: "graphql", when: (b) => b.includes(id) && b.includes("POST_FULL"), body: JSON.stringify({ data: { p: { result: doc("1.1.0") } } }) });
  const p2 = await h.call("get_post", { cursor, max_tokens: 2000 });
  expect(p2.text).toContain("Reviews (50):");
  expect(p2.text).not.toContain("continuing at the same character position");
});

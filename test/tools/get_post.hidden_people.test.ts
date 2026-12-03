import { describe, it, expect } from "vitest";
import { createHarness } from "../support/harness";
import { gqlEntry, rawCommentRef, rawPostFull, rawUserRef } from "../support/builders";

// get_post: the best answer and review lines of get_post name no anonymous, deleted or purged author.
const FAMS = ["posts", "comments", "sequences", "users", "tags"] as const;
const PURGED = rawUserRef({ _id: "purgedAnswerer001", slug: "purged-answerer", displayName: "PLANTED-purged", deleteContent: true });
const GONE = rawUserRef({ _id: "goneReviewer00001", slug: "gone-reviewer", displayName: "PLANTED-gone", deleted: true });
const ANON = rawUserRef({ _id: "anonReviewer00001", slug: "anon-reviewer", displayName: "PLANTED-anon" });
const LEAK = /PLANTED|purgedAnswerer001|purged-answerer|goneReviewer00001|gone-reviewer|anonReviewer00001|anon-reviewer/;

describe("get_post: best answer and reviews name no hidden author", () => {
  for (const [label, by] of [["purged", { user: PURGED }], ["anonymous", { user: ANON, hideAuthor: true }]] as const) {
    it(`a ${label} best answer's author is not named`, async () => {
      const id = "answeredQPost0001";
      const best = { ...rawCommentRef({ _id: "bestAnswerHid0001", postId: id, af: false, ...by }), baseScore: 5 };
      const h = createHarness({ families: FAMS, extra: [gqlEntry({ root: "post", id }, { result: rawPostFull({ _id: id, title: "Q", slug: "q", question: true, bestAnswer: best }) }, "test")] });
      const out = (await h.call("get_post", { post: id, include_body: false })).text;
      expect(out).toContain("Best answer: comment_id bestAnswerHid0001");
      expect(out).not.toMatch(LEAK);
    });
  }
  it("reviews by a deleted account and an anonymous reviewer name nobody", async () => {
    const id = "reviewedHidPost01";
    const rows = [{ ...rawCommentRef({ _id: "goneReviewHid0001", postId: id, af: false, user: GONE }), baseScore: 3, reviewingForReview: "2023" },
      { ...rawCommentRef({ _id: "anonReviewHid0001", postId: id, af: false, user: ANON, hideAuthor: true }), baseScore: 3, reviewingForReview: "2023" }];
    const h = createHarness({ families: FAMS, extra: [
      gqlEntry({ root: "post", id }, { result: rawPostFull({ _id: id, title: "Reviewed", slug: "reviewed", reviewCount: 2 }) }, "test"),
      gqlEntry({ root: "comments", view: "reviews", terms: { postId: id }, limit: 50 }, { results: rows }, "test")] });
    const out = (await h.call("get_post", { post: id, include_body: false })).text;

    expect(out).toContain("comment_id goneReviewHid0001");
    expect(out).toContain("comment_id anonReviewHid0001");
    expect(out).not.toMatch(LEAK);
  });
});

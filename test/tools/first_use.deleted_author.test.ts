import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";
import { gqlEntry, rawCommentList, rawPostCard, searchEntry } from "../support/builders";

const GONE = { _id: "goneAuthorUser001", slug: "zebulon-quartermain", displayName: "Zebulon Quartermain", deleted: true, deleteContent: false };

describe("first_use names a ruled-out hit by a deleted account that matched only on its author's name", () => {
  it("is counted, not named (as an anonymous one is)", async () => {
    const P = "zebulon quartermain";
    const cand = { objectID: "CandidatePost0001", _id: "CandidatePost0001", title: "Cand", postedAt: "2018-01-01T00:00:00.000Z", body: `As Zebulon Quartermain said.` };
    const gone = { objectID: "goneComment000001", _id: "goneComment000001", authorDisplayName: "Zebulon Quartermain", postedAt: "2015-01-01T00:00:00.000Z", body: "Nothing relevant at all." };
    const posted = Date.parse(cand.postedAt);
    const h = createHarness({ families: [], extra: [
      searchEntry({ index: "posts_oldest_first" }, { hits: [cand], nbHits: 1 }, "deleted author"),
      searchEntry({ index: "comments_oldest_first" }, { hits: [gone], nbHits: 1 }, "deleted author"),
      gqlEntry({ root: "posts", view: "default" }, { results: [rawPostCard({ _id: cand._id, title: cand.title, postedAt: cand.postedAt, af: false, tags: [] })] }, "deleted author"),
      gqlEntry({ root: "comment", id: gone._id }, { result: rawCommentList({ _id: gone._id, postedAt: gone.postedAt, userId: GONE._id, user: GONE }) }, "deleted author"),
      gqlEntry({ root: "revisions", view: "revisionsOnDocument", terms: { documentId: cand._id, before: new Date(posted + 5001).toISOString() } }, { results: [], totalCount: 0 }, "deleted author"),
      gqlEntry({ root: "revisions", view: "revisionsOnDocument", terms: { documentId: cand._id, after: new Date(posted + 5000).toISOString() } }, { results: [], totalCount: 0 }, "deleted author"),
    ] });
    const out = (await h.call("first_use", { forms: [P] })).text;
    expect(out).toContain("CandidatePost0001");
    expect(out).not.toContain("goneComment000001");
  });
});

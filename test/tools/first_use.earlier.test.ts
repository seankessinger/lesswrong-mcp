import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";
import { gqlEntry, rawPostCard, searchEntry } from "../support/builders";

// No candidate on the page is verified (its published version is not available). A hit dated AFTER the only candidate,
// which matched the search but not the phrase, should not be listed under "Earlier-looking hits ruled out".
describe("first_use: with no verified candidate, only hits dated before a checked candidate are earlier-looking", () => {
  it("a hit dated after every candidate is not called earlier-looking", async () => {
    const P = "zorblax quux";
    const cand = { objectID: "CandidatePost0001", _id: "CandidatePost0001", title: "Cand", postedAt: "2015-01-01T00:00:00.000Z", body: `I use the ${P} here.` };
    const later = { objectID: "LaterRejected0001", _id: "LaterRejected0001", title: "Later", postedAt: "2018-01-01T00:00:00.000Z", body: "Nothing relevant at all." };
    const posted = Date.parse(cand.postedAt);
    const h = createHarness({ families: [], extra: [
      searchEntry({ index: "posts_oldest_first", query: `"${P}"` }, { hits: [cand, later], nbHits: 2 }, "probe"),
      searchEntry({ index: "comments_oldest_first" }, { hits: [], nbHits: 0 }, "probe"),
      gqlEntry({ root: "posts", view: "default" }, { results: [
        rawPostCard({ _id: cand._id, title: cand.title, postedAt: cand.postedAt, af: false, tags: [] }),
        rawPostCard({ _id: later._id, title: later.title, postedAt: later.postedAt, af: false, tags: [] }),
      ] }, "probe"),
      gqlEntry({ root: "revisions", view: "revisionsOnDocument", terms: { documentId: cand._id, before: new Date(posted + 5001).toISOString() } }, { results: [], totalCount: 0 }, "probe"),
      gqlEntry({ root: "revisions", view: "revisionsOnDocument", terms: { documentId: cand._id, after: new Date(posted + 5000).toISOString() } }, { results: [], totalCount: 0 }, "probe"),
    ] });
    const out = (await h.call("first_use", { forms: [P] })).text;
    expect(out).toContain("published text not available");
    expect(out).not.toContain("matched the search but not the phrase");
  });
});

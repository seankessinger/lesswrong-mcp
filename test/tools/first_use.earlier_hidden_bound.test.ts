import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";
import { gqlEntry, rawPostCard, searchEntry } from "../support/builders";

// With no verified candidate, a checked candidate the hydrate drops (not publicly visible) does not count toward the
// earlier-looking bound: a rejected hit dated after the only shown candidate is not called earlier-looking.
describe("first_use: with no verified use, a hidden newer candidate does not widen the earlier-looking bound", () => {
  it("does not list a hit dated after every shown candidate as earlier-looking", async () => {
    const P = "zorblax quux";
    const cand = { objectID: "CandidatePost0001", _id: "CandidatePost0001", title: "Cand", postedAt: "2015-01-01T00:00:00.000Z", body: `I use the ${P} here.` };
    const rej = { objectID: "LaterRejected0001", _id: "LaterRejected0001", title: "Later", postedAt: "2017-01-01T00:00:00.000Z", body: "Nothing relevant at all." };
    const hid = { objectID: "HiddenCandida0001", _id: "HiddenCandida0001", title: "Hidden", postedAt: "2019-01-01T00:00:00.000Z", body: `Also ${P}.` };
    const posted = Date.parse(cand.postedAt);
    const h = createHarness({ families: [], extra: [
      searchEntry({ index: "posts_oldest_first", query: `"${P}"` }, { hits: [cand, rej, hid], nbHits: 3 }, "probe"),
      searchEntry({ index: "comments_oldest_first" }, { hits: [], nbHits: 0 }, "probe"),
      gqlEntry({ root: "posts", view: "default" }, { results: [
        rawPostCard({ _id: cand._id, title: cand.title, postedAt: cand.postedAt, af: false, tags: [] }),
        rawPostCard({ _id: rej._id, title: rej.title, postedAt: rej.postedAt, af: false, tags: [] }),
        rawPostCard({ _id: hid._id, title: hid.title, postedAt: hid.postedAt, af: false, tags: [], unlisted: true }),
      ] }, "probe"),
      gqlEntry({ root: "revisions", view: "revisionsOnDocument", terms: { documentId: cand._id, before: new Date(posted + 5001).toISOString() } }, { results: [], totalCount: 0 }, "probe"),
      gqlEntry({ root: "revisions", view: "revisionsOnDocument", terms: { documentId: cand._id, after: new Date(posted + 5000).toISOString() } }, { results: [], totalCount: 0 }, "probe"),
    ] });
    const out = (await h.call("first_use", { forms: [P] })).text;
    expect(out).not.toContain("HiddenCandida0001");
    expect(out).toContain("published text not available");
    expect(out).not.toContain("Earlier-looking hits ruled out");
  });
});

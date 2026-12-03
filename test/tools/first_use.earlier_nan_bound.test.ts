import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";
import { gqlEntry, rawPostCard, searchEntry } from "../support/builders";

// No verified use. Two checked candidates; the forum's record of the newer one has an unreadable postedAt (the search hit's
// date is readable). An anonymous rejected hit dated before both is counted, never named; it should still be counted.
describe("first_use: one undated candidate record does not erase the earlier-looking count", () => {
  it("counts the anonymous rejected hit dated before every candidate", async () => {
    const P = "zorblax quux";
    const a = { objectID: "CandidatePost0001", _id: "CandidatePost0001", title: "Cand A", postedAt: "2015-01-01T00:00:00.000Z", body: `I use the ${P} here.` };
    const b = { objectID: "CandidatePost0002", _id: "CandidatePost0002", title: "Cand B", postedAt: "2016-01-01T00:00:00.000Z", body: `Also the ${P}.` };
    const named = { objectID: "NamedRejected0001", _id: "NamedRejected0001", title: "Named", postedAt: "2013-01-01T00:00:00.000Z", body: "Nothing relevant." };
    const anon = { objectID: "AnonRejected00001", _id: "AnonRejected00001", title: "Anon", postedAt: "2014-01-01T00:00:00.000Z", body: "Nothing relevant either." };
    const posted = Date.parse(a.postedAt);
    const h = createHarness({ families: [], extra: [
      searchEntry({ index: "posts_oldest_first", query: `"${P}"` }, { hits: [named, anon, a, b], nbHits: 4 }, "probe"),
      searchEntry({ index: "comments_oldest_first" }, { hits: [], nbHits: 0 }, "probe"),
      gqlEntry({ root: "posts", view: "default" }, { results: [
        rawPostCard({ _id: a._id, title: a.title, postedAt: a.postedAt, af: false, tags: [] }),
        rawPostCard({ _id: b._id, title: b.title, postedAt: null as unknown as string, af: false, tags: [] }),
        rawPostCard({ _id: named._id, title: named.title, postedAt: named.postedAt, af: false, tags: [] }),
        rawPostCard({ _id: anon._id, title: anon.title, postedAt: anon.postedAt, af: false, tags: [], hideAuthor: true }),
      ] }, "probe"),
      gqlEntry({ root: "revisions", view: "revisionsOnDocument", terms: { documentId: a._id, before: new Date(posted + 5001).toISOString() } }, { results: [], totalCount: 0 }, "probe"),
      gqlEntry({ root: "revisions", view: "revisionsOnDocument", terms: { documentId: a._id, after: new Date(posted + 5000).toISOString() } }, { results: [], totalCount: 0 }, "probe"),
    ] });
    const out = (await h.call("first_use", { forms: [P] })).text;
    expect(out).toContain("NamedRejected0001");
    expect(out).toContain("1 other hit matched the search but not the phrase");
  });
});

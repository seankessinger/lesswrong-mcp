import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";
import { gqlEntry, rawPostCard, rawUserRef, searchEntry } from "../support/builders";

// With no verified candidate and a page cut by max_tokens, "earlier-looking" is judged against the candidates the page shows:
// a rejected hit dated after every shown candidate (though before one cut off the page) is not called earlier-looking.
describe("first_use: with no verified use, a page cut by max_tokens calls no hit after its candidates earlier-looking", () => {
  it("does not list a hit dated after every shown candidate as earlier-looking", async () => {
    const P = "zorblax quux";
    const long = (n: number) => `Title ${n} ` + "lorem ipsum dolor sit amet consectetur ".repeat(8);
    const id = (n: number) => `CandidatePost${String(n).padStart(4, "0")}`;
    const cands = Array.from({ length: 10 }, (_, i) => ({ objectID: id(i), _id: id(i), title: long(i), postedAt: `${2010 + i}-01-01T00:00:00.000Z`, body: `I use the ${P} here.` }));
    // Dated after the 1st candidate (2010) and before the last (2019).
    const rej = { objectID: "LaterRejected0001", _id: "LaterRejected0001", title: "Later rejected", postedAt: "2018-06-01T00:00:00.000Z", body: "Nothing relevant." };
    const hits = [...cands.slice(0, 9), rej, cands[9]!];
    const h = createHarness({ families: [], extra: [
      searchEntry({ index: "posts_oldest_first", query: `"${P}"` }, { hits, nbHits: hits.length }, "probe"),
      searchEntry({ index: "comments_oldest_first" }, { hits: [], nbHits: 0 }, "probe"),
      gqlEntry({ root: "posts", view: "default" }, { results: [
        ...cands.map((c) => rawPostCard({ _id: c._id, title: c.title, postedAt: c.postedAt, af: false, tags: [], coauthors: Array.from({ length: 6 }, (_, j) => rawUserRef({ _id: `Coauthor${j}xxxxxxxx`.slice(0, 17), slug: `coauthor-with-a-long-name-${j}`, displayName: `Coauthor With A Rather Long Display Name Number ${j}` })) })),
        rawPostCard({ _id: rej._id, title: rej.title, postedAt: rej.postedAt, af: false, tags: [] }),
      ] }, "probe"),
      ...cands.flatMap((c) => {
        const posted = Date.parse(c.postedAt);
        return [
          gqlEntry({ root: "revisions", view: "revisionsOnDocument", terms: { documentId: c._id, before: new Date(posted + 5001).toISOString() } }, { results: [], totalCount: 0 }, "probe"),
          gqlEntry({ root: "revisions", view: "revisionsOnDocument", terms: { documentId: c._id, after: new Date(posted + 5000).toISOString() } }, { results: [], totalCount: 0 }, "probe"),
        ];
      }),
    ] });
    const out = (await h.call("first_use", { forms: [P], max_tokens: 2000 })).text;
    // The page is cut: the 2019 candidate is not shown.
    expect(out).not.toContain(id(9));
    expect(out).not.toContain("LaterRejected0001");
    expect(out).not.toContain("Earlier-looking hits ruled out");
  });
});

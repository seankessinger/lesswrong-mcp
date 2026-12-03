import { describe, expect, it } from "vitest";
import { createHarness, expectClean } from "../support/harness";
import { gqlEntry, rawPostCard, rawRevRow, searchEntry } from "../support/builders";

/** Quoted-only earlier hits, then one post using the phrase (verified at publication). */
function world(quotedN: number, anonymousQuoted: boolean) {
  const P = "quoted phrase";
  const quoted = Array.from({ length: quotedN }, (_, k) => ({
    objectID: `QuoteOnlyPost${String(k).padStart(4, "0")}`, _id: `QuoteOnlyPost${String(k).padStart(4, "0")}`, title: `Quoted ${k}`,
    postedAt: `2010-01-${String(k + 1).padStart(2, "0")}T00:00:00.000Z`, body: `> the ${P} here\n\nMy reply to it.`,
  }));
  const used = { objectID: "UseItPost00000001", _id: "UseItPost00000001", title: "Used", postedAt: "2011-01-01T00:00:00.000Z", body: `I use the ${P} here.` };
  const posted = Date.parse(used.postedAt);
  return createHarness({ families: [], extra: [
    searchEntry({ index: "posts_oldest_first", query: `"${P}"` }, { hits: [...quoted, used], nbHits: quoted.length + 1 }, "quoted-only hits"),
    searchEntry({ index: "comments_oldest_first" }, { hits: [], nbHits: 0 }, "quoted-only hits"),
    gqlEntry({ root: "posts", view: "default" }, { results: [
      rawPostCard({ _id: used._id, title: used.title, postedAt: used.postedAt, af: false, tags: [] }),
      ...quoted.map((q) => rawPostCard({ _id: q._id, title: q.title, postedAt: q.postedAt, af: false, tags: [], hideAuthor: anonymousQuoted })),
    ] }, "quoted-only hits"),
    gqlEntry({ root: "revisions", view: "revisionsOnDocument", terms: { documentId: used._id, before: new Date(posted + 5001).toISOString() } },
      { results: [{ _id: "UseItRevision0001", version: "1.0.0", editedAt: used.postedAt, updateType: "initial" }], totalCount: 1 }, "quoted-only hits"),
    gqlEntry({ root: "revisions", view: "revisionsOnDocument", terms: { documentId: used._id, after: new Date(posted + 5000).toISOString() } }, { results: [], totalCount: 0 }, "quoted-only hits"),
    gqlEntry({ root: "revision", id: "UseItRevision0001" }, { result: { _id: "UseItRevision0001", documentId: used._id, fieldName: "contents", version: "1.0.0", editedAt: used.postedAt, wordCount: 6, markdown: `I use the ${P} here.` } }, "quoted-only hits"),
  ] });
}

describe("first_use: ruled-out hits that only quote the phrase are not counted as 'not the phrase'", () => {
  it("an anonymous hit that only quotes the phrase is not said to lack the phrase", async () => {
    const h = world(1, true);
    const out = (await h.call("first_use", { forms: ["quoted phrase"] })).text;
    expect(out).toContain('Earliest verified: post "Used"');
    expect(out).not.toContain("QuoteOnlyPost0000");
    expect(out).not.toContain("matched the search but not the phrase");
    expect(out).toContain("held the phrase only in a quoted passage");
    expectClean(h);
  });

  it("an 11th earlier quoted-only hit (past the 10 hydrated) is not said to lack the phrase", async () => {
    const h = world(11, false);
    const out = (await h.call("first_use", { forms: ["quoted phrase"] })).text;
    expect(out).toContain('Earliest verified: post "Used"');
    expect(out).not.toContain("matched the search but not the phrase");
    expect(out).toContain("held the phrase only in a quoted passage");
    expectClean(h);
  });
});

describe("first_use: a quoted-only hit dated after the checked candidate but before its re-dated use", () => {
  it("is not said to lack the phrase", async () => {
    const P = "quoted phrase";
    const id = "RedatedUsePost001";
    const postedAt = "2015-01-01T00:00:00.000Z";
    const posted = Date.parse(postedAt);
    const r0 = { _id: "RedatedUseRev0000", version: "1.0.0", editedAt: postedAt, updateType: "initial" as const };
    const r1 = { _id: "RedatedUseRev0001", version: "1.1.0", editedAt: "2020-01-01T00:00:00.000Z", updateType: "minor" as const };
    const quotedHit = { objectID: "QuoteOnlyLater001", _id: "QuoteOnlyLater001", title: "Quoted later", postedAt: "2017-01-01T00:00:00.000Z", body: `> the ${P} here\n\nMy reply.` };
    const h = createHarness({ families: [], extra: [
      searchEntry({ index: "posts_oldest_first", query: `"${P}"` }, { hits: [
        { objectID: id, _id: id, title: "Edited", postedAt, body: `Now I use the ${P} myself.` }, quotedHit,
      ], nbHits: 2 }, "quoted-only hits"),
      searchEntry({ index: "comments_oldest_first" }, { hits: [], nbHits: 0 }, "quoted-only hits"),
      gqlEntry({ root: "posts", view: "default" }, { results: [rawPostCard({ _id: id, title: "Edited", postedAt, af: false, tags: [] }), rawPostCard({ _id: quotedHit._id, title: quotedHit.title, postedAt: quotedHit.postedAt, af: false, tags: [] })] }, "quoted-only hits"),
      gqlEntry({ root: "revisions", view: "revisionsOnDocument", terms: { documentId: id, before: new Date(posted + 5001).toISOString() } }, { results: [r0], totalCount: 1 }, "quoted-only hits"),
      gqlEntry({ root: "revisions", view: "revisionsOnDocument", terms: { documentId: id, after: new Date(posted + 5000).toISOString() } },
        { results: [rawRevRow({ ...r1, documentId: id, collectionName: "Posts" })], totalCount: 1 }, "quoted-only hits"),
      gqlEntry({ root: "revision", id: r0._id }, { result: { ...r0, documentId: id, fieldName: "contents", wordCount: 3, markdown: "Nothing here yet." } }, "quoted-only hits"),
      gqlEntry({ root: "revision", id: r1._id }, { result: { ...r1, documentId: id, fieldName: "contents", wordCount: 6, markdown: `Now I use the ${P} myself.` } }, "quoted-only hits"),
    ] });
    const out = (await h.call("first_use", { forms: [P] })).text;
    expect(out).toContain("added by an edit on 2020-01-01");
    expect(out).not.toContain("matched the search but not the phrase");
    expect(out).toContain("held the phrase only in a quoted passage");
  });
});

describe("first_use: more hits than are read, the hits read only quoting the phrase", () => {
  it("does not say no hit read holds the phrase; it says none holds it in a writer's own words", async () => {
    const P = "zorblax quux";
    const hit = (k: number) => ({
      objectID: `QuoteOnlyPost${String(k).padStart(4, "0")}`, _id: `QuoteOnlyPost${String(k).padStart(4, "0")}`, title: `Q${k}`,
      postedAt: `2010-01-${String(k + 1).padStart(2, "0")}T00:00:00.000Z`, body: `> the ${P} here\n\nMy reply to it.`,
    });
    const h = createHarness({ families: [], extra: [
      searchEntry({ index: "posts_oldest_first", query: `"${P}"`, page: 0 }, { hits: [hit(0), hit(1)], nbHits: 500 }, "many quoting hits"),
      searchEntry({ index: "posts_oldest_first", query: `"${P}"`, page: 1 }, { hits: [hit(2)], nbHits: 500 }, "many quoting hits"),
      searchEntry({ index: "comments_oldest_first" }, { hits: [], nbHits: 0 }, "many quoting hits"),
      gqlEntry({ root: "posts", view: "default" }, { results: [0, 1, 2].map((k) => rawPostCard({ _id: hit(k)._id, title: hit(k).title, postedAt: hit(k).postedAt, af: false, tags: [] })) }, "many quoting hits"),
    ] });
    const out = (await h.call("first_use", { forms: [P] })).text;
    expect(out).not.toContain(`None of the oldest hits read holds "${P}" as an exact phrase.`);
    expect(out).toContain(`None of the oldest hits read holds "${P}" as an exact phrase in a writer's own words (3 hits held it only inside quoted passages).`);
  });
});

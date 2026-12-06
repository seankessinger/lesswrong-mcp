import { describe, it, expect } from "vitest";
import { searchHydrateOps } from "../../src/forum/templates/search";
import { documentFor } from "../../src/forum/templates/op";
import { estimateBytes } from "../../src/forum/search";
import { CAVEAT } from "../../src/render/messages";
import { createHarness, expectClean } from "../support/harness";
import { printedCursor } from "../support/requests";
import { ANON_AUTHOR, gqlEntry, rawCommentList, rawPostCard, rawSeqCard, rawUserCard, searchEntry } from "../support/builders";
import type { FixtureEntry } from "../support/fixtures";
import { searchUserManyHits } from "../support/tokenFixtures";
import type { SearchHit } from "../../src/types";

const FAMS = ["posts", "comments", "joins", "users", "tags", "sequences", "search"] as const;
const H = (extra: FixtureEntry[] = []) => createHarness({ families: FAMS, extra });
const call = async (args: Record<string, unknown>, h = H()) => ({ h, out: await h.call("search", args) });
const bodies = (h: ReturnType<typeof H>) => h.forum.requests.filter((r) => r.endpoint === "search").map((r) => JSON.parse(r.body));

describe("search", () => {
  it("search_hydrate: exact text of every kind's hydrate", () => {
    const ops = [...searchHydrateOps("post", ["uMQ3cqWDPHhjtiesc"]), ...searchHydrateOps("comment", ["HRDoDnHv8bvoW7oPZ"]), ...searchHydrateOps("user", ["nmk3nLpQE89dMRzzN"]),
      ...searchHydrateOps("tag", ["56yXXrcxRjrQs6z9R"]), ...searchHydrateOps("sequence", ["5g5TkQTe9rmPS5vvM"])];
    expect(documentFor("search_hydrate", ops).startsWith('query search_hydrate { p: posts(selector: {default: {exactPostIds: ["uMQ3cqWDPHhjtiesc"]}}, limit: 1) { results { ...POST_CARD } } c1: comment(selector: {_id: "HRDoDnHv8bvoW7oPZ"}, allowNull: true) { result { ...COMMENT_TREE post { ...POST_REF } tag { ...TAG_REF } parentComment { ...COMMENT_REF } } } u: users(selector: {usersByUserIds: {userIds: ["nmk3nLpQE89dMRzzN"]}}, limit: 1) { results { ...USER_CARD howOthersCanHelpMe { markdown } howICanHelpOthers { markdown } } } t1: tag(selector: {_id: "56yXXrcxRjrQs6z9R"}) { result { ...TAG_REF postCount parentTag { ...TAG_REF } } } s: sequences(selector: {default: {sequenceIds: ["5g5TkQTe9rmPS5vvM"]}}, limit: 1) { results { ...SEQ_CARD } } }')).toBe(true);
    expect(searchHydrateOps("post", [])).toEqual([]);
  });

  it("Q25 refused sorts per kind, with the reason", async () => {
    expect((await call({ kind: "sequence", query: "rationality", sort: "top" })).out.text)
      .toBe("Error (bad_input): sort: kind sequence can't be sorted by top (the forum's sequences index has no karma order). Use relevance, new or old.");
    expect((await call({ kind: "tag", query: "rationality", sort: "new" })).out.text)
      .toBe("Error (bad_input): sort: kind tag is sorted by relevance only (imported pages carry Arbital-era dates, and a page's karma is the likes on the page itself). Use relevance.");
  });
  it("facet-table refusals, with the reason", async () => {
    const t = async (a: Record<string, unknown>) => (await call(a)).out.text;
    expect(await t({ kind: "sequence", query: "x", user: "eliezer_yudkowsky" })).toBe("Error (bad_input): user: kind sequence can't be filtered by author. For a person's sequences use list_sequences {user}.");
    expect(await t({ kind: "user", query: "x", tag: "ai" })).toBe("Error (bad_input): tag: kind user can't be filtered by tag. Use kind post or comment.");
    expect(await t({ kind: "post", query: "x", post: "uMQ3cqWDPHhjtiesc" })).toBe('Error (bad_input): post: only kind comment can be filtered by post. Set kind "comment".');
    expect(await t({ kind: "tag", query: "x", af_only: true })).toBe("Error (bad_input): af_only: wiki pages have no AF status. Remove af_only for kind tag.");
    expect(await t({ kind: "user", query: "x", date_from: "2024" })).toBe("Error (bad_input): date_from: kind user has no posting date to filter. Dates filter kinds post and comment only.");
  });
  it("Q39 search takes one tag", async () => {
    expect((await call({ query: "x", tag: ["ai", "rationality"] })).out.text).toMatch(/^Error \(bad_input\): tag: /);
  });
  it("query or phrases is required unless a filter is combined with sort new, old or top", async () => {
    expect((await call({})).out.text).toBe("Error (bad_input): query: give query or phrases. Or combine a filter (user, tag, post) with sort new, old or top to list everything matching the filters.");
    const { h } = await call({ user: "eliezer_yudkowsky", sort: "new" });
    expect(bodies(h)[0].options).toEqual({ emptyStringSearchResults: "default" });
    expect(bodies(h)[0].queries[0]).toMatchObject({ indexName: "posts_newest_first", params: { query: "", hitsPerPage: 10, page: 0, facetFilters: [["userId:nmk3nLpQE89dMRzzN"]] } });
  });
  it("a query with no letter or digit left after sanitizing counts as absent: without phrases or a filter listing it is refused, and nothing is sent", async () => {
    for (const query of ["'", "-"]) {
      const { h, out } = await call({ query });
      expect(out.text).toBe(`Error (bad_input): query: ${JSON.stringify(query)} leaves nothing to search for (no letters or digits). Give words to search for, or use phrases.`);
      expect(h.forum.requests).toHaveLength(0);
    }
  });
  it("¶8 a query that is not well-formed text is refused before anything is sent", async () => {
    const { h, out } = await call({ query: "ab\u{D800}" });
    expect(out.text).toBe("Error (bad_input): query: contains a character that is not valid text (an unpaired surrogate). Remove it and try again.");
    expect(h.forum.requests).toHaveLength(0);
  });
  it("Q29 a loose phrase with a date sort: every word required, hits read in date order and checked exactly", async () => {
    const query = "GPT 4.5 GPT 4.5 GPT 4.5 GPT 4.5";
    const { h, out } = await call({ phrases: ["GPT-4.5"], sort: "new" }, H([
      searchEntry({ index: "posts_newest_first", query }, { hits: [
        { objectID: "gpt45Loose0000001", _id: "gpt45Loose0000001", title: "Model Versions", postedAt: "2026-03-01T00:00:00.000Z", body: "GPT 4 and 5" },
        { objectID: "gpt45Exact0000001", _id: "gpt45Exact0000001", title: "GPT-4.5 Is Out", postedAt: "2025-03-01T00:00:00.000Z", body: "GPT-4.5 is out" },
      ], nbHits: 2 }, "§5.2"),
      gqlEntry({ root: "posts", view: "default", terms: { exactPostIds: ["gpt45Loose0000001", "gpt45Exact0000001"] } },
        { results: [rawPostCard({ _id: "gpt45Exact0000001", title: "GPT-4.5 Is Out" }), rawPostCard({ _id: "gpt45Loose0000001", title: "Model Versions" })] }, "§6.1"),
    ]));
    expect(bodies(h)[0].queries[0]).toMatchObject({ indexName: "posts_newest_first", params: { query } });
    expect(out.text).toContain("post_id gpt45Exact0000001");
    expect(out.text).not.toContain("post_id gpt45Loose0000001");
    expect(out.text).toContain("1 of the first 2 hits contain the exact phrase");
  });
  it("Q29 loose mode: sent as plain words, every hit checked exactly, k of m reported", async () => {
    const { h, out } = await call({ phrases: ["GPT-4.5"] });
    expect(bodies(h)[0].queries[0].params.query).toBe("GPT 4.5");
    expect(out.text).toContain("post_id gpt45Exact0000001");
    expect(out.text).not.toContain("gpt45Loose0000001");
    expect(out.text).toContain("1 of the first 2 hits contain the exact phrase");
  });
  it("Q135 a word with an apostrophe is searched as written, unquoted, and the other form is labelled", async () => {
    const { h, out } = await call({ phrases: ["Newcomb's problem"] });
    expect(bodies(h)[0].queries[0].params.query).toBe("Newcomb's problem");
    expect(out.text).toContain("searched as: Newcomb's problem");
    expect(out.text).toContain('matches without the possessive ("Newcomb problem")');
  });
  it("Q135 a hit with only the other apostrophe form is not counted as holding the exact phrase", async () => {
    const { out } = await call({ phrases: ["Newcomb's problem"] });
    expect(out.text).toContain("1 of the first 2 hits contain the exact phrase");
  });
  it("a phrase of stop words alone reaches nothing, so it is refused before anything is sent", async () => {
    const { h, out } = await call({ phrases: ["that's it"] });
    expect(out.text).toBe(`Error (bad_input): phrases: "that's it" holds only words the forum's search ignores once each apostrophe and what follows it are dropped. Add a neighbouring word to the phrase, as in "it's raining".`);
    expect(h.forum.requests).toHaveLength(0);
  });
  it("a phrase of stop words beside something to search for is checked here, so it stays", async () => {
    const entry = (query: string) => searchEntry({ index: "posts", query }, { hits: [], nbHits: 0 }, "§5.2");
    const beside = await call({ query: "weather", phrases: ["it's"] }, H([entry("weather it's")]));
    expect(bodies(beside.h)[0].queries[0].params.query).toBe("weather it's");
    const exact = await call({ phrases: ["mesa optimizer", "it's"] }, H([entry('"mesa optimizer" it\'s')]));
    expect(bodies(exact.h)[0].queries[0].params.query).toBe('"mesa optimizer" it\'s');
  });
  it("Q29 on a later page the count covers the hits read then, not the first ones", async () => {
    const hit = (id: string, body: string) => ({ objectID: id, _id: id, title: "A post", postedAt: "2025-03-01T00:00:00.000Z", body });
    const card = (id: string) => rawPostCard({ _id: id, title: "A post", postedAt: "2025-03-01T00:00:00.000Z" });
    const h = H([
      searchEntry({ index: "posts", query: "Node.js" }, { hits: [hit("nodeExact00000001", "On Node.js here."), hit("nodeOther00000001", "On node here."), hit("nodeExact00000002", "Node.js again.")], nbHits: 3 }, "§5.2"),
      gqlEntry({ root: "posts", view: "default", terms: { exactPostIds: ["nodeExact00000001", "nodeExact00000002"] } }, { results: [card("nodeExact00000001"), card("nodeExact00000002")] }, "§6.1"),
      gqlEntry({ root: "posts", view: "default", terms: { exactPostIds: ["nodeExact00000002"] } }, { results: [card("nodeExact00000002")] }, "§6.1"),
    ]);
    const first = await h.call("search", { phrases: ["Node.js"], limit: 1 });
    expect(first.text).toContain("hits contain the exact phrase");
    expect(first.text).toContain("of the first");
    const next = await h.call("search", { cursor: printedCursor(first.text) });
    expect(next.text).toContain("of the next");
    expect(next.text).not.toContain("of the first");
  });
  it("loose mode's k of n counts every hit walked, a hidden one too, as the forum's own count does; the hidden one is not shown", async () => {
    const hit = (id: string, body: string) => ({ objectID: id, _id: id, title: "A post", postedAt: "2025-03-01T00:00:00.000Z", body });
    const h = H([
      searchEntry({ index: "posts", query: "Node.js" }, { hits: [hit("nodeExact00000001", "On Node.js here."), hit("nodeHidden0000001", "Node.js too."), hit("nodeOther00000001", "On node here.")], nbHits: 3 }, "§5.2"),
      gqlEntry({ root: "posts", view: "default", terms: { exactPostIds: ["nodeExact00000001", "nodeHidden0000001"] } },
        { results: [rawPostCard({ _id: "nodeExact00000001", title: "A post" }), rawPostCard({ _id: "nodeHidden0000001", title: "PLANTED-RC-hidden", rejected: true })] }, "§6.1"),
    ]);
    const out = await h.call("search", { phrases: ["Node.js"] });
    expect(out.text).toContain("2 of the first 3 hits contain the exact phrase");
    expect(out.text).toContain("post_id nodeExact00000001");
    expect(out.text).not.toContain("nodeHidden0000001");
    expect(out.text).not.toContain("PLANTED-RC-hidden");
  });
  it("a local snippet starts 40 characters before the query word in the text itself, even where lower-casing lengthens it", async () => {
    // "İ" lower-cases to two code units: an index found in a lower-cased copy would start the snippet 60 characters late.
    const body = "İ".repeat(60) + " " + "x".repeat(40) + " needle tail";
    const hit = { objectID: "dottedCapital0001", _id: "dottedCapital0001", title: "A post", postedAt: "2025-03-01T00:00:00.000Z", body };
    const { out } = await call({ query: "needle" }, H([
      searchEntry({ index: "posts", query: "needle" }, { hits: [hit], nbHits: 1 }, "§5.2"),
      gqlEntry({ root: "posts", view: "default", terms: { exactPostIds: ["dottedCapital0001"] } }, { results: [rawPostCard({ _id: "dottedCapital0001", title: "A post" })] }, "§6.1"),
    ]));
    expect(out.text).toContain(`snippet: "${"x".repeat(39)} needle tail"`);
  });
  it("a post's title and text are read as two blocks: a phrase does not run from one into the other", async () => {
    const hit = { objectID: "titleBodyPost0001", _id: "titleBodyPost0001", title: "The Case for AI", postedAt: "2025-03-01T00:00:00.000Z", body: "Safety research is underfunded." };
    const { out } = await call({ phrases: ["AI safety"] }, H([
      searchEntry({ index: "posts", query: '"AI safety"' }, { hits: [hit], nbHits: 1 }, "§5.2"),
      gqlEntry({ root: "posts", view: "default", terms: { exactPostIds: ["titleBodyPost0001"] } }, { results: [rawPostCard({ _id: "titleBodyPost0001", title: "The Case for AI" })] }, "§6.1"),
    ]));
    expect(out.text).toContain("1 hit matched the search but not the phrase in its own text and was dropped");
    expect(out.text).not.toContain("titleBodyPost0001");
  });
  it("C-KARMA: an AF post hit with no AF score prints `karma N · ~M comments · AF`, and the karma note comes with it", async () => {
    const hit = { objectID: "afNoScorePost0001", _id: "afNoScorePost0001", title: "A made-up AF post", postedAt: "2025-03-01T00:00:00.000Z", body: "zebra" };
    const { out } = await call({ query: "zebra" }, H([
      searchEntry({ index: "posts", query: "zebra" }, { hits: [hit], nbHits: 1 }, "§5.2"),
      gqlEntry({ root: "posts", view: "default", terms: { exactPostIds: ["afNoScorePost0001"] } },
        { results: [rawPostCard({ _id: "afNoScorePost0001", title: "A made-up AF post", af: true, afBaseScore: null, baseScore: 100 })] }, "§6.1"),
    ]));
    expect(out.text).toMatch(/karma 100 \([^)]*\) · ~[\d,]+ comments · AF\b/);
    expect(out.text).not.toMatch(/AF karma \d/);
    expect(out.text).toContain(CAVEAT["C-KARMA"]);
  });
  it("Q29 a phrase with punctuation that splits words is quoted, so it keeps exact matching", async () => {
    const { h } = await call({ phrases: ["R&D"] }, H([searchEntry({ index: "posts", query: '"R D"' }, { hits: [], nbHits: 0 }, "§5.2")]));
    expect(bodies(h)[0].queries[0].params.query).toBe('"R D"');
  });
  it("Q41 Q45 Q46 the loose count is shown; karma comes from the hydrate, not the hit; hit bodies are discarded", async () => {
    const { h, out } = await call({ phrases: ["inner alignment"], limit: 1 });
    expect(out.text).toContain("about 569 matches (the forum's loose count)");
    expect(out.text).toContain("karma 1,055");
    expect(out.text).not.toContain("karma 170");
    expect(out.text).not.toContain("PLANTED-BODY-TAIL");
    expect(out.text).toContain("Search sees only current text, dated by first posting, and omits negative-karma and unlisted posts.");
    expect(out.text).not.toContain("retracted comments");
    expectClean(h);
  });
  it("phrase hits that matched only elsewhere are dropped and counted; a deadline stops the second round", async () => {
    const h = H(); h.forum.inject({ endpoint: "graphql", delayMs: 41_000 });
    const out = (await h.call("search", { phrases: ["inner alignment"], limit: 3 })).text;
    expect(out).toContain("1 hit matched the search but not the phrase in its own text and was dropped");
    expect(out).toMatch(/Stopped early \(time limit\); call search with cursor "c_[A-Za-z0-9_-]{22}" to continue\.$/);
  });
  it("Q43 Q50.42 P16 P1 a comment hit on a hidden post is dropped, with its post's title", async () => {
    const out = (await call({ kind: "comment", query: "orthogonality" })).out.text;
    expect(out).not.toContain("onHiddenPostCmnt1");
    expect(out).not.toContain("On orthogonality");
    expect(out).not.toContain("PLANTED-HIDDEN-TITLE");
    expect(out).not.toContain("draftPost00000001");
  });
  it("Q122 P2 P3 a comment's joined post passes the visibility rules", async () => {
    const out = (await call({ kind: "comment", query: "joined" })).out.text;
    expect(out).not.toContain("rejectedPost00001");
    expect(out).toContain("reachable by link only");
  });
  it("Q126 P16 with a tag filter, only comment hits on public posts show and no count is shown", async () => {
    const out = (await call({ kind: "comment", query: "orthogonality", tag: "ai" })).out.text;
    expect(out).toContain("comment_id HRDoDnHv8bvoW7oPZ");
    expect(out).not.toContain("onHiddenPostCmnt1");
    expect(out).not.toContain("the forum's loose count");
  });
  it("¶4.2 step 8 P16 with a tag filter, a wiki-discussion comment is not shown either: it is not on a publicly visible post", async () => {
    const extra = [searchEntry({ index: "comments", query: "wiki talk", page: 0, hitsPerPage: 20, facetFilters: [["tags:sYm3HiWcfZvrGu3ui"]] }, {
      hits: [
        { objectID: "wikiDiscussCmnt01", _id: "wikiDiscussCmnt01", body: "A comment on wiki talk.", _snippetResult: { body: { value: "A comment on **wiki** **talk**." } } },
        { objectID: "HRDoDnHv8bvoW7oPZ", _id: "HRDoDnHv8bvoW7oPZ", body: "Where I agree and disagree; wiki talk aside.", _snippetResult: { body: { value: "**wiki** **talk** aside." } } },
      ],
      nbHits: 2,
    }, "§5.4, §5.7, §8.11")];
    const { h, out } = await call({ kind: "comment", query: "wiki talk", tag: "ai" }, H(extra));
    expect(out.text).toContain("comment_id HRDoDnHv8bvoW7oPZ");
    expect(out.text).not.toContain("wikiDiscussCmnt01");
    expect(out.text).not.toContain("the forum's loose count");
    expectClean(h);
  });
  it("Q47 hits the hydrate refuses or the rules hide are dropped", async () => {
    const out = (await call({ kind: "comment", query: "refused" })).out.text;
    expect(out).not.toContain("unrevAfterCmnt001");
    expect(out).toContain("comment_id unrevBeforeCmnt01");
  });
  it("Q121 debate turns among comment hits are flagged", async () => {
    const out = (await call({ kind: "comment", query: "debate" })).out.text;
    expect(out).toContain("comment_id debateTurnCmnt001");
    expect(out).toContain("debate turn");
    // #116: its karma, as the site's search page shows it, but not its vote count, which no page shows.
    expect(out).toContain("· karma 6 · LW only · debate turn · comment_id debateTurnCmnt001");
  });
  it("Q48 Q124 P7 anonymous-author hits never name the author", async () => {
    const a = (await call({ query: "corrigibility" })).out.text;
    expect(a).toContain("post_id anonPost000000001");
    expect(a).toContain("author not publicly visible");
    expect(a).not.toMatch(/PLANTED|anon-author|anonAuthorUser001/);
    // The made-up owner of the fixtures' anonymous items, given as the user filter.
    const owner = gqlEntry({ root: "GetUserBySlug", args: { slug: ANON_AUTHOR.slug } }, rawUserCard({ ...ANON_AUTHOR, groups: [] }), "§9.1");
    expect((await call({ query: "corrigibility", user: ANON_AUTHOR.slug }, H([owner]))).out.text).not.toContain("anonPost000000001");
  });
  describe("an anonymous hit is shown as the forum returns it, never with its author; a hidden one is counted like any other hit", () => {
    // The search index keeps the real author's name on an anonymous item, so a hit can match on that name alone, as on the
    // site's own search. It is shown like any other hit, with "author not publicly visible" and nothing else about who wrote it.
    const anonHit = (id: string, body: string) => ({ objectID: id, _id: id, title: "Anonymous Essay", authorDisplayName: "Zebulon Quartermain", postedAt: "2025-03-01T00:00:00.000Z", body });
    const anonCard = (id: string) => rawPostCard({ _id: id, title: "Anonymous Essay", hideAuthor: true, userId: ANON_AUTHOR._id, user: ANON_AUTHOR });
    const AUTHOR_RE = /anonAuthorUser001|anon-author|PLANTED-P7-1|Zebulon/;
    const run = (args: Record<string, unknown>, query: string, hits: SearchHit[], cards: ReturnType<typeof rawPostCard>[]) => call(args, H([
      searchEntry({ index: "posts", query }, { hits, nbHits: hits.length }, "§5.2"),
      gqlEntry({ root: "posts", view: "default", terms: { exactPostIds: cards.map((c) => c._id) } }, { results: cards }, "§6.1"),
    ]));
    it("an anonymous hit whose own text holds a query word is shown, without its author, even if the rest matched elsewhere", async () => {
      const { out } = await run({ query: "Quartermain corrigibility" }, "Quartermain corrigibility", [anonHit("anonOracle0000001", "On corrigibility.")], [anonCard("anonOracle0000001")]);
      expect(out.text).toContain("post_id anonOracle0000001");
      expect(out.text).toContain("author not publicly visible");
      expect(out.text).not.toMatch(AUTHOR_RE);
    });
    it("an anonymous hit whose own text holds none of the query words (a search for its author's name) is left out", async () => {
      const { out } = await run({ query: "Zebulon Quartermain" }, "Zebulon Quartermain", [anonHit("anonOracle0000001", "On corrigibility.")], [anonCard("anonOracle0000001")]);
      expect(out.text).toMatch(/^search — /);
      expect(out.text).not.toContain("anonOracle0000001");
      expect(out.text).not.toContain("dropped");
    });
    it("an anonymous comment is shown without its author", async () => {
      const hit = { objectID: "anonComment000001", _id: "anonComment000001", authorDisplayName: "Zebulon Quartermain", postedAt: "2025-03-01T00:00:00.000Z", body: "On corrigibility." };
      const { out } = await call({ kind: "comment", query: "corrigibility" }, H([
        searchEntry({ index: "comments", query: "corrigibility" }, { hits: [hit], nbHits: 1 }, "§5.2"),
        gqlEntry({ root: "comment", id: "anonComment000001" },
          { result: rawCommentList({ _id: "anonComment000001", hideAuthor: true, userId: ANON_AUTHOR._id, user: ANON_AUTHOR }) }, "§6.1"),
      ]));
      expect(out.text).toContain("comment_id anonComment000001");
      expect(out.text).toContain("author not publicly visible");
      expect(out.text).not.toMatch(AUTHOR_RE);
    });
    it("a placeholder is shown with no author and no text", async () => {
      const hit = { objectID: "placeOracle000001", _id: "placeOracle000001", authorDisplayName: "Zebulon Quartermain", postedAt: "2025-03-01T00:00:00.000Z", body: "PLANTED-deleted-text on corrigibility." };
      const { out } = await call({ kind: "comment", query: "corrigibility" }, H([
        searchEntry({ index: "comments", query: "corrigibility" }, { hits: [hit], nbHits: 1 }, "§5.2"),
        gqlEntry({ root: "comment", id: "placeOracle000001" },
          { result: rawCommentList({ _id: "placeOracle000001", deleted: true, deletedPublic: true, deletedReason: "spam", userId: ANON_AUTHOR._id, user: ANON_AUTHOR }) }, "§6.1"),
      ]));
      expect(out.text).toContain("placeOracle000001");
      expect(out.text).not.toMatch(AUTHOR_RE);
      expect(out.text).not.toContain("PLANTED-deleted-text");
    });
    const phraseHits = [
      { objectID: "publicExact000001", _id: "publicExact000001", title: "Public", postedAt: "2025-03-01T00:00:00.000Z", body: "On mesa optimizers." },
      anonHit("anonOracle0000001", "Nothing here."),
    ];
    it("a phrase-dropped anonymous hit is dropped and counted like any other, not read, and not named", async () => {
      const { out } = await run({ phrases: ["mesa optimizers"] }, '"mesa optimizers"', phraseHits, [rawPostCard({ _id: "publicExact000001", title: "Public" })]);
      expect(out.text).toContain("post_id publicExact000001");
      expect(out.text).not.toContain("anonOracle0000001");
      expect(out.text).toContain("1 hit matched the search but not the phrase in its own text and was dropped");
      expect(out.text).not.toMatch(AUTHOR_RE);
    });
    it("a hit the privacy rules hide is not shown but counted, like the forum's own count", async () => {
      const hits = [phraseHits[0]!, { objectID: "rejectedExact0001", _id: "rejectedExact0001", title: "Rejected", postedAt: "2025-03-01T00:00:00.000Z", body: "More on mesa optimizers." }];
      const { out } = await run({ phrases: ["mesa optimizers"] }, '"mesa optimizers"', hits, [rawPostCard({ _id: "publicExact000001", title: "Public" }), rawPostCard({ _id: "rejectedExact0001", title: "PLANTED-RC-rejected", rejected: true })]);
      expect(out.text).toContain("post_id publicExact000001");
      expect(out.text).not.toContain("rejectedExact0001");
      expect(out.text).not.toContain("PLANTED-RC-rejected");
      expect(out.text).not.toContain("dropped");
    });
  });
  it("Q80 Q125 P13 user hits are judged on the fields this server reads", async () => {
    const out = (await call({ kind: "user", query: "Berkeley" })).out.text;
    expect(out).toContain("user_id berkeleyBioUser01");
    expect(out).not.toContain("locationOnlyUser1");
    // the dropped person is counted, never named
    expect(out).toContain('about 2 matches (the forum\'s loose count)\n1 person the forum matched was dropped: neither a whole query word in their name or profile text nor all its query words of 3 or more characters inside their name or handle\n• "Bay Area Reader"');
  });
  it("a joined handle that holds every query word is kept (live: \"Paul Christiano\" finds paulfchristiano); a near-name is dropped and counted", async () => {
    const paul = rawUserCard({ _id: "paulJoinedHandle1", slug: "paulfchristiano", displayName: "paulfchristiano", karma: 30_000, howOthersCanHelpMe: null, howICanHelpOthers: null, deleted: false, deleteContent: false });
    const near = rawUserCard({ _id: "christianNearUsr1", slug: "christiankl", displayName: "ChristianKl", karma: 37_000, howOthersCanHelpMe: null, howICanHelpOthers: null, deleted: false, deleteContent: false });
    const extra = [
      searchEntry({ index: "users", query: "Paul Christiano", page: 0, hitsPerPage: 10 }, {
        hits: [
          { objectID: near._id, _id: near._id, displayName: near.displayName, _snippetResult: { displayName: { value: "**Christian**Kl" } } },
          { objectID: paul._id, _id: paul._id, displayName: paul.displayName, _snippetResult: { displayName: { value: "**paulfchristiano**" } } },
        ],
        nbHits: 2,
      }, "§5.3"),
      gqlEntry({ root: "users", view: "usersByUserIds", terms: { userIds: [near._id, paul._id] }, limit: 2 }, { results: [near, paul] }, "§5.3, §9.1"),
    ];
    const { h, out } = await call({ kind: "user", query: "Paul Christiano" }, H(extra));
    expect(out.text).toContain("user_id paulJoinedHandle1");
    expect(out.text).not.toContain("christianNearUsr1");
    expect(out.text).toContain("1 person the forum matched was dropped");
    expectClean(h);
  });
  it("¶4.2 step 2 in loose mode exclude is applied here to people too: a person whose fields hold the excluded word is dropped", async () => {
    const ids = ["godelLogicUser001", "godelNumberUser01"];
    const user = (id: string, slug: string, bio: string) => ({ ...rawUserCard({ _id: id, slug, displayName: slug, karma: 40, groups: null, biography: { plaintextDescription: bio } }), howOthersCanHelpMe: null, howICanHelpOthers: null });
    const extra = [
      searchEntry({ index: "users", query: "Gödel", page: 0, hitsPerPage: 10 }, { hits: ids.map((id) => ({ objectID: id, _id: id })), nbHits: 2 }, "§5.2, §5.3"),
      gqlEntry({ root: "users", view: "usersByUserIds", terms: { userIds: ids }, limit: 2 }, { results: [user(ids[0]!, "godel-logic", "I write on Gödel and logic."), user(ids[1]!, "godel-numbers", "Gödel numbering, mostly.")] }, "§9.1"),
    ];
    const { h, out } = await call({ kind: "user", phrases: ["Gödel"], exclude: ["logic"] }, H(extra));
    expect(bodies(h)[0].queries[0].params.query).toBe("Gödel");   // loose mode: no -logic is sent (it would delete the phrase's letters)
    expect(out.text).toContain("user_id godelNumberUser01");
    expect(out.text).not.toContain("godelLogicUser001");
    expectClean(h);
  });
  it("exclude for kind user is applied here: the people index matches name fragments, so a -word would drop people who merely share letters with it", async () => {
    const ids = ["scottAlexUser0001", "scottAndUser00001"];
    const user = (id: string, slug: string, bio: string) => ({ ...rawUserCard({ _id: id, slug, displayName: slug, karma: 40, groups: null, biography: { plaintextDescription: bio } }), howOthersCanHelpMe: null, howICanHelpOthers: null });
    const extra = [
      searchEntry({ index: "users", query: "Scott", page: 0, hitsPerPage: 10 }, { hits: ids.map((id) => ({ objectID: id, _id: id })), nbHits: 2 }, "§5.3"),
      gqlEntry({ root: "users", view: "usersByUserIds", terms: { userIds: ids }, limit: 2 }, { results: [user(ids[0]!, "scott-alex", "Scott writes essays."), user(ids[1]!, "scott-and", "Scott Anderson here.")] }, "§9.1"),
    ];
    const { h, out } = await call({ kind: "user", query: "Scott", exclude: ["Anderson"] }, H(extra));
    expect(bodies(h)[0].queries[0].params.query).toBe("Scott");
    expect(out.text).toContain("exclude Anderson (applied here)");
    expect(out.text).toContain("user_id scottAlexUser0001");
    expect(out.text).not.toContain("scottAndUser00001");
    expectClean(h);
  });
  it("when an exclude applied here removes every hit, the empty line names it among the filters", async () => {
    const id = "scottAndUser00001";
    const extra = [
      searchEntry({ index: "users", query: "Scott", page: 0, hitsPerPage: 10 }, { hits: [{ objectID: id, _id: id }], nbHits: 1 }, "§5.3"),
      gqlEntry({ root: "users", view: "usersByUserIds", terms: { userIds: [id] }, limit: 1 }, { results: [{ ...rawUserCard({ _id: id, slug: "scott-and", displayName: "scott-and", karma: 40, groups: null, biography: { plaintextDescription: "Scott Anderson here." } }), howOthersCanHelpMe: null, howICanHelpOthers: null }] }, "§9.1"),
    ];
    const { h, out } = await call({ kind: "user", query: "Scott", exclude: ["Anderson"] }, H(extra));
    expect(out.text).toContain("No publicly visible user hits match: Scott, excluding Anderson (applied here)");
    expectClean(h);
  });
  it("a sequence phrase of words the forum's search ignores is refused for what it is, not for an apostrophe", async () => {
    const out = (await call({ kind: "sequence", phrases: ["to be or not to be"] })).out.text;
    expect(out).toBe('Error (bad_input): phrases: "to be or not to be" holds only words the forum\'s search ignores, and kind sequence sends phrases as plain words. Add a word the search can find, or give query.');
  });
  it("a phrase for kind sequence goes as plain words, since the sequences index can't match a quoted one, and is checked here", async () => {
    const extra = [
      searchEntry({ index: "sequences", query: "Fun Theory", page: 0, hitsPerPage: 20 }, { hits: [
        { objectID: "SeqFunTheory00001", _id: "SeqFunTheory00001", title: "The Fun Theory Sequence", plaintextDescription: "On what makes a life worth living." },
        { objectID: "SeqFunOther000001", _id: "SeqFunOther000001", title: "Theory of fun things", plaintextDescription: "Games." },
      ], nbHits: 2 }, "§5.3"),
      gqlEntry({ root: "sequences", view: "default", terms: { sequenceIds: ["SeqFunTheory00001"] }, limit: 1 },
        { results: [rawSeqCard({ _id: "SeqFunTheory00001", title: "The Fun Theory Sequence", af: false, postsCount: 34 })] }, "§11.1"),
    ];
    const { h, out } = await call({ kind: "sequence", phrases: ["Fun Theory"] }, H(extra));
    expect(bodies(h)[0].queries[0].params.query).toBe("Fun Theory");
    expect(out.text).toContain("sequence_id SeqFunTheory00001");
    expect(out.text).not.toContain("SeqFunOther000001");
    expectClean(h);
  });
  it("¶4.2 step 6 people who fail a phrase check are dropped and counted as phrase drops", async () => {
    const extra = [searchEntry({ index: "users", query: '"Berkeley"', page: 0, hitsPerPage: 10 }, {
      hits: [
        { objectID: "locationOnlyUser1", _id: "locationOnlyUser1", displayName: "Location Only", mapLocationAddress: "Berkeley, CA", _snippetResult: { mapLocationAddress: { value: "**Berkeley**, CA" } } },
        { objectID: "berkeleyBioUser01", _id: "berkeleyBioUser01", displayName: "Bay Area Reader", bio: "<p>I live near Berkeley</p>", _snippetResult: { bio: { value: "I live near **Berkeley**" } } },
      ],
      nbHits: 2,
    }, "§5.3, §5.7")];
    const { h, out } = await call({ kind: "user", phrases: ["Berkeley"] }, H(extra));
    expect(bodies(h)[0].queries[0].params.query).toBe('"Berkeley"');
    expect(out.text).toContain("user_id berkeleyBioUser01");
    expect(out.text).not.toContain("locationOnlyUser1");
    expect(out.text).toContain("1 hit matched the search but not the phrase in its own text and was dropped");
    expectClean(h);
  });
  it("¶3.7 a one-hit page of a longer list prints its position; a one-hit total prints none", async () => {
    const { out: one } = await call({ phrases: ["inner alignment"], limit: 1 });
    expect(one.text).toContain("\nPosition: hits 1–1\n");
    const extra = [searchEntry({ index: "posts_karma", query: "lethalities", page: 0, hitsPerPage: 10 },
      { hits: [{ objectID: "uMQ3cqWDPHhjtiesc", _id: "uMQ3cqWDPHhjtiesc", title: "AGI Ruin: A List of Lethalities", body: "lethalities", _snippetResult: { body: { value: "lethalities" } } }], nbHits: 1 }, "§5.8")];
    const { out: whole } = await call({ query: "lethalities", sort: "top" }, H(extra));
    expect(whole.text).toContain("post_id uMQ3cqWDPHhjtiesc");
    expect(whole.text).not.toContain("Position:");
  });
  it("¶4.2 a filter listing whose query is punctuation only echoes what was removed and no bare searched-as line", async () => {
    const { h, out } = await call({ user: "eliezer_yudkowsky", sort: "new", query: "'" });
    expect(out.isError).toBe(false);
    expect(bodies(h)[0].queries[0].params.query).toBe("");
    const request = out.text.split("\n")[1]!;
    expect(request).toMatch(/· query: removed [^·]+ ·/);
    expect(request).not.toContain("searched as");
    expect(out.text.split("\n")[0]).toBe("search — post hits (filters only)");
  });
  it("P18 sort top on comments drops hits under hidden karma, with the caveat", async () => {
    const out = (await call({ kind: "comment", query: "hidden karma", sort: "top" })).out.text;
    expect(out).not.toContain("hiddenKarmaCmnt01");
    expect(out).toContain(CAVEAT["C-HIDDEN-KARMA-ORDER"]);
  });
  it("P1 a post filter that is not publicly visible fails before any search", async () => {
    const { h, out } = await call({ kind: "comment", query: "x", post: "draftPost00000001" });
    expect(out.text).toMatch(/^Error \(not_public\): The forum refuses to show the post with the id "draftPost00000001"/);
    expect(h.forum.requests.some((r) => r.endpoint === "search")).toBe(false);
  });
  it("C-COAUTHOR-SEARCH with user; no count under an author scope", async () => {
    const out = (await call({ query: "lethalities", user: "eliezer_yudkowsky" })).out.text;
    expect(out).toContain(CAVEAT["C-COAUTHOR-SEARCH"]);
    expect(out).not.toContain("the forum's loose count");
  });
  it("¶4.2 the empty template restates the filters by name, not in the echo's arrow form, and its first hint starts a sentence", async () => {
    const byUser = (await call({ query: "zzqqzz", user: "eliezer_yudkowsky" })).out.text;
    expect(byUser).toContain('\nNo post hits match: zzqqzz, by "Eliezer Yudkowsky" (user_slug eliezer_yudkowsky). The user filter misses coauthored posts.\n');
    expect(byUser).not.toMatch(/^No post hits match:.*→/m);
    // A hint that starts with a parameter name is kept as written: `af_only` has no capital.
    const dated = (await call({ query: "zzqqzz", date_from: "2024-03", date_to: "2024-03", af_only: true })).out.text;
    expect(dated).toContain("\nNo post hits match: zzqqzz, AF only, posted 2024-03-01 to 2024-03-31 UTC. af_only and date filters narrow a lot.\n");
    const onPost = (await call({ kind: "comment", query: "zzqqzz", tag: "ai", post: "uMQ3cqWDPHhjtiesc" })).out.text;
    expect(onPost).toContain('\nNo comment hits match: zzqqzz, tagged "AI" (tag_slug ai), on "AGI Ruin: A List of Lethalities" (post_id uMQ3cqWDPHhjtiesc, AF).\n');
  });
  it("¶3.7 the dates are echoed as settings naming the period in UTC, as in list_posts, list_comments and get_feed", async () => {
    const { h, out } = await call({ query: "lethalities", date_from: "2024-03", date_to: "2024-03" });
    expect(out.isError).toBe(false);
    expect(out.text).toContain(" · date_from 2024-03-01T00:00:00.000Z · date_to 2024-03-31T23:59:59.999Z · sort relevance (default) · ");
    expect(bodies(h)[0].queries[0].params.numericFilters).toEqual(["publicDateMs>=1709251200000", "postedAt<1711929600000"]);
  });
  it("¶7 limit 50: pages added to the same POST stay within the 4 MB estimate; ≤ 5 requests", async () => {
    const extra = [0, 1, 2, 3, 4].map((page) => searchEntry({ index: "posts", query: "fifty", page, hitsPerPage: 10 }, { hits: [], nbHits: 0, nbPages: 0 }, "§5.1"));
    const h = H(extra);
    await h.call("search", { query: "fifty", limit: 50 });
    const qs = bodies(h)[0].queries;
    expect(qs.map((q: { params: { page: number } }) => q.params.page)).toEqual([0, 1, 2, 3, 4]);
    expect(estimateBytes(qs)).toBeLessThanOrEqual(4_194_304);
    expect(h.forum.requests.length).toBeLessThanOrEqual(5);
  });
  it("Q46 sort top notes that the order uses the index's karma while the karma shown is live", async () => {
    const extra = [searchEntry({ index: "posts_karma", query: "lethalities", page: 0, hitsPerPage: 10 },
      { hits: [{ objectID: "uMQ3cqWDPHhjtiesc", _id: "uMQ3cqWDPHhjtiesc", title: "AGI Ruin: A List of Lethalities", body: "lethalities", _snippetResult: { body: { value: "lethalities" } } }], nbHits: 1 }, "§5.8")];
    const out = (await call({ query: "lethalities", sort: "top" }, H(extra))).out.text;
    expect(out).toContain("post_id uMQ3cqWDPHhjtiesc");
    expect(out).toContain("sort top ranks by karma as of the search index's last update; the karma shown is live, so the order can look slightly off.");
  });
  it("empty: the filtered-list template with the query as sent", async () => {
    expect((await call({ phrases: ["zzqq qqzz"] })).out.text).toContain('No post hits match: "zzqq qqzz".');
  });

  it("a second round fills the page when the first page's hits were dropped: one search and one hydrate each", async () => {
    const { h, out } = await call({ phrases: ["inner alignment"], limit: 2 });
    expect(out.text).toContain("post_id uMQ3cqWDPHhjtiesc");
    expect(out.text).toContain("post_id innerAlignPost001");
    expect(bodies(h).map((b) => b.queries.map((q: { params: { page: number } }) => q.params.page))).toEqual([[0], [1]]);
    expect(h.forum.requests.map((r) => r.endpoint)).toEqual(["search", "graphql", "search", "graphql"]);
    expectClean(h);
  });
  it("¶3.6 a continuation resumes after the last hit shown; the cursor keeps every parameter but cursor and max_tokens, and a repeated one must match", async () => {
    const h = H();
    const first = (await h.call("search", { phrases: ["inner alignment"], limit: 1 })).text;
    const cursor = /cursor "(c_[A-Za-z0-9_-]{22})"/.exec(first)![1]!;
    expect(Object.keys(h.services.cursors.take("search", cursor).effective).sort())
      .toEqual(["af_only", "date_from", "date_to", "exclude", "kind", "limit", "phrases", "post", "query", "sort", "tag", "user"]);
    const next = (await h.call("search", { cursor, phrases: ["inner alignment"] })).text;
    expect(next).toContain("post_id innerAlignPost001");
    expect(next).not.toContain("post_id uMQ3cqWDPHhjtiesc");
    expect(next).toContain("1 hit matched the search but not the phrase in its own text and was dropped");
    expect((await h.call("search", { cursor, kind: "comment" })).text).toBe(
      'Error (bad_input): this cursor was issued for different parameters (kind: cursor has "post", call has "comment"). Pass only the cursor to continue, or repeat the call without it to start over.',
    );
    expectClean(h);
  });
  it("Q22 Q23 the forum's depth error ends the results with the search-depth line, not an error", async () => {
    const h = H();
    h.forum.inject({
      endpoint: "search", when: (b) => b.includes('"page":1'), status: 400,
      body: "search_phase_execution_exception: Result window is too large, from + size must be less than or equal to: [10000]",
    });
    const out = (await h.call("search", { phrases: ["inner alignment"], limit: 2 })).text;
    expect(out).toContain("post_id uMQ3cqWDPHhjtiesc");
    expect(out).toMatch(/End of reachable results: the forum's search stops at 10,000 results; add filters or phrases\.$/);
  });
  it("kind tag: hits are hydrated one tag(_id) alias each and shown as tag cards with the forum's snippet", async () => {
    const extra = [searchEntry({ index: "tags", query: "superposition", page: 0, hitsPerPage: 10, facetFilters: [] }, {
      hits: [{ objectID: "56yXXrcxRjrQs6z9R", _id: "56yXXrcxRjrQs6z9R", name: "Interpretability (ML & AI)", description: "Superposition lets a model store more features.",
        _snippetResult: { description: { value: "**Superposition** lets a model store more features." } } }],
      nbHits: 1,
    }, "§5.3, §10.2")];
    const { h, out } = await call({ kind: "tag", query: "superposition" }, H(extra));
    expect(h.forum.requests.map((r) => r.endpoint)).toEqual(["search", "graphql"]);
    expect(JSON.parse(h.forum.requests[1]!.body).query).toContain('t1: tag(selector: {_id: "56yXXrcxRjrQs6z9R"}) { result { ...TAG_REF postCount parentTag { ...TAG_REF } } }');
    expect(out.text.split("\n")[0]).toBe('search — tag hits for "superposition"');
    expect(out.text).toContain('"Interpretability (ML & AI)" · tag_slug interpretability-ml-and-ai · tag_id 56yXXrcxRjrQs6z9R');
    expect(out.text).toContain('  snippet: "**Superposition** lets a model store more features."');
    expect(out.text.endsWith("End of results.")).toBe(true);
    expectClean(h);
  });
  it("#135 an admin-only page is left out of tag hits, as the site's search index leaves it out", async () => {
    // The Tags index filters adminOnly: false (ElasticConfig); a hit hydrated as admin-only is dropped like a hidden one.
    const extra = [searchEntry({ index: "tags", query: "superposition", page: 0, hitsPerPage: 10, facetFilters: [] }, {
      hits: [
        { objectID: "adminOnlyTag00001", _id: "adminOnlyTag00001", name: "Admin Only Tag", description: "Superposition." },
        { objectID: "56yXXrcxRjrQs6z9R", _id: "56yXXrcxRjrQs6z9R", name: "Interpretability (ML & AI)", description: "Superposition lets a model store more features." },
      ],
      nbHits: 2,
    }, "§5.3, §10.2, #135")];
    const { h, out } = await call({ kind: "tag", query: "superposition" }, H(extra));
    expect(out.text).toContain('"Interpretability (ML & AI)" · tag_slug interpretability-ml-and-ai · tag_id 56yXXrcxRjrQs6z9R');
    for (const s of ["adminOnlyTag00001", "Admin Only Tag", "admin-only"]) expect(out.text).not.toContain(s);
    expectClean(h);
  });
  it("kind sequence: hits are hydrated in one sequenceIds list and shown as sequence lines", async () => {
    const extra = [
      searchEntry({ index: "sequences", query: "alignment basics", page: 0, hitsPerPage: 20, facetFilters: [] }, {
        hits: [{ objectID: "SeqLightB00000001", _id: "SeqLightB00000001", title: "Alignment Basics", plaintextDescription: "The alignment basics, in order.",
          _snippetResult: { plaintextDescription: { value: "The **alignment** **basics**, in order." } } }],
        nbHits: 1,
      }, "§5.3, §11.1"),
      gqlEntry({ root: "sequences", view: "default", terms: { sequenceIds: ["SeqLightB00000001"] }, limit: 1 },
        { results: [rawSeqCard({ _id: "SeqLightB00000001", title: "Alignment Basics", af: true, postsCount: 7 })] }, "§11.1"),
    ];
    const { h, out } = await call({ kind: "sequence", query: "alignment basics" }, H(extra));
    expect(JSON.parse(h.forum.requests[1]!.body).query).toContain('s: sequences(selector: {default: {sequenceIds: ["SeqLightB00000001"]}}, limit: 1) { results { ...SEQ_CARD } }');
    expect(out.text).toContain("sequence_id SeqLightB00000001");
    expect(out.text).toContain('"Alignment Basics"');
    expect(out.text).toContain('  snippet: "The **alignment** **basics**, in order."');
    expectClean(h);
  });
  it("¶3.5 af_only is re-checked on the hydrated record: a non-AF post among the hits and a non-member person are dropped", async () => {
    const posts = ["uMQ3cqWDPHhjtiesc", "lwOnlyPost0000001"];
    const people = ["afMemberUser00001", "quinnLowUser00001"];
    const user = (id: string, slug: string, groups: string[] | null) => ({ ...rawUserCard({ _id: id, slug, displayName: slug, karma: 40, groups, biography: { plaintextDescription: "I think about lethalities." } }), howOthersCanHelpMe: null, howICanHelpOthers: null });
    const extra = [
      searchEntry({ index: "posts", query: "lethalities", page: 0, hitsPerPage: 10, facetFilters: [["af:true"]] }, { hits: posts.map((id) => ({ objectID: id, _id: id, body: "lethalities" })), nbHits: 2 }, "§5.4"),
      gqlEntry({ root: "posts", view: "default", terms: { exactPostIds: posts }, limit: 2 }, { results: [rawPostCard(), rawPostCard({ _id: "lwOnlyPost0000001", title: "PLANTED-LW-ONLY", slug: "lw-only", af: false })] }, "§6.1"),
      searchEntry({ index: "users", query: "lethalities", page: 0, hitsPerPage: 10, facetFilters: [["af:true"]] }, { hits: people.map((id) => ({ objectID: id, _id: id })), nbHits: 2 }, "§5.4"),
      gqlEntry({ root: "users", view: "usersByUserIds", terms: { userIds: people }, limit: 2 }, { results: [user(people[0]!, "af-member", ["alignmentForum"]), user(people[1]!, "quinn-low", null)] }, "§9.1"),
    ];
    const h = H(extra);
    const p = (await h.call("search", { query: "lethalities", af_only: true })).text;
    expect(bodies(h)[0].queries[0].params.facetFilters).toEqual([["af:true"]]);
    expect(p).toContain("post_id uMQ3cqWDPHhjtiesc");
    expect(p).not.toContain("PLANTED-LW-ONLY");
    const u = (await h.call("search", { kind: "user", query: "lethalities", af_only: true })).text;
    expect(u).toContain("user_id afMemberUser00001");
    expect(u).not.toContain("quinnLowUser00001");
    expectClean(h);
  });
  it("¶2.2 step 5 a search answered after the 40 s mark leaves no time for the mandatory hydrate: the timeout error", async () => {
    const h = H(); h.forum.inject({ endpoint: "search", delayMs: 41_000, times: 1 });
    const out = await h.call("search", { phrases: ["inner alignment"] });
    expect(out.isError).toBe(true);
    expect(out.text).toBe("Error (timeout): search ran out of time before its next forum request could go out (no new request starts after 40 s of a call): earlier answers were slow, or it waited behind other calls (the server sends one request at a time, at least 3 s apart). Try again, make fewer calls at once, or narrow the request.");
    expect(h.forum.requests).toHaveLength(1);
  });
  it("Q128 the author and tag facets go out lint-clean", async () => {
    for (const args of [{ user: "eliezer_yudkowsky", sort: "new" }, { kind: "comment", query: "orthogonality", tag: "ai" }]) expectClean((await call(args)).h);
  });
});

describe("search: a page cut by max_tokens counts only the hits up to where the next page starts", () => {
  it("the dropped-hits lines of all the pages add up to the hits dropped, each counted once", async () => {
    const words = "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon ".repeat(3);
    const id = (i: number) => `cutHit${String(i).padStart(11, "0")}`;
    const hits = Array.from({ length: 40 }, (_, i) => ({
      objectID: id(i), _id: id(i), title: `A fairly long post title number ${i} about mesa optimizers and inner alignment`,
      postedAt: "2025-03-01T00:00:00.000Z",
      body: i % 4 === 3 ? `mesa and optimizer apart ${words}` : `${words} mesa optimizer ${words}`,
    }));
    const kept = hits.filter((_, i) => i % 4 !== 3).map((x) => x._id);
    const cards = kept.map((x) => rawPostCard({ _id: x, title: hits.find((y) => y._id === x)!.title, postedAt: "2025-03-01T00:00:00.000Z" }));
    const h = createHarness({ families: ["posts", "comments", "joins", "users", "tags", "sequences", "search"], extra: [
      ...[0, 1, 2, 3].map((pg) => searchEntry({ index: "posts", query: '"mesa optimizer"', page: pg }, { hits: hits.slice(pg * 10, pg * 10 + 10), nbHits: 40 }, `search page ${pg + 1}`)),
      gqlEntry({ root: "posts", view: "default" }, { results: cards }, "hydrate"),
    ] });
    const dropped = (t: string): number => Number(/(\d+) hits? matched the search but not the phrase/.exec(t)?.[1] ?? 0);
    let page = (await h.call("search", { phrases: ["mesa optimizer"], limit: 20, max_tokens: 2000 })).text;
    expect(page).toContain("Position: hits 1–8");
    expect(dropped(page)).toBe(2);
    let total = dropped(page);
    const seen = new Set<string>();
    for (let i = 0; i < 20; i++) {
      for (const m of page.matchAll(/cutHit\d{11}/g)) seen.add(m[0]);
      const cursor = printedCursor(page);
      if (cursor === undefined) break;
      page = (await h.call("search", { cursor, max_tokens: 2000 })).text;
      total += dropped(page);
    }
    expect(total).toBe(10);
    expect([...seen].sort()).toEqual([...kept].sort());
  });
});

describe("search: the README says when the match counts are left out", () => {
  it("names the user filter and comments under a tag", async () => {
    const { readFileSync } = await import("node:fs");
    const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf8");
    expect(readme).toContain("Under `user`, and for kind `comment` under `tag`, both the forum's match count and these counts are left out");
  });
});

// Spec §5: under a user filter the Request line names the person with ids; no hit line names them again.
describe("search under a user filter names the person on the Request line only", () => {
  const FILTER = { _id: "tcFilterUser00001", slug: "tc-filter-user", displayName: "Filter User", deleted: false, deleteContent: false };
  const OTHER = { _id: "tcOtherWriter0001", slug: "tc-other-writer", displayName: "Other Writer", deleted: false, deleteContent: false };
  /** The person's two lookups (by slug and by id), without the eight-hit search. */
  const personEntries = () => searchUserManyHits().filter((e) => !("index" in e.match) && !JSON.stringify(e.match).includes("exactPostIds"));
  const hitLines = (text: string) => text.split("\n").filter((l) => /^(• |▶ |  )/.test(l));

  it("post hits: the only author prints no author field", async () => {
    const { h, out } = await call({ query: "lantern", user: "tc-filter-user" }, H(searchUserManyHits()));
    expect(out.text).toMatch(/^Request: .*user → "Filter User" \(user_slug tc-filter-user/m);
    expect(out.text).toContain('\n• "Lantern field note 1" · post_id tcFilterPost00001 · ');
    for (const l of hitLines(out.text)) expect(l).not.toMatch(/Filter User|tc-filter-user|tcFilterUser00001/);
    expectClean(h);
  });

  it("a coauthored post hit says the person is the primary author and names the coauthor only", async () => {
    const hit = { objectID: "tcCoauthored00001", _id: "tcCoauthored00001", title: "A lantern written together", authorDisplayName: "Filter User", body: "A note about a lantern." };
    const extra = [
      ...personEntries(),
      searchEntry({ index: "posts", query: "lantern", page: 0, hitsPerPage: 10, facetFilters: [["userId:tcFilterUser00001"]] }, { hits: [hit], nbHits: 1 }, "coauthored"),
      gqlEntry({ root: "posts", view: "default", terms: { exactPostIds: [hit._id] } },
        { results: [rawPostCard({ _id: hit._id, title: hit.title, slug: "a-lantern-written-together", userId: FILTER._id, user: FILTER, coauthors: [OTHER] })] }, "coauthored"),
    ];
    const { h, out } = await call({ query: "lantern", user: "tc-filter-user" }, H(extra));
    expect(out.text).toContain('\n• "A lantern written together" — primary; coauthors "Other Writer" (user_slug tc-other-writer) · post_id tcCoauthored00001 · ');
    for (const l of hitLines(out.text)) expect(l).not.toMatch(/Filter User|tc-filter-user|tcFilterUser00001/);
    expectClean(h);
  });

  it("comment hits: the person's comments print no author", async () => {
    const hit = { objectID: "tcFilterCmntHit01", _id: "tcFilterCmntHit01", authorDisplayName: "Filter User", body: "A lantern remark." };
    const extra = [
      ...personEntries(),
      searchEntry({ index: "comments", query: "lantern", facetFilters: [["userId:tcFilterUser00001"]] }, { hits: [hit], nbHits: 1 }, "comment by the person"),
      gqlEntry({ root: "comment", id: hit._id }, { result: rawCommentList({ _id: hit._id, userId: FILTER._id, user: FILTER as never, contents: { markdown: "A lantern remark.", wordCount: 3 } }) }, "comment by the person"),
    ];
    const { h, out } = await call({ kind: "comment", query: "lantern", user: "tc-filter-user" }, H(extra));
    expect(out.text).toMatch(/\n▶ \d{4}-\d\d-\d\d \d\d:\d\dZ · karma .* · comment_id tcFilterCmntHit01\n/);
    for (const l of hitLines(out.text)) expect(l).not.toMatch(/Filter User|tc-filter-user|tcFilterUser00001/);
    expectClean(h);
  });
});

// The server's own re-checks of what the forum returns (D1: every row is checked again here, whatever the request asked for).
// Each test takes a call that already works, makes one document in the forum's answer hidden in one way (rejected, unlisted,
// deleted, a placeholder, someone else's), replaces its printed name with a `PLANTED-RC-…` marker, and checks that the reply
// neither shows it nor fails. Every test here was proven by switching its check off: the test must then fail.
import { describe, it, expect } from "vitest";
import { GOLDEN } from "../support/goldenCases";
import { createHarness } from "../support/harness";
import { createFakeForum } from "../fakeForum";
import { createClock } from "../support/clock";
import { servicesFor } from "../support/services";
import { callTool } from "../../src/server";
import { TOOLS } from "../../src/tools/registry";
import { findMarkers } from "../support/markers";
import { loadFamilies, type FixtureEntry, type FixtureFamily } from "../support/fixtures";
import { printedCursor } from "../support/requests";
import { gqlEntry, rawCommentLight, rawCommentList, rawPostCard, rawPostRef, rawSeqCard, rawUserCard, searchEntry } from "../support/builders";
import type { ToolName } from "../../src/types";

type Flags = Record<string, unknown> | ((o: Record<string, unknown>, marker: string) => void);

/** Every object in `value` whose `_id` is `id` (and, with `under`, that sits under that key), patched; true when one was. */
function patchIn(value: unknown, id: string, patch: (o: Record<string, unknown>) => void, under?: string, key?: string): boolean {
  if (Array.isArray(value)) return value.map((v) => patchIn(v, id, patch, under, key)).some(Boolean);
  if (value === null || typeof value !== "object") return false;
  const o = value as Record<string, unknown>;
  let found = false;
  if (o._id === id && (under === undefined || key === under)) { patch(o); found = true; }
  for (const [k, v] of Object.entries(o)) if (patchIn(v, id, patch, under, k)) found = true;
  return found;
}

interface Case {
  name: string;
  /** A golden case to start from, or the call itself. */
  golden?: string;
  tool?: ToolName;
  args?: Record<string, unknown>;
  families?: readonly FixtureFamily[];
  extra?: () => FixtureEntry[];
  follow?: boolean;
  /** The document made hidden, and how. */
  id: string;
  flags: Flags;
  /** Only these entries are patched (default: every entry holding the document). */
  only?: (e: FixtureEntry) => boolean;
  /** Only an object under this key is patched. */
  under?: string;
  /** What must not appear (default: the marker and the id, anywhere). */
  absent?: (marker: string) => RegExp;
  /** The reply's first line (default: the tool's own header, `<tool> — `). */
  outcome?: RegExp;
}

/**
 * Copies of the entries (`extra`'s and the families') holding the document `c.id`, with its printed name (`title`, `name`,
 * `displayName`, `tabTitle`) replaced by `marker` and `c.flags` applied. Placed first, they shadow the originals.
 */
function planted(c: Case, families: readonly FixtureFamily[], extra: readonly FixtureEntry[], marker: string): FixtureEntry[] {
  const out: FixtureEntry[] = [];
  for (const e of [...extra, ...loadFamilies(...families)]) {
    if (c.only && !c.only(e)) continue;
    const copy = structuredClone(e);
    const found = patchIn(copy.result, c.id, (o) => {
      for (const k of ["title", "name", "displayName", "tabTitle"]) if (typeof o[k] === "string") o[k] = marker;
      if (typeof c.flags === "function") c.flags(o, marker);
      else Object.assign(o, c.flags);
    }, c.under);
    if (found) out.push(copy);
  }
  return out;
}

const terms = (e: FixtureEntry): Record<string, unknown> => ("terms" in e.match && e.match.terms) || {};
const root = (e: FixtureEntry): string | undefined => ("root" in e.match ? e.match.root : undefined);
const byIds = (e: FixtureEntry): boolean => "exactPostIds" in terms(e);
const inSearch = (e: FixtureEntry): boolean => "index" in e.match;

const FIND: readonly FixtureFamily[] = ["posts", "users", "tags", "sequences", "search", "comments"];
const SEARCH: readonly FixtureFamily[] = ["posts", "comments", "joins", "users", "tags", "sequences", "search"];
const LINKS: readonly FixtureFamily[] = ["posts", "lists", "tags", "sequences", "comments", "users", "revisions"];
const GET_POST: readonly FixtureFamily[] = ["posts", "comments", "sequences", "users", "tags"];

/** get_links' incoming list sorted locally: any hydrate by id answers with the three linking posts (`hidden` made unlisted). */
const linkingHydrate = (hidden?: string): FixtureEntry[] => [gqlEntry({ root: "posts", view: "default" }, {
  results: ["LinkingPost000001", "LinkingPost000002", "LinkingPost000003"].map((id) => rawPostCard({
    _id: id, title: id === hidden ? `PLANTED-RC-${id}` : `Linking ${id.slice(-1)}`, slug: `linking-${id.slice(-1)}`, af: false, unlisted: id === hidden,
  })),
}, "recheck")];

/** search's sequence hits: one hit, hydrated by id. */
const sequenceHits = (): FixtureEntry[] => [
  searchEntry({ index: "sequences", query: "alignment basics", page: 0, hitsPerPage: 20, facetFilters: [] }, {
    hits: [{ objectID: "SeqLightB00000001", _id: "SeqLightB00000001", title: "Alignment Basics", plaintextDescription: "The alignment basics, in order." }],
    nbHits: 1,
  }, "recheck"),
  gqlEntry({ root: "sequences", view: "default", terms: { sequenceIds: ["SeqLightB00000001"] }, limit: 1 },
    { results: [rawSeqCard({ _id: "SeqLightB00000001", title: "Alignment Basics", af: true, postsCount: 7 })] }, "recheck"),
];

const POSTS: Case[] = [
  { name: "first_use: an unlisted post among the hits is not a candidate (its comments still name it)",
    golden: "first_use example 4", id: "RloIntroduction01", flags: { unlisted: true }, absent: (m) => new RegExp(`post "${m}"`) },
  { name: "find: an unlisted post is not a candidate",
    golden: "find example 2", id: "reevalAgiRuin0001", flags: { unlisted: true } },
  { name: "list_posts: a post the hydrate by id returns unlisted is left out",
    golden: "list_posts af_top", id: "eyAfPostHigh00001", flags: { unlisted: true }, only: byIds },
  { name: "search: a rejected post among the hits is left out",
    golden: "search phrases", id: "uMQ3cqWDPHhjtiesc", flags: { rejected: true } },
  { name: "get_feed: an unlisted post in recent discussion is left out",
    golden: "get_feed recent_discussion", id: "uMQ3cqWDPHhjtiesc", flags: { unlisted: true } },
  { name: "get_feed: a rejected quick-takes container in recent discussion is left out",
    golden: "get_feed recent_discussion", id: "quickTakesBox0001", flags: { rejected: true }, under: "shortformCommented", absent: () => /quick takes by/ },
  { name: "get_links: an unlisted post in the incoming light scan is left out",
    tool: "get_links", args: { post: "LinkHubPost000001", direction: "incoming", sort: "new" }, families: LINKS, extra: () => linkingHydrate(),
    id: "LinkingPost000002", flags: { unlisted: true }, only: (e) => "postId" in terms(e), absent: () => /LinkingPost000002/ },
  { name: "get_links: a linking post the hydrate by id returns unlisted is left out",
    tool: "get_links", args: { post: "LinkHubPost000001", direction: "incoming", sort: "new" }, families: LINKS,
    extra: () => linkingHydrate("LinkingPost000002"), id: "LinkingPost000002", flags: {}, only: () => false, absent: () => /LinkingPost000002|PLANTED/ },
];

const ACCOUNTS: Case[] = [
  { name: "find: a deleted account is not offered as a slug guess",
    tool: "find", args: { items: [{ kind: "user", query: "Pat Namesake" }] }, families: FIND, id: "patNamesake000002", flags: { deleted: true } },
  { name: "get_links: a link to a deleted account names no one",
    golden: "get_links post both", id: "nmk3nLpQE89dMRzzN", flags: { deleted: true }, only: (e) => root(e) === "GetUserBySlug", absent: (m) => new RegExp(m) },
  { name: "get_user: a deleted account's profile is not shown",
    golden: "get_user example 5", id: "EE3myGHTpvb8h9hb5", flags: { deleted: true }, only: (e) => root(e) === "user", outcome: /^Error \(not_found\)/,
    absent: (m) => new RegExp(m) },
  { name: "search: a deleted account among the people hits is left out",
    tool: "search", args: { kind: "user", query: "Berkeley" }, families: SEARCH, id: "berkeleyBioUser01", flags: { deleted: true }, only: (e) => !inSearch(e) },
  { name: "list_posts: a deleted account named by its slug is not resolved (its name is not shown)",
    golden: "list_posts af_top", id: "nmk3nLpQE89dMRzzN", flags: { deleted: true }, only: (e) => root(e) === "GetUserBySlug", outcome: /^Error \(not_found\)/, absent: (m) => new RegExp(m) },
  { name: "get_comments: a deleted account given as user is not resolved (its name is not shown)",
    golden: "get_comments user map", id: "paulfchristianoId", flags: { deleted: true }, only: (e) => root(e) === "GetUserBySlug", outcome: /^Error \(not_found\)/,
    absent: (m) => new RegExp(m) },
  // A purged spam account (`deleteContent`): the site's profile page answers 404 and its people search leaves it out, but the
  // forum's API still returns it, so only the server's own check hides it.
  { name: "find: a purged account is not offered as a slug guess",
    tool: "find", args: { items: [{ kind: "user", query: "Pat Namesake" }] }, families: FIND, id: "patNamesake000002", flags: { deleteContent: true } },
  { name: "get_links: a link to a purged account names no one",
    golden: "get_links post both", id: "nmk3nLpQE89dMRzzN", flags: { deleteContent: true }, only: (e) => root(e) === "GetUserBySlug", absent: (m) => new RegExp(m) },
  { name: "get_user: a purged account's profile is not shown",
    golden: "get_user example 5", id: "EE3myGHTpvb8h9hb5", flags: { deleteContent: true }, only: (e) => root(e) === "user", outcome: /^Error \(not_found\)/,
    absent: (m) => new RegExp(m) },
  { name: "get_user: a purged account named by its slug is not resolved",
    golden: "get_user example 5", id: "EE3myGHTpvb8h9hb5", flags: { deleteContent: true }, only: (e) => root(e) === "GetUserBySlug", outcome: /^Error \(not_found\)/,
    absent: (m) => new RegExp(m) },
  { name: "get_comments: a purged account given as user is not resolved (its name is not shown)",
    golden: "get_comments user map", id: "paulfchristianoId", flags: { deleteContent: true }, only: (e) => root(e) === "GetUserBySlug", outcome: /^Error \(not_found\)/,
    absent: (m) => new RegExp(m) },
  { name: "search: a purged account among the people hits is left out",
    tool: "search", args: { kind: "user", query: "Berkeley" }, families: SEARCH, id: "berkeleyBioUser01", flags: { deleteContent: true }, only: (e) => !inSearch(e) },
  { name: "get_reactions: a purged reactor is not named",
    golden: "get_reactions comment", id: "aliceUserId000001", flags: { deleteContent: true }, only: (e) => root(e) === "users", absent: () => /user_slug alice\b/ },
];

const COMMENTS: Case[] = [
  { name: "first_use: a deleted comment's placeholder is not a candidate",
    golden: "first_use example 4", id: "RloComment0000001", flags: { deleted: true, deletedPublic: true, deletedReason: "spam" },
    only: (e) => !inSearch(e), absent: () => /comment_id RloComment0000001/ },
  { name: "get_post: a deleted review shows only its reason, not its author or karma",
    golden: "get_post header", id: "agiReview00000001",
    flags: (o, m) => Object.assign(o, { deleted: true, deletedPublic: true, deletedReason: "spam", user: { ...(o.user as object), displayName: m } }),
    absent: (m) => new RegExp(`${m}|by [^\\n]*comment_id agiReview00000001`) },
  { name: "get_user: a comment by someone else in the person's comment list is left out",
    golden: "get_user example 5", id: "AxelCmt0000000001",
    flags: (o, m) => Object.assign(o, { userId: "OtherUserId000001", user: { _id: "OtherUserId000001", slug: "other_user", displayName: m, deleted: false, deleteContent: false } }),
    absent: () => /AxelCmt0000000001|PLANTED/ },
  { name: "get_feed: a rejected comment on a wiki page in the wiki feed is left out",
    golden: "get_feed wiki_activity", id: "waDiscussCmnt0001", flags: { rejected: true }, absent: () => /waDiscussCmnt0001/ },
  { name: "get_post: a rejected review is not listed and its author is not named",
    golden: "get_post header", id: "agiReview00000002",
    flags: (o, m) => Object.assign(o, { rejected: true, user: { ...(o.user as object), displayName: m } }) },
  { name: "get_post: a rejected debate turn is not shown",
    golden: "get_post debate", id: "kwaTurn0000000001",
    flags: (o, m) => Object.assign(o, { rejected: true, user: { ...(o.user as object), displayName: m } }) },
  { name: "get_comments: a deleted comment asked for by id does not name its author in the request line",
    golden: "get_comments comment", id: "replyPaul00000001",
    flags: (o, m) => Object.assign(o, { deleted: true, deletedPublic: true, deletedReason: "spam", user: { ...(o.user as object), displayName: m } }),
    absent: (m) => new RegExp(m) },
];

const PAGES: Case[] = [
  { name: "find: a deleted page found by its slug is not a candidate",
    tool: "find", args: { items: [{ kind: "tag", query: "Admin Only Tag" }] }, families: FIND,
    extra: () => [
      searchEntry({ index: "tags", query: "Admin Only Tag", page: 0, hitsPerPage: 10, facetFilters: [] }, { hits: [], nbHits: 0 }, "recheck"),
      searchEntry({ index: "tags", query: "Admin Only Tag", page: 0, hitsPerPage: 3, facetFilters: [["wikiOnly:true"]] }, { hits: [], nbHits: 0 }, "recheck"),
    ],
    id: "adminOnlyTag00001", flags: { deleted: true } },
  { name: "find: a deleted lens's slug does not stand for its page",
    tool: "find", args: { items: [{ kind: "tag", query: "bayes-rule-guide" }] }, families: FIND, id: "BayesGuideLens001", flags: { deleted: true },
    absent: () => /lens slug/ },
  { name: "find: a lens's slug does not stand for its page when the page is deleted",
    tool: "find", args: { items: [{ kind: "tag", query: "bayes-rule-guide" }] }, families: FIND, id: "RkznxXmmh9b5ovdSq", flags: { deleted: true },
    only: (e) => root(e) === "TagPreview", under: "tag", absent: () => /lens slug/ },
  { name: "get_feed: a comment on a deleted wiki page in the wiki feed is left out",
    golden: "get_feed wiki_activity", id: "sYm3HiWcfZvrGu3ui", flags: { deleted: true }, under: "tag", absent: () => /waDiscussCmnt0001/ },
  { name: "get_links: a deleted lens is not named",
    golden: "get_links tag incoming", id: "BayesGuideLens001", flags: { deleted: true } },
  { name: "list_tags: a deleted core tag is not named in the refusal",
    golden: "list_tags bad_input non-core", id: "sYm3HiWcfZvrGu3ui", flags: { deleted: true }, only: (e) => root(e) === "tag", outcome: /^Error \(bad_input\)/ },
  // The server refuses this answer as its own failure (the forum contradicts itself); either way the page is not shown.
  { name: "get_tag: a lens whose page the forum's preview marks deleted does not show the page",
    golden: "get_tag lens slug", id: "RkznxXmmh9b5ovdSq", flags: { deleted: true }, only: (e) => root(e) === "TagPreview", under: "tag",
    outcome: /^(get_tag — |Error \(internal\))/ },
];

const SEQUENCES: Case[] = [
  { name: "search: a hidden sequence among the hits is left out",
    tool: "search", args: { kind: "sequence", query: "alignment basics" }, families: SEARCH, extra: sequenceHits,
    id: "SeqLightB00000001", flags: { hidden: true }, only: (e) => !inSearch(e) },
  // A refused sequence comes back as null, the only value the check refuses, so nothing planted can print: with the check off
  // the call fails instead (it reads the null's id). The test holds the reply to a normal one that names nothing.
  { name: "get_post: a canonical sequence the forum refused is not named, and the call still answers",
    tool: "get_post", args: { post: "OtherSeqPost00001", include_body: false }, families: GET_POST,
    id: "OtherSeqPost00001", flags: { canonicalSequence: null }, absent: () => /HiddenSequence001/ },
  { name: "list_sequences: a person's sequence that became hidden is not listed",
    golden: "list_sequences by person", id: "SeqLightB00000001", flags: { hidden: true }, only: (e) => !("sequenceIds" in terms(e)), extra: () => {
      // The hydrate of the two sequences still listed.
      const ids = ["SeqLightE00000001", "SeqLightA00000001"];
      const e = structuredClone(loadFamilies("sequences").find((x) => (terms(x).sequenceIds as string[] | undefined)?.includes("SeqLightB00000001"))!);
      Object.assign(e.match, { terms: { sequenceIds: ids }, limit: 2 });
      const r = e.result as { results: { _id: string }[] };
      r.results = r.results.filter((x) => ids.includes(x._id));
      return [e];
    } },
  { name: "list_sequences: a sequence the hydrate by id returns hidden is not listed",
    golden: "list_sequences by person", id: "SeqLightB00000001", flags: { hidden: true }, only: (e) => "sequenceIds" in terms(e) },
];

const CASES: Case[] = [...POSTS, ...ACCOUNTS, ...COMMENTS, ...PAGES, ...SEQUENCES];

async function run(c: Case): Promise<string[]> {
  const g = c.golden === undefined ? undefined : GOLDEN.find((x) => x.name === c.golden);
  if (c.golden !== undefined && g === undefined) throw new Error(`no golden case ${c.golden}`);
  const tool = (c.tool ?? g!.tool) as ToolName;
  const args = c.args ?? g!.args;
  const families = c.families ?? g!.families;
  const extra = [...(c.extra?.() ?? []), ...(g?.extra?.() ?? [])];
  const marker = "PLANTED-RC-" + c.id;
  const plants = planted(c, families, extra, marker);
  if (c.only?.({ source: "", match: { root: "" } }) !== false) expect(plants.length, "the document is in the forum's answers").toBeGreaterThan(0);
  const h = createHarness({ families, extra: [...plants, ...extra] });
  const texts = [(await h.call(tool, args)).text];
  const cursor = printedCursor(texts[0]!);
  if ((c.follow ?? g?.follow) && cursor) texts.push((await h.call(tool, { cursor })).text);
  expect(findMarkers(h.logLines.join("\n")), "the log").toEqual([]);
  for (const t of texts) {
    expect(t).toMatch(c.outcome ?? new RegExp(`^${tool} — `));
    if (c.absent) expect(t).not.toMatch(c.absent(marker));
    else { expect(findMarkers(t)).toEqual([]); expect(t).not.toContain(c.id); }
  }
  return texts;
}

describe("the server's own re-checks of what the forum returns", () => {
  for (const c of CASES) it(c.name, async () => { await run(c); });
});

// find re-reads the candidates still to show when it continues (its cursor holds ids, not documents): one that became hidden
// between the pages is dropped then.

type Kind = "post" | "user" | "sequence";

/** `n` candidates of `kind` for the query "planted continuation", with long names so that a page at 2,000 tokens holds only some. */
function manyCandidates(kind: Kind, n: number): { entries: FixtureEntry[]; ids: string[] } {
  const ids = Array.from({ length: n }, (_, k) => `rcCand${kind.slice(0, 3)}${String(k + 1).padStart(8, "0")}`);
  const long = (k: number) => `Candidate ${k + 1} ` + "with a long and wordy name ".repeat(8);
  const query = "planted continuation";
  const source = "recheck";
  const index = { post: "posts", user: "users", sequence: "sequences" }[kind];
  const hits = searchEntry({ index, query }, { hits: ids.map((id, k) => ({ objectID: id, _id: id, title: long(k), displayName: long(k) })), nbHits: n }, source);
  const docs = ids.map((id, k) => kind === "post" ? rawPostCard({ _id: id, title: long(k), slug: `candidate-${k + 1}` })
    : kind === "user" ? rawUserCard({ _id: id, slug: `candidate-${k + 1}`, displayName: long(k), karma: 5 })
    : rawSeqCard({ _id: id, title: long(k) }));
  const hydrate = kind === "post" ? gqlEntry({ root: "posts", view: "default" }, { results: docs }, source)
    : kind === "user" ? gqlEntry({ root: "users", view: "usersByUserIds" }, { results: docs }, source)
    : gqlEntry({ root: "sequences", view: "default" }, { results: docs }, source);
  const guess = gqlEntry({ root: "GetUserBySlug" }, null, source);
  return { entries: [hits, hydrate, guess], ids };
}

const CONTINUED: { kind: Kind; name: string; flags: Record<string, unknown> }[] = [
  { kind: "post", name: "a post that became rejected", flags: { rejected: true } },
  { kind: "post", name: "a post that became unlisted", flags: { unlisted: true } },
  { kind: "user", name: "an account that was deleted", flags: { deleted: true } },
  { kind: "sequence", name: "a sequence the forum now refuses", flags: {} },
  { kind: "sequence", name: "a sequence that became hidden", flags: { hidden: true } },
];

describe("find: a candidate hidden between pages is dropped from the continuation", () => {
  for (const c of CONTINUED) {
    it(`${c.kind}: ${c.name}`, async () => {
      const { entries, ids } = manyCandidates(c.kind, 40);
      const fixtures: FixtureEntry[] = [...entries, ...loadFamilies(...FIND)];
      const clock = createClock("2026-10-22T12:00:00.000Z");
      const forum = createFakeForum({ fixtures, sleep: clock.sleep, now: clock.now });
      const logs: string[] = [];
      const services = servicesFor(forum, { clock, logLines: logs });
      const call = (a: Record<string, unknown>) => callTool({ tools: TOOLS, services, now: clock.now }, "find", a).then((o) => o.text);
      const first = await call({ items: [{ kind: c.kind, query: "planted continuation" }], limit: 40, max_tokens: 2000 });
      expect(first).toMatch(/^find — /);
      const later = ids.filter((id) => !first.includes(id));
      expect(later.length, "the first page leaves candidates for the next").toBeGreaterThan(1);
      const hidden = later[0]!;
      const marker = `PLANTED-RC-${hidden}`;
      // From now on the forum answers with the document hidden (or, for `{}` on a sequence, refused: no row at all).
      const reread = structuredClone(entries[1]!);
      const rows = (reread.result as { results: Record<string, unknown>[] }).results;
      if (Object.keys(c.flags).length === 0) rows.splice(rows.findIndex((r) => r._id === hidden), 1);
      else patchIn(rows, hidden, (o) => Object.assign(o, c.flags, { title: marker, displayName: marker }));
      fixtures.unshift(reread);
      const next = await call({ cursor: printedCursor(first)! });
      expect(next).toMatch(/^find — /);
      expect(next).toContain(later[1]!);
      expect(next).not.toContain(hidden);
      expect(findMarkers(next)).toEqual([]);
      expect(findMarkers(logs.join("\n")), "the log").toEqual([]);
    });
  }
});

describe("find: an identifier candidate hidden between pages", () => {
  // Item 2 names a post by id; item 1's forty long candidates push it past the first page. When the cursor is followed, the
  // forum re-reads the rows still to show, and by then the post has become rejected. (With `rejected: false` the same set-up
  // prints item 2 under its new title, which shows the re-read reaches it.)
  const AGI = "uMQ3cqWDPHhjtiesc";
  const pagesAfter = async (rejected: boolean): Promise<{ pages: string[]; logs: string[] }> => {
    const { entries } = manyCandidates("post", 40);
    const fixtures: FixtureEntry[] = [...entries, ...loadFamilies(...FIND)];
    const clock = createClock("2026-10-22T12:00:00.000Z");
    const forum = createFakeForum({ fixtures, sleep: clock.sleep, now: clock.now });
    const logs: string[] = [];
    const services = servicesFor(forum, { clock, logLines: logs });
    const call = (a: Record<string, unknown>) => callTool({ tools: TOOLS, services, now: clock.now }, "find", a).then((o) => o.text);
    const first = await call({ items: [{ kind: "post", query: "planted continuation" }, { kind: "post", query: AGI }], limit: 50, max_tokens: 2000 });
    expect(first).not.toContain("Item 2");
    const reread = structuredClone(entries[1]!);
    (reread.result as { results: unknown[] }).results.push(rawPostCard({ _id: AGI, title: "PLANTED-RC-identifier", slug: "agi-ruin-a-list-of-lethalities", rejected }));
    fixtures.unshift(reread);
    const pages: string[] = [];
    for (let cursor = printedCursor(first); cursor !== undefined && pages.length < 10; cursor = printedCursor(pages.at(-1)!)) pages.push(await call({ cursor }));
    expect(pages.at(-1)).toMatch(/End of results\.$/);
    for (const t of pages) expect(t).toMatch(/^find — /);
    return { pages, logs };
  };

  it("control: the post still public is printed on a later page", async () => {
    expect((await pagesAfter(false)).pages.join("\n")).toMatch(/Item 2 · post "uMQ3cqWDPHhjtiesc"[^]*PLANTED-RC-identifier/);
  });

  it("a post given by id that became rejected is not shown on the continuation (an identifier needs only be public)", async () => {
    const { pages, logs } = await pagesAfter(true);
    const text = pages.join("\n");
    expect(findMarkers(text)).toEqual([]);
    expect(findMarkers(logs.join("\n")), "the log").toEqual([]);
    expect(text).not.toContain(`post_id ${AGI}`);
  });
});

describe("list_comments: a comment whose post hides its karma, with a score still given", () => {
  // The other tests give hidden-karma rows a null score, which the same line also refuses; here the forum still sends a
  // number, so only `hideKarma` keeps the row out of a karma-ordered list.
  const EY = "nmk3nLpQE89dMRzzN";
  const FAMILIES: readonly FixtureFamily[] = ["users", "posts", "comments", "lists", "joins"];

  it("a person's top (a light set ranked here): the row is not ranked or listed", async () => {
    const light = [
      rawCommentLight({ _id: "HiddenKarmaTop001", baseScore: 20, userId: EY, postedAt: "2025-01-01T00:00:00.000Z" }),
      rawCommentLight({ _id: "PLANTEDHiddenKrm1", baseScore: 99, hideKarma: true, userId: EY, postedAt: "2025-01-02T00:00:00.000Z" }),
    ];
    const full = (id: string, score: number, hideKarma = false) => rawCommentList({ _id: id, userId: EY, baseScore: score, hideKarma });
    const h = createHarness({ families: FAMILIES, extra: [
      gqlEntry({ root: "comments", view: "allRecentComments", terms: { userId: EY, sortBy: "new" }, limit: 2000 }, { results: light, totalCount: 2 }, "recheck"),
      gqlEntry({ root: "comments", view: "default", terms: { commentIds: ["HiddenKarmaTop001"] } }, { results: [full("HiddenKarmaTop001", 20)] }, "recheck"),
      gqlEntry({ root: "comments", view: "default" }, { results: [full("PLANTEDHiddenKrm1", 99, true), full("HiddenKarmaTop001", 20)] }, "recheck"),
    ] });
    // limit 1: were the hidden row ranked, it would take the one place and the page would come back empty.
    const out = (await h.call("list_comments", { user: "eliezer_yudkowsky", sort: "top", limit: 1 })).text;
    expect(out).toMatch(/^list_comments — /);
    expect(out).toContain("comment_id HiddenKarmaTop001");
    expect(findMarkers(out)).toEqual([]);
    expect(findMarkers(h.logLines.join("\n")), "the log").toEqual([]);
  });

  it("site-wide top (full rows in the forum's order): the row is not listed", async () => {
    const at = { after: "2024-03-01T00:00:00.000Z", before: "2024-04-01T00:00:00.000Z" };
    const rows = [
      rawCommentList({ _id: "PLANTEDHiddenKrm2", baseScore: 99, hideKarma: true, postedAt: "2024-03-10T00:00:00.000Z", post: rawPostRef({ _id: "uMQ3cqWDPHhjtiesc" }), postId: "uMQ3cqWDPHhjtiesc" }),
      rawCommentList({ _id: "HiddenKarmaTop002", baseScore: 9, postedAt: "2024-03-11T00:00:00.000Z", post: rawPostRef({ _id: "uMQ3cqWDPHhjtiesc" }), postId: "uMQ3cqWDPHhjtiesc" }),
    ];
    const h = createHarness({ families: FAMILIES, extra: [gqlEntry({ root: "comments", view: "allRecentComments", terms: { sortBy: "top", ...at }, limit: 20 }, { results: rows }, "recheck")] });
    const out = (await h.call("list_comments", { sort: "top", date_from: "2024-03-01", date_to: "2024-03-31" })).text;
    expect(out).toMatch(/^list_comments — /);
    expect(out).toContain("comment_id HiddenKarmaTop002");
    expect(findMarkers(out)).toEqual([]);
    expect(findMarkers(h.logLines.join("\n")), "the log").toEqual([]);
  });
});

describe("find: sequences on the first page", () => {
  it("a sequence the hydrate by id returns hidden is not a candidate", async () => {
    const { entries } = manyCandidates("sequence", 3);
    patchIn(entries[1]!.result, "rcCandseq00000002", (o) => Object.assign(o, { hidden: true, title: "PLANTED-RC-seqhydrate" }));
    const h = createHarness({ families: FIND, extra: entries });
    const out = (await h.call("find", { items: [{ kind: "sequence", query: "planted continuation" }] })).text;
    expect(out).toMatch(/^find — /);
    expect(out).toContain("sequence_id rcCandseq00000001");
    expect(out).not.toContain("rcCandseq00000002");
    expect(findMarkers(out)).toEqual([]);
    expect(findMarkers(h.logLines.join("\n")), "the log").toEqual([]);
  });

  // The forum answers a book's sequence it refuses with null, so nothing planted can print: with the check off the call fails
  // instead (it reads the null's id). The test holds the reply to a normal one.
  it("a book's sequence the forum refuses (null) is left out, and the call still answers", async () => {
    const listing = structuredClone(loadFamilies("sequences").find((e) => root(e) === "collections")!);
    let found = false;
    patchIn(listing.result, "5g5TkQTe9rmPS5vvM", () => { found = true; });
    for (const c of (listing.result as { results: { books: { title: string; sequences: unknown[] }[] }[] }).results)
      for (const b of c.books) if (b.title === "Map and Territory") b.sequences.push(null);
    expect(found).toBe(true);
    const h = createHarness({ families: FIND, extra: [listing] });
    const out = (await h.call("find", { items: [{ kind: "sequence", query: "Map and Territory" }] })).text;
    expect(out).toMatch(/^find — /);
    expect(out).toContain("book \"Map and Territory\"");
    expect(out).toContain("sequence_id 5g5TkQTe9rmPS5vvM");
  });
});

describe("get_user: af_only's comment scan keeps only the person's AF comments", () => {
  it("a light row that is not on AF does not count toward a hand-off", async () => {
    const g = GOLDEN.find((x) => x.name === "get_user af_only")!;
    const h = createHarness({ families: g.families, extra: g.extra!() });
    const out = (await h.call("get_user", { ...g.args, limit: 1 })).text;
    expect(out).toMatch(/^get_user — /);
    expect(out).toContain("comment_id AxelLight00000002");
    expect(out).not.toMatch(/list_comments \{user: "axel-hojmark"/);
  });
});

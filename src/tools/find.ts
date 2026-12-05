// Layer 2. The `find` tool: names, titles and topics → ranked candidates with exact ids, in at most 3 requests. Request 1 is
// one search POST with a query per item and index (the search plan: the wiki-only `tags` query, the abbreviation's long form,
// further pages while `limit` needs them and the 4 MB estimate allows); request 2 re-reads every hit live and adds what search
// cannot give (the live re-read: slug fallbacks for posts, slug guesses for people, `tag(_id)` per tag hit plus the tag and
// lens slug lookups, the collections listing, the `commented_on` post, and each identifier item's resolution); request 3 is the
// `commented_on` post's comment forest, read only once that post is confirmed public (the commenter match). A forum URL or a
// 24-hex id is resolved and never searched; a bare 17-character query is resolved and searched in the same two requests, and
// falls back to the search outcome when it is neither an id nor a slug ("Superintelligence" is a word). Collections and books,
// which search does not index, are matched by title (collections also by the alias table and their own slug). Candidates are
// ranked and given the labels in `LABEL`, a best match is marked only when one candidate is clearly right (for people, the
// name-and-karma rule), hidden ones are dropped (the visibility check: unlisted posts and hidden sequences only as
// identifiers), `af_only` removals are counted, and every kept post, person card, tag and sequence goes into the resolution
// cache (a commenter shown without a card is not). An item lists at most `limit` candidates, plain search hits giving way
// first, because search alone can fill the page and what the other lookups found comes after it; the reply ends by saying
// when an item had more. The reply lists each item's candidates under its header, each in the form page 1 stored for it
// (`formsOf`, spec §2): an item with a best match prints it as its full record, then 3 runners-up compact and the rest as
// minimal lines; one without prints every candidate compact; every form keeps its match label. Tag names print once per
// page; people, posts and sequences always in full (spec §4, `namedItems`). A continuation re-reads the next candidates by
// id and applies the visibility rules again (`list` paging over the rendered candidates).
import { z } from "zod";
import { CONFIG } from "../config";
import { toPostRecord } from "../domain/posts";
import { toSequenceRecord } from "../domain/sequences";
import { toTagRecord } from "../domain/tags";
import { toUserRecord } from "../domain/users";
import {
  attributable, maskSeqRef, mdocPublic, postListable, postPublic, sequenceListable, sequencePublic, tagPublic, tagSurfaced, userPublic,
} from "../domain/visibility";
import { badInput, CallStopped, callTimeLimitError, internalError, isForumFailure, isToolError, type ToolError } from "../errors";
import { buildSearch, estimateBytes } from "../forum/search";
import { findAlias, findHydrateOps, type FindHydratePlan } from "../forum/templates/find";
import { parseLink, parseRef, slugify } from "../ids/parse";
import { readResolution, rememberResolution, resolutionOps, resolvedFrom } from "../ids/resolve";
import { fingerprint, listPage } from "../paging/pager";
import { FORUM_TEXT, LIMIT_MAX, P } from "../params/vocabulary";
import { CAVEAT, emptyText, errorText, FLAG, fmtInt, partialLine, postLinksLine } from "../render/messages";
import { NameRegistry, namedItems, seenAll, type Named } from "../render/names";
import {
  afWord, compactPostLine, counted, introduceAll, personShown, postLine, postLineNames, seqRefText, sequenceLineShown, tagCardShown, userCard, type Shown as Printed,
} from "../render/records";
import { day } from "../text/dates";
import { foldForMatch, queryTermsIn, sanitizeQuery } from "../text/phrases";
import { oneLine } from "../text/sanitize";
import type {
  AliasResults, CallContext, Category, CollectionSlug, Consumed, CursorEntry, Facet, Footer, Forest, GqlOp, PageItem, ParsedRef,
  RawBook, RawCollection, RawMdocRef, RawPostCard, RawPostFull, RawSeqCard, RawTagCard, RawUserCard, RawUserRef, Resolved, SearchIndex,
  SearchSpec, Services, StreamState, ToolDef, ToolOutput, UserPerson,
} from "../types";
import { checkContinuation, givenArgs, isRecord, mint, nextText, openContinuation, reply, resumedFrom, searchHitId, setting } from "./common";
import { aliasData, collectionsCached, loadCollectionsListing, loadForest } from "./loaders";
import { inQuotes, SEP } from "../text/format";

interface FindItem { kind: "post" | "user" | "tag" | "sequence"; query: string; commented_on?: string }
type FindParams = { items?: FindItem[]; af_only: boolean; limit: number; cursor?: string; max_tokens: number };

type ItemKind = FindItem["kind"];
type CandKind = "post" | "user" | "tag" | "sequence" | "collection" | "book";
type ListState = Extract<StreamState, { kind: "list" }>;
type Role = "main" | "wiki" | "alias";

/**
 * One row of the reply as the cursor keeps it (ids, numbers and server labels only, never forum text): a candidate; an item's
 * line when it has none (`none`, with the number of non-AF candidates af_only removed and the number of commenters it left out
 * unchecked); or the closing "Also searched" lines (`also`). A `none` line is written when it is printed: an identifier that did
 * not resolve (`again`) is resolved again, since its error can quote forum titles; so is an identifier printed as its echo (a lens,
 * a summary, a collection outside the listing), whose id alone would re-read as its page's card. An item whose part of
 * request 2 or 3 the forum failed (`partial`, the error's category) prints its `Partial:` line again from that category alone.
 */
interface Row { item: number; kind: CandKind | "none" | "also"; id: string; label: string; best: boolean; removed?: number; unchecked?: number; again?: true;
  partial?: Category;
  /** How a candidate prints (`formsOf`), decided on page 1 and kept, so that a continuation prints the same split. */
  form?: CandForm;
  /** A post search hit that is also the query's slug row: kept whatever its author, on page 1 and on continuations. */
  bySlug?: true }
/** What an item prints under its header before its first row: the post whose commenters came first, and its note lines. */
interface ItemHead { post?: string; notes: string[] }
interface FindData { cands: Row[]; heads: ItemHead[]; more?: string; from?: number }

/** The document a candidate row is printed from. */
type Shown =
  | { kind: "post"; doc: RawPostCard }
  | { kind: "user"; doc: RawUserCard }
  | { kind: "person"; person: UserPerson }              // a commenter whose card was not read
  | { kind: "tag"; doc: RawTagCard }
  | { kind: "echo"; text: string; named: Named[] }      // an identifier lens or summary (its page named), or a collection outside the listing
  | { kind: "sequence"; doc: RawSeqCard }
  | { kind: "collection"; doc: RawCollection }
  | { kind: "book"; doc: RawBook; slug: string };

/**
 * A candidate while one item is ranked: `group` orders it, `exact` marks an exact title or name, `plain` a search hit
 * with nothing else behind it, the first to go when an item has more candidates than `limit`.
 */
interface Cand {
  kind: CandKind; id: string; label: string; group: number; shown: Shown; exact: boolean; guessOnly?: boolean; plain?: true; bySlug?: true;
  /** A commenter of commented_on whose name or slug holds every word of the query: only these can be the best match as commenters. */
  matched?: true;
}
/**
 * One item's result: its kept candidates in order, its best match, its header notes, and what af_only left out: `removed`
 * candidates checked and found not on AF, `unchecked` commenters whose AF membership could not be checked.
 */
interface Outcome { cands: Cand[]; best?: Cand; head: ItemHead; removed: number; unchecked: number; failure?: string; failedAs?: Category; partial?: true }
interface Expansion { item: number; short: string; long: string }

const TITLE = "Which post, person, topic or sequence is this name?";
/** The tool description, verbatim. */
const DESCRIPTION_QUOTE =
  "Resolve names to exact identifiers for the other tools. items: 1–5 {kind, query}, each resolved alone: kind post (a title), user (a display name or handle, current or old), tag (a topic, tag or wiki page name) or sequence (a sequence, book or collection title). limit counts candidates per item (plain search hits give way first). \"best match\" is marked only when, among the candidates read, one is clearly right: the identifier given, or the only exact match (people: also by far the highest karma; with commented_on, the only matching commenter); otherwise choose from the list or ask the user. Posts: give the full title; fragments often rank posts that quote it first, and titles are not unique. Accents matter (\"Højmark\" ≠ \"Hojmark\"); slug guesses are labelled \"may be a namesake\". For someone who commented on a known post, add commented_on to the user item (a post identifier, or \"item:N\" for item N's best match): that post's commenters are matched first, which is how \"Paul Christiano\" finds paulfchristiano. Topics: the forum expands no abbreviations; common ones (LLM, RLHF, AGI, ...) are also searched in long form. Wiki-only pages (articles the site doesn't offer as tags, though some hold posts) are labelled. af_only keeps AF posts and sequences and, for user items, AF members. Karma and counts are re-read live.";

const SEARCH_TASK = "searching for the names";
const HYDRATE_TASK = "reading the candidates";

/** The candidate labels, exactly as printed. */
const LABEL = {
  identifier: "identifier",
  exactTitle: "exact title",
  exactName: "exact name",
  titleContains: "search; title contains the query",
  search: "search",
  foundBySlug: "found by slug; not among the search hits read",
  notCommenter: "search; not a commenter on this post",
  namesake: "slug match (may be a namesake)",
  slug: "slug",
  oldSlug: "earlier slug",
  lensSlug: "lens slug",
  collection: "collection",
  alias: (long: string): string => `alias: ${long}`,
  book: (collection: string): string => `book in ${collection}`,
  commented: (n: number): string => `commented on this post ${fmtInt(n)} time${n === 1 ? "" : "s"}`,
} as const;

/** The hint for each kind of item that matched nothing, verbatim. */
const HINT: Readonly<Record<ItemKind, string>> = {
  post: "give the full title, or search {phrases: [...]}",
  user: "check the spelling including accents; if they commented on a known post, add commented_on",
  tag: "spell out abbreviations; there may be no tag for this topic: search {query: …} finds posts by words",
  sequence: "collections are matched by title, alias or slug, and books by title only",
};

/** Why an exact-name account is not the best match: `OUTRANKED` whenever it is true, else the half of the name-and-karma rule it fails. */
const OUTRANKED = "an exact-name account exists, but another candidate has higher karma";
const BELOW_TEN = "an exact-name account exists, but its karma is below 10";
const NOT_TEN_TIMES = "an exact-name account exists, but its karma is not ten times that of every other candidate";
const IGNORED_HIDDEN = "commented_on ignored: no publicly visible post opens by that id or slug";
/** A commenter matched by part of a word is not clearly right when another candidate has exactly the query's name. */
const EXACT_NOT_COMMENTER = "an exact-name account exists, but it is not a commenter on this post";
/** At most one discussion is read per call (1 search + 1 GraphQL + 0–1 forest). */
const IGNORED_ONE_FOREST = "commented_on ignored: only one post's commenters are read per call; ask for this item in another call";
const ignoredNoBest = (n: number): string => `commented_on ignored: item ${n} has no best match`;
const nonAf = (n: number): string => `${fmtInt(n)} non-AF candidate${n === 1 ? " was" : "s were"} left out`;
/** A commenter whose card request 2 did not read cannot be checked for AF membership, so af_only leaves him out unchecked. */
const unchecked = (n: number): string => `${fmtInt(n)} commenter${n === 1 ? " was" : "s were"} left out because AF membership could not be checked (repeat without af_only to see them)`;
/**
 * The header note of a bare 17-character query that resolved as neither id nor slug and was searched instead.
 * The same words for a hidden and a missing document, and no forum text, so the note can live in the cursor.
 */
function notAnId(it: FindItem): string {
  const entity = { post: "post", user: "user", tag: "wiki page", sequence: "sequence" }[it.kind];
  const key = it.kind === "sequence" ? "id" : "id or slug";
  const as = it.kind === "post" || it.kind === "sequence" ? "title" : "name";
  // The forum's slug lookup skips some public posts, so for a post it is what opens, not what exists.
  const verb = it.kind === "post" ? "opens by" : "has";
  return `not an ${key}: no publicly visible ${entity} ${verb} the ${key} ${queryText(it.query)}; searched as a ${as} instead`;
}

const INDEX: Readonly<Record<ItemKind, SearchIndex>> = { post: "posts", user: "users", tag: "tags", sequence: "sequences" };
const AF_FACET: Facet = { field: "af", value: true };
const WIKI_ONLY: Facet = { field: "wikiOnly", value: true };
/** The selections of an identifier item's resolution. */
const IDENTIFIER_SELECT = { post: "...POST_CARD", user: "...USER_CARD", tag: "...TAG_CARD", sequence: "...SEQ_CARD" } as const;
/** The `commented_on` post is asked and read like a resolution, with its aliases prefixed `c` (`cp`, `cs`, `cl`). */
const COMMENTED_ON_PREFIX = "c";
const HIDDEN_CATEGORIES: ReadonlySet<Category> = new Set(["not_found", "not_public", "login_only"]);

/**
 * The line of an item whose part of request 2, or whose discussion (request 3), the forum failed (one alias error): the page lists the other items, and this
 * line says the item was not read and how to read it again. A continuation has only the category (the message is forum text).
 */
function unreadLine(e: ToolError | Category): string {
  const why = typeof e === "string" ? `Partial: candidates unavailable (${e}).` : partialLine("candidates", e);
  return `${why} Call find again with this item to read it.`;
}

/** An item that could not be read because its part of request 2 or its discussion (request 3) failed: no candidate, its note lines kept. */
const unreadOutcome = (e: ToolError, note: string | undefined): Outcome =>
  ({ cands: [], head: { notes: note === undefined ? [] : [note] }, removed: 0, unchecked: 0, failure: unreadLine(e), failedAs: e.category, partial: true });

/**
 * `read()`, or the forum failure it threw: a part of request 2 shared by several items fails only the items that read it. A
 * caller's mistake (`bad_input`) or a bug is still the call's error.
 */
function attempt<T>(read: () => T, empty: T): { value: T; error?: ToolError } {
  try {
    return { value: read() };
  } catch (e) {
    if (isForumFailure(e)) return { value: empty, error: e };
    throw e;
  }
}

/** The fewest hits read per item, so that a small `limit` changes what is listed and not which candidate is the best match. */
const MIN_HITS = 10;
const ITEM_RE = /^item:(\d+)$/;
/** A slug guess has a slug's shape (as `SLUG_RE` in ids/parse, lower case): real slugs can start with `_`, such as `_ozymandias`. */
const GUESS_RE = /^[a-z0-9_-]+$/;
/** The old wiki's host: a URL on it is no name to search, and parse refuses it with the page's name to search instead. */
const OLD_WIKI_URL = /^(?:https?:\/\/)?(?:www\.)?wiki\.lesswrong\.com(?:[/?#]|$)/i;
const NAME = CONFIG.render.caps.name;
const QUERY_CAP = 300;
const RECORD_INDENT = "     ";
/** How a candidate prints: the best match's full record, a compact record, or one minimal line (spec §2). */
export type CandForm = "full" | "compact" | "minimal";
/** Under a best match, this many runners-up print compact; the rest within `limit` print minimal. */
const RUNNERS_UP = 3;
/** A tag or wiki page candidate's description excerpt is cut here (cards elsewhere cut at the excerpt cap, 280). */
const TAG_EXCERPT_CHARS = 100;

const queryText = (q: string): string => inQuotes(oneLine(q, QUERY_CAP));

// identifier queries and the search plan

/** A forum URL or a 24-hex id is resolved directly, never searched (neither can be a word). */
function isDirectQuery(query: string): boolean {
  const q = query.trim();
  return /^[0-9a-f]{24}$/.test(q) || OLD_WIKI_URL.test(q) || parseLink(/^https?:\/\//i.test(q) ? q : `https://${q}`).onsite;
}

/** A bare 17-character query is resolved as an identifier and searched as a name in the same requests. */
function isWordLikeId(query: string): boolean {
  return /^[A-Za-z0-9]{17}$/.test(query.trim());
}

/** The reference an identifier query parses to; undefined for a query that only goes to search. */
function refOf(it: FindItem): ParsedRef | undefined {
  return isDirectQuery(it.query) || isWordLikeId(it.query) ? parseRef("query", it.query, [it.kind]) : undefined;
}

/** The long form of an abbreviation the whole query spells (case-insensitively, also with a trailing "s"). */
function expansionOf(text: string): string | undefined {
  const t = text.toLowerCase();
  return CONFIG.abbreviations.find(({ abbr }) => t === abbr.toLowerCase() || t === `${abbr.toLowerCase()}s`)?.long;
}

interface Planned { spec: SearchSpec; item: number; role: Role }

function searchPlan(items: readonly FindItem[], limit: number, afOnly: boolean): { planned: Planned[]; expansions: Expansion[] } {
  const planned: Planned[] = [];
  const mains: Planned[] = [];
  const expansions: Expansion[] = [];
  items.forEach((it, i) => {
    const item = i + 1;
    if (isDirectQuery(it.query)) return;
    const text = sanitizeQuery(it.query).text;
    if (text === "") return;
    const index = INDEX[it.kind];
    const hitsPerPage = Math.min(Math.max(limit, MIN_HITS), CONFIG.search.hitsPerPage[index]);
    const facets = afOnly && it.kind !== "tag" ? [AF_FACET] : [];
    const spec = (query: string, hits: number, f: readonly Facet[]): SearchSpec =>
      ({ index, sort: "relevance", query, page: 0, hitsPerPage: hits, ...(f.length > 0 && { facets: f }) });
    const main: Planned = { spec: spec(text, hitsPerPage, facets), item, role: "main" };
    planned.push(main);
    mains.push(main);
    if (it.kind === "tag") planned.push({ spec: spec(text, CONFIG.search.findWikiOnlyHits, [WIKI_ONLY]), item, role: "wiki" });
    const long = it.kind === "tag" || it.kind === "sequence" ? expansionOf(text) : undefined;
    if (long !== undefined) {
      planned.push({ spec: spec(long, hitsPerPage, facets), item, role: "alias" });
      expansions.push({ item, short: text, long });
    }
  });
  // Further pages of each item's main query, all second pages before any third, while the response estimate allows.
  for (let page = 1; ; page++) {
    const due = mains.filter((m) => page * m.spec.hitsPerPage! < limit);
    if (due.length === 0) break;
    for (const m of due) {
      const next: Planned = { ...m, spec: { ...m.spec, page } };
      if (estimateBytes(buildSearch([...planned, next].map((x) => x.spec))) > CONFIG.search.maxRequestBytes) return { planned, expansions };
      planned.push(next);
    }
  }
  return { planned, expansions };
}

/**
 * The items whose main query a larger limit (up to LIMIT_MAX) would read further: within the request's size estimate, the
 * largest limit can add no page for the later items.
 */
export function largerLimitReadsMore(items: readonly FindItem[], limit: number, afOnly: boolean): Set<number> {
  const mainHits = (plan: readonly Planned[], item: number): number =>
    plan.filter((x) => x.item === item && x.role === "main").reduce((n, x) => n + (x.spec.hitsPerPage ?? 0), 0);
  const now = searchPlan(items, limit, afOnly).planned;
  const widest = searchPlan(items, LIMIT_MAX, afOnly).planned;
  return new Set(items.map((_, i) => i + 1).filter((item) => mainHits(widest, item) > mainHits(now, item)));
}

/** The search queries in request order, the item number of each, and the abbreviations expanded. */
export function findSearchSpecs(
  items: readonly FindItem[], limit: number, afOnly: boolean,
): { specs: SearchSpec[]; owners: number[]; expansions: { item: number; short: string; long: string }[] } {
  const { planned, expansions } = searchPlan(items, limit, afOnly);
  return { specs: planned.map((x) => x.spec), owners: planned.map((x) => x.item), expansions };
}

// checks before any request

type Target = { item: number } | { ref: ParsedRef };

/** Errors, in item order: `commented_on` on a non-user item, `item:N` out of range or not a post item, a bad identifier; then `af_only` on tag items only. */
function checkItems(items: readonly FindItem[], afOnly: boolean): (Target | undefined)[] {
  const count = items.length;
  const targets = items.map((it, i): Target | undefined => {
    const n = i + 1;
    if (it.commented_on === undefined) return undefined;
    if (it.kind !== "user") throw badInput("commented_on", `item ${n} is a ${it.kind} item; only user items take commented_on`, "Move it to a user item.");
    const m = ITEM_RE.exec(it.commented_on.trim());
    if (m === null) return { ref: parseRef("commented_on", it.commented_on, ["post"]) };
    const target = Number(m[1]);
    if (target < 1 || target > count) {
      throw badInput(
        "commented_on", `"item:${target}" names no item of this call (it has ${count} item${count === 1 ? "" : "s"})`,
        `Use item:1 to item:${count}, counting from 1.`,
      );
    }
    if (target === n || items[target - 1]!.kind !== "post") throw badInput("commented_on", `"item:${target}" is not a post item`, "Point it at a post item.");
    return { item: target };
  });
  if (afOnly && items.every((it) => it.kind === "tag")) {
    throw badInput("af_only", "wiki pages have no AF status", "Remove af_only; it does not apply to tag items.");
  }
  return targets;
}

// matching and ranking

/** A title or name as compared for an exact match: NFC, lower case, straight quotes, collapsed spaces, trailing `.?!:;,` dropped (so composed and decomposed accents agree). */
function normalized(s: string | null | undefined): string {
  return (s ?? "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\u{2018}\u{2019}]/gu, "'")
    .replace(/[\u{201C}\u{201D}]/gu, '"')
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/[.?!:;,]+$/u, "")
    .trimEnd();
}

/** Up to three slug guesses for a person's name, each a plausible slug, tried in request 2. */
function userGuesses(query: string): string[] {
  const q = query.trim();
  const lower = q.toLowerCase();
  return [...new Set([slugify(q), lower.replace(/\s+/gu, ""), lower.replace(/\s+/gu, "_")])].filter((g) => GUESS_RE.test(g));
}

/** Candidates in group order (stable), the first of each kind and id kept. */
function ranked(cands: readonly Cand[]): Cand[] {
  const seen = new Set<string>();
  return [...cands].sort((a, b) => a.group - b.group).filter((c) => {
    const key = `${c.kind}:${c.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const afMember = (u: RawUserCard): boolean => (u.groups ?? []).includes(CONFIG.afGroup);

/** Whether a candidate stays under `af_only` (tag items never reach this). */
function keptByAf(s: Shown): boolean {
  switch (s.kind) {
    case "post":
    case "sequence":
      return s.doc.af;
    case "user":
      return afMember(s.doc);
    case "tag":
    case "echo":
    case "collection":
    case "book":
      return true;       // Items with no AF status are never removed
    case "person":
      return false;      // a commenter whose card was not read: his membership cannot be checked (counted as unchecked)
  }
}

/**
 * The ranked candidates without the ones `af_only` removes: `removed` counts those checked and found not on AF, `unchecked`
 * the commenters whose card was not read (removed too, but never called non-AF).
 */
function settled(cands: readonly Cand[], afOnly: boolean): { kept: Cand[]; removed: number; unchecked: number } {
  const all = ranked(cands);
  if (!afOnly) return { kept: all, removed: 0, unchecked: 0 };
  const kept = all.filter((c) => keptByAf(c.shown));
  const notChecked = all.filter((c) => c.shown.kind === "person").length;
  return { kept, removed: all.length - kept.length - notChecked, unchecked: notChecked };
}

/** At most `limit` candidates, in order: plain search hits go first, the last of them first, then whatever is past `limit`. */
function withinLimit(cands: readonly Cand[], limit: number): Cand[] {
  const kept = [...cands];
  for (let i = kept.length - 1; i >= 0 && kept.length > limit; i--) {
    if (kept[i]!.plain) kept.splice(i, 1);
  }
  return kept.slice(0, limit);
}

/** The only candidate of group 0 (an exact match), when there is exactly one. */
function onlyExact(kept: readonly Cand[]): Cand | undefined {
  const exact = kept.filter((c) => c.group === 0);
  return exact.length === 1 ? exact[0] : undefined;
}

/**
 * An anonymous post, or a post or sequence by an account that is not publicly visible (such as a deleted one), whose title holds
 * none of the query's words: found by search, it most likely matched on its author's name (the index keeps it), so listing it for
 * a person's name would point to who wrote it. Such a search hit is left out.
 */
function anonymousOffTitle(doc: { title: string; user: RawUserRef | null; hideAuthor?: boolean }, query: string | undefined): boolean {
  const text = query === undefined ? "" : sanitizeQuery(query).text;
  return (doc.hideAuthor === true || !userPublic(doc.user)) && queryTermsIn(text, text) && !queryTermsIn(doc.title, text);
}

function postOutcome(it: FindItem, hits: readonly string[], slugRows: readonly RawPostCard[], docs: ReadonlyMap<string, RawPostCard>, afOnly: boolean): Outcome {
  const q = normalized(it.query);
  const cands: Cand[] = [];
  for (const id of hits) {
    const doc = docs.get(id);
    if (doc === undefined) continue;
    const title = normalized(doc.title);
    const exact = title === q;
    const label = exact ? LABEL.exactTitle : title.includes(q) ? LABEL.titleContains : LABEL.search;
    const bySlug = slugRows.some((row) => row._id === id);
    const plain = !exact && !bySlug;
    if (anonymousOffTitle(doc, it.query) && !bySlug) continue;
    cands.push({ kind: "post", id, label, group: exact ? 0 : 1, shown: { kind: "post", doc }, exact, ...(plain && { plain }), ...(bySlug && { bySlug: true as const }) });
  }
  for (const doc of slugRows) {
    if (cands.some((c) => c.id === doc._id)) continue;
    const exact = normalized(doc.title) === q;
    const label = exact ? `${LABEL.exactTitle}; ${LABEL.foundBySlug}` : LABEL.foundBySlug;
    cands.push({ kind: "post", id: doc._id, label, group: exact ? 0 : 2, shown: { kind: "post", doc }, exact });
  }
  const { kept, removed, unchecked: notChecked } = settled(cands, afOnly);
  return { cands: kept, best: onlyExact(kept), head: { notes: [] }, removed, unchecked: notChecked };
}

/** For `commented_on`: every commenter of the discussion by user id, with their attributable comments only. */
function commentersOf(forest: Forest): Map<string, { person: UserPerson; count: number }> {
  const found = new Map<string, { person: UserPerson; count: number }>();
  for (const node of forest.byId.values()) {
    if (!attributable(node.c)) continue;
    const author = node.c.author;
    const seen = found.get(author.id);
    if (seen !== undefined) seen.count += 1;
    else found.set(author.id, { person: author, count: 1 });
  }
  return found;
}

/** For `commented_on`: whether a commenter's name or slug holds every word of the query. */
function matchesQuery(person: UserPerson, query: string): boolean {
  const words = foldForMatch(query).split(" ").filter((w) => w !== "");
  const name = foldForMatch(person.name);
  const slug = foldForMatch(person.slug ?? "");
  return words.every((w) => name.includes(w)) || words.every((w) => slug.includes(w));
}

const karmaOf = (c: Cand): number => (c.shown.kind === "user" ? c.shown.doc.karma : 0);

/** The name-and-karma rule: the best user, or the header note that says why there is none. */
function userBest(kept: readonly Cand[], commentersFirst: boolean): { best?: Cand; note?: string } {
  if (commentersFirst) {
    const matched = kept.filter((c) => c.matched === true);
    if (matched.length > 1) return {};
    const m = matched[0];
    if (m !== undefined) return !m.exact && kept.some((c) => c !== m && c.exact) ? { note: EXACT_NOT_COMMENTER } : { best: m };
  }
  const exact = kept.filter((c) => c.exact);
  if (exact.length > 1) return { note: `${fmtInt(exact.length)} accounts have exactly this display name` };
  const e = exact[0];
  if (e === undefined || e.guessOnly) return {};   // a slug guess alone may be a namesake
  const others = kept.filter((c) => c !== e);
  if (karmaOf(e) >= 10 && others.every((c) => karmaOf(e) >= 10 * karmaOf(c))) return { best: e };
  // `OUTRANKED` whenever it is true; otherwise the half of the name-and-karma rule the account fails.
  if (others.some((c) => karmaOf(c) > karmaOf(e))) return { note: OUTRANKED };
  return { note: karmaOf(e) < 10 ? BELOW_TEN : NOT_TEN_TIMES };
}

function userOutcome(
  it: FindItem, hits: readonly string[], guesses: readonly { doc: RawUserCard; slug: string }[], docs: ReadonlyMap<string, RawUserCard>,
  forest: Forest | undefined, head: ItemHead, afOnly: boolean,
): Outcome {
  const q = normalized(it.query);
  const exactName = (u: RawUserCard): boolean => normalized(u.displayName) === q;
  // A commenter's card (and his karma for the tie-break) from any public card request 2 read: a search hit or a slug guess.
  const cards = new Map(docs);
  for (const { doc } of guesses) if (!cards.has(doc._id)) cards.set(doc._id, doc);
  const card = (id: string, person: UserPerson): Shown => {
    const doc = cards.get(id);
    return doc === undefined ? { kind: "person", person } : { kind: "user", doc };
  };
  const all = forest === undefined ? new Map<string, { person: UserPerson; count: number }>() : commentersOf(forest);
  const commenters = [...all.values()].filter(({ person }) => matchesQuery(person, it.query)).sort((a, b) =>
    b.count - a.count || (cards.get(b.person.id)?.karma ?? 0) - (cards.get(a.person.id)?.karma ?? 0) || (a.person.id < b.person.id ? -1 : 1));
  const cands: Cand[] = commenters.map(({ person, count }) => (
    { kind: "user", id: person.id, label: LABEL.commented(count), group: 0, shown: card(person.id, person), exact: normalized(person.name) === q, matched: true }));
  for (const id of hits) {
    const doc = docs.get(id);
    if (doc === undefined) continue;
    const exact = exactName(doc);
    // A hit who commented is a commenter, whatever the name: listed with the commenters, but found by search, not by name.
    const comments = all.get(id)?.count;
    const label = exact ? LABEL.exactName : forest === undefined ? LABEL.search
      : comments === undefined ? LABEL.notCommenter : `${LABEL.search}; ${LABEL.commented(comments)}`;
    const plain = !exact && comments === undefined && !guesses.some((g) => g.doc._id === id);
    cands.push({ kind: "user", id, label, group: comments === undefined ? 1 : 0, shown: { kind: "user", doc }, exact, ...(plain && { plain }) });
  }
  for (const { doc, slug } of guesses) {
    // The forum answers a slug with the account that has it now or had it earlier; one who commented is listed with the commenters.
    const found = doc.slug.toLowerCase() === slug ? LABEL.namesake : LABEL.oldSlug;
    const comments = all.get(doc._id)?.count;
    const label = comments === undefined ? found : `${found}; ${LABEL.commented(comments)}`;
    cands.push({ kind: "user", id: doc._id, label, group: comments === undefined ? 2 : 0, shown: { kind: "user", doc }, exact: exactName(doc), guessOnly: true });
  }
  const { kept, removed, unchecked: notChecked } = settled(cands, afOnly);
  // A matching commenter af_only left out unchecked may be an AF member, so no commenter left is known to be the only match.
  const unsure = afOnly && cands.some((c) => c.matched === true && c.shown.kind === "person");
  const { best, note } = unsure ? {} : userBest(kept, forest !== undefined);
  return { cands: kept, best, head: { ...head, notes: [...head.notes, ...(note === undefined ? [] : [note])] }, removed, unchecked: notChecked };
}

/** A tag item's slug lookups: the `tagBySlug` rows and the `TagPreview` answer. */
interface TagSlugAnswer { rows: readonly RawTagCard[]; preview: unknown }

function tagOutcome(
  it: FindItem, hits: Readonly<Record<Role, readonly string[]>>, long: string | undefined, slugAnswer: TagSlugAnswer | undefined,
  docs: ReadonlyMap<string, RawTagCard>,
): Outcome {
  const q = normalized(it.query);
  const slug = slugify(it.query);
  const raw = it.query.trim().toLowerCase();
  const top = hits.main.find((id) => docs.has(id));   // the wiki-only and long-form queries never push out every direct hit
  const entries: { doc: RawTagCard; group: number; label: string; plain?: boolean }[] = [];
  const bySlug = (doc: RawTagCard): void => void entries.push({ doc, group: 1, label: doc.slug === slug ? LABEL.slug : LABEL.oldSlug });
  for (const doc of slugAnswer?.rows ?? []) if (tagPublic(doc)) bySlug(doc);
  const preview = slugAnswer?.preview;
  if (isRecord(preview) && isRecord(preview.tag)) {
    const page = preview.tag as unknown as RawTagCard;
    if (preview.lens != null) {
      // A lens slug stands for its page, only while the lens and its page are public.
      if (mdocPublic(preview.lens as RawMdocRef) && tagPublic(page)) entries.push({ doc: page, group: 1, label: LABEL.lensSlug });
    } else if (tagPublic(page)) {
      bySlug(page);
    }
  }
  const fromHits = (ids: readonly string[], group: number, label: string, plain?: boolean): void => {
    for (const id of ids) {
      const doc = docs.get(id);
      if (doc !== undefined) entries.push({ doc, group, label, plain: plain === true && id !== top && !hits.wiki.includes(id) });
    }
  };
  if (long !== undefined) fromHits(hits.alias, 2, LABEL.alias(long));
  fromHits(hits.main, 3, LABEL.search, true);
  fromHits(hits.wiki, 3, LABEL.search);
  const cands = entries.map(({ doc, group, label, plain }): Cand => {
    const name = normalized(doc.name) === q;
    const exact = name || doc.slug === raw;
    return {
      kind: "tag", id: doc._id, label: exact ? (name ? LABEL.exactName : LABEL.slug) : label, group: exact ? 0 : group, shown: { kind: "tag", doc }, exact,
      ...(plain === true && !exact && { plain: true as const }),
    };
  });
  const { kept } = settled(cands, false);   // af_only does not apply to tag items
  return { cands: kept, best: onlyExact(kept), head: { notes: [] }, removed: 0, unchecked: 0 };
}

function sequenceOutcome(
  it: FindItem, hits: Readonly<Record<Role, readonly string[]>>, long: string | undefined, docs: ReadonlyMap<string, RawSeqCard>,
  listing: readonly RawCollection[], afOnly: boolean,
): Outcome {
  const q = normalized(it.query);
  const cands: Cand[] = [];
  const top = hits.main.find((id) => docs.has(id));   // the long-form query never pushes out every direct hit
  // A hit is judged against the query that found it: an alias hit against the long form.
  const fromHits = (ids: readonly string[], label: string, query: string, plain = false): void => {
    for (const id of ids) {
      const doc = docs.get(id);
      if (doc === undefined || anonymousOffTitle(doc, query)) continue;
      const exact = normalized(doc.title) === q;
      const reserve = exact || id === top || hits.alias.includes(id);
      cands.push({ kind: "sequence", id, label: exact ? LABEL.exactTitle : label, group: exact ? 0 : 1, shown: { kind: "sequence", doc }, exact, ...(plain && !reserve && { plain: true as const }) });
    }
  };
  fromHits(hits.main, LABEL.search, it.query, true);
  if (long !== undefined) fromHits(hits.alias, LABEL.alias(long), long);
  // Collections and books are not indexed; they match by normalized title (collections also by the alias table and by
  // their own slug: "codex" names The Codex as surely as "The Codex" does).
  const lower = it.query.trim().toLowerCase();
  for (const c of listing) {
    const slug = collectionSlugOf(c);
    const aliases: readonly string[] = (CONFIG.collectionAliases as Readonly<Record<string, readonly string[]>>)[slug] ?? [];
    if (normalized(c.title) === q || aliases.some((a) => normalized(a) === q) || slug === lower) {
      cands.push({ kind: "collection", id: c._id, label: LABEL.collection, group: 0, shown: { kind: "collection", doc: c }, exact: true });
    }
  }
  for (const c of listing) {
    const slug = collectionSlugOf(c);
    for (const book of c.books) {
      if (normalized(book.title) !== q) continue;
      cands.push({ kind: "book", id: book._id, label: LABEL.book(slug), group: 0, shown: { kind: "book", doc: book, slug }, exact: true });
    }
  }
  const { kept, removed, unchecked: notChecked } = settled(cands, afOnly);
  return { cands: kept, best: onlyExact(kept), head: { notes: [] }, removed, unchecked: notChecked };
}

/** A collection's slug from the hard-coded id table, so that a label never carries a forum string. */
function collectionSlugOf(c: RawCollection): string {
  return (Object.keys(CONFIG.collections) as CollectionSlug[]).find((slug) => CONFIG.collections[slug] === c._id) ?? oneLine(c.slug, NAME);
}

/** What an identifier item's resolution prints from: a card when the resolution read one, else its echo. */
function identifierShown(r: Resolved, listing: readonly RawCollection[]): { kind: CandKind; id: string; shown: Shown } {
  // A lens or summary echo names its page with its labels: for collisions (spec §4), as a full form printed outside a compact record.
  const page: Named[] = (r.kind === "lens" || r.kind === "summary") && r.pageId !== undefined ? [{ kind: "tag", id: r.pageId, name: oneLine(r.name, NAME) }] : [];
  const echo = (): Shown => ({ kind: "echo", text: [r.display, ...r.notes].join(SEP), named: page });
  switch (r.kind) {
    case "post": return { kind: "post", id: r.id, shown: { kind: "post", doc: r.doc as RawPostCard } };
    case "user": return { kind: "user", id: r.id, shown: { kind: "user", doc: r.doc as RawUserCard } };
    case "tag": return { kind: "tag", id: r.id, shown: { kind: "tag", doc: r.doc as RawTagCard } };
    case "lens":
    case "summary": return { kind: "tag", id: r.pageId ?? r.id, shown: echo() };
    case "sequence": return { kind: "sequence", id: r.id, shown: { kind: "sequence", doc: r.doc as RawSeqCard } };
    case "collection": {
      const doc = listing.find((c) => c._id === r.id);
      return { kind: "collection", id: r.id, shown: doc === undefined ? echo() : { kind: "collection", doc } };
    }
    case "comment": throw internalError("find", "an identifier item resolved to a comment");
  }
}

/**
 * An identifier item's single candidate is its best match; a failure is its only line, and the call goes on. `listingError`: the
 * collections listing failed, so a collection is the item's Partial line rather than its echo.
 */
function identifierOutcome(
  ref: ParsedRef, n: number, results: AliasResults, listing: readonly RawCollection[], afOnly: boolean, ctx: CallContext, svc: Services,
  listingError?: ToolError,
): Outcome {
  let r: Resolved;
  try {
    r = readResolution(ref, "query", `r${n}`, results, ctx, svc);
  } catch (e) {
    if (isToolError(e)) return { cands: [], head: { notes: [] }, removed: 0, unchecked: 0, failure: `not resolved: ${errorText(e)}`, failedAs: e.category };
    throw e;
  }
  if (r.kind === "collection" && listingError !== undefined) return unreadOutcome(listingError, undefined);
  const { kind, id, shown } = identifierShown(r, listing);
  const { kept, removed, unchecked: notChecked } = settled([{ kind, id, label: LABEL.identifier, group: 0, shown, exact: true }], afOnly);
  return { cands: kept, best: kept[0], head: { notes: [] }, removed, unchecked: notChecked };
}

// reading the answers

/** The documents of a `{ results }` alias of request 2. */
function listed<T>(results: AliasResults, alias: string, ctx: CallContext): T[] {
  const data = aliasData(results, alias, HYDRATE_TASK, ctx);
  return isRecord(data) && Array.isArray(data.results) ? (data.results.filter(isRecord) as T[]) : [];
}

/** The document of a `{ result }` alias (`single`) or of a root answered directly. */
function one<T>(results: AliasResults, alias: string, ctx: CallContext, single: boolean): T | undefined {
  const data = aliasData(results, alias, HYDRATE_TASK, ctx);
  const doc = single && isRecord(data) ? data.result : data;
  return isRecord(doc) ? (doc as T) : undefined;
}

/** The public posts of a post alias are confirmed public in this call; the listable ones are candidates. */
function listablePosts(results: AliasResults, alias: string, ctx: CallContext): RawPostCard[] {
  return listed<RawPostCard>(results, alias, ctx).filter((d) => {
    if (!postPublic(d)) return false;
    ctx.confirmPublic("post", d._id);
    return postListable(d);
  });
}

/**
 * The tag docs of the `t<k>` aliases that pass `keep` (placeholder pages kept). Page 1 reads search hits, so it keeps no admin-only
 * page (`tagSurfaced`); a continuation re-reads rows page 1 already accepted, some by slug or id, so it keeps them by `tagPublic`.
 */
function tagsById(
  results: AliasResults, ids: readonly string[], ctx: CallContext, keep: (doc: RawTagCard) => boolean = tagSurfaced, failed?: Map<string, ToolError>,
): Map<string, RawTagCard> {
  const docs = new Map<string, RawTagCard>();
  [...new Set(ids)].forEach((id, k) => {
    // `failed`, when given, gets the id of an alias the forum failed, so that only the items holding that hit fail.
    const read = attempt(() => one<RawTagCard>(results, findAlias.tagId(k), ctx, true), undefined);
    if (read.error !== undefined) {
      if (failed === undefined) throw read.error;
      failed.set(id, read.error);
    }
    const doc = read.value;
    if (doc !== undefined && keep(doc)) docs.set(doc._id, doc);
  });
  return docs;
}

/** The `commented_on` post read like a resolution: its document, or `undefined` when it is not publicly visible. */
function commentedOnPost(ref: ParsedRef, results: AliasResults, ctx: CallContext, svc: Services): RawPostCard | undefined {
  try {
    return readResolution(ref, "commented_on", COMMENTED_ON_PREFIX, results, ctx, svc).doc as RawPostCard;
  } catch (e) {
    if (isToolError(e) && HIDDEN_CATEGORIES.has(e.category)) return undefined;
    throw e;
  }
}

// the first page

async function firstPage(p: FindParams, ctx: CallContext, svc: Services): Promise<ToolOutput> {
  const items = p.items;
  if (items === undefined) throw internalError("find", "items missing without a cursor");
  const targets = checkItems(items, p.af_only);
  const refs = items.map(refOf);
  // A word-like item is searched as well as resolved, and falls back to the search when nothing has its id or slug.
  const searched = items.map((it, i) => refs[i] === undefined || isWordLikeId(it.query));
  const { planned, expansions } = searchPlan(items, p.limit, p.af_only);

  // Request 1: one search POST.
  const hits = items.map((): Record<Role, string[]> => ({ main: [], wiki: [], alias: [] }));
  const unread = new Set<number>();     // the items whose queries hold more hits than were read
  const pageable = new Set<number>();   // those whose main query does, and which a larger limit would page further
  const further = largerLimitReadsMore(items, p.limit, p.af_only);
  if (planned.length > 0) {
    const answers = await svc.search(buildSearch(planned.map((x) => x.spec)), ctx, SEARCH_TASK, "empty");
    planned.forEach((x, i) => {
      const into = hits[x.item - 1]![x.role];
      for (const hit of answers[i]?.hits ?? []) {
        const id = searchHitId(hit);
        if (id !== undefined && !into.includes(id)) into.push(id);
      }
    });
    // Hits as the forum sent them, repeats included, because that is what it counts. The wiki-only query reads a few of what the
    // main query counts, so it says nothing of its own.
    const reads = new Map<string, { item: number; read: number; total: number }>();
    planned.forEach((x, i) => {
      if (x.role === "wiki") return;
      const was = reads.get(`${x.item}:${x.role}`) ?? { item: x.item, read: 0, total: 0 };
      reads.set(`${x.item}:${x.role}`, { item: x.item, read: was.read + (answers[i]?.hits.length ?? 0), total: Math.max(was.total, answers[i]?.nbHits ?? 0) });
    });
    for (const [key, { item, read, total }] of reads) {
      if (total <= read) continue;
      unread.add(item);
      if (key.endsWith(":main") && further.has(item)) pageable.add(item);
    }
  }

  // Request 2: the hydrate, the slug lookups, the listing, the commented_on post and the identifiers.
  const postSlugs: string[] = [];
  const userSlugs: string[] = [];
  const tagSlugs: string[] = [];
  const at = (list: string[], s: string): number => {
    if (!list.includes(s)) list.push(s);
    return list.indexOf(s);
  };
  const slugOf = items.map((it, i) => {
    const s = searched[i] && (it.kind === "post" || it.kind === "tag") ? slugify(it.query) : "";
    return s === "" ? undefined : at(it.kind === "post" ? postSlugs : tagSlugs, s);
  });
  const guessesOf = items.map((it, i) => (searched[i] && it.kind === "user" ? userGuesses(it.query).map((g) => at(userSlugs, g)) : []));
  const explicit = targets.find((t): t is { ref: ParsedRef } => t !== undefined && "ref" in t)?.ref;
  const sameRef = (a: ParsedRef, b: ParsedRef): boolean => a.form === b.form && a.value === b.value;
  const ofKind = (kind: ItemKind, roles: readonly Role[]): string[] =>
    items.flatMap((it, i) => (it.kind === kind && searched[i] ? roles.flatMap((r) => hits[i]![r]) : []));
  const plan: FindHydratePlan = {
    postIds: ofKind("post", ["main"]), postSlugs,
    userIds: ofKind("user", ["main"]), userSlugs,
    tagIds: ofKind("tag", ["main", "wiki", "alias"]), tagSlugs,
    sequenceIds: ofKind("sequence", ["main", "alias"]),
    collections: items.some((it) => it.kind === "sequence") && !collectionsCached(svc),
  };
  const extra: GqlOp[] = explicit === undefined ? [] : resolutionOps(explicit, COMMENTED_ON_PREFIX, { post: "...POST_CARD" });
  refs.forEach((ref, i) => {
    if (ref !== undefined) extra.push(...resolutionOps(ref, `r${i + 1}`, IDENTIFIER_SELECT));
  });
  const ops = [...findHydrateOps(plan), ...extra];
  const results: AliasResults = ops.length > 0 ? await svc.gql(ops, ctx, HYDRATE_TASK) : new Map();

  // A part the forum failed (an alias error) fails only the items that read it: each such item gets a Partial line and the
  // others are listed. The shared parts are read once here and their error kept for the items that need them.
  const posts = attempt(() => new Map(listablePosts(results, "p", ctx).map((d) => [d._id, d])), new Map<string, RawPostCard>());
  const users = attempt(() => new Map(listed<RawUserCard>(results, "u", ctx).filter(userPublic).map((d) => [d._id, d])), new Map<string, RawUserCard>());
  const tagFailed = new Map<string, ToolError>();
  const tagDocs = tagsById(results, plan.tagIds, ctx, tagSurfaced, tagFailed);
  const seqs = attempt(() => new Map(listed<RawSeqCard>(results, "s", ctx).filter(sequenceListable).map((d) => [d._id, d])), new Map<string, RawSeqCard>());
  let listing: RawCollection[] = [];
  let listingError: ToolError | undefined;
  if (items.some((it) => it.kind === "sequence")) {
    try {
      listing = await loadCollectionsListing(ctx, svc, results);
    } catch (e) {
      if (!isForumFailure(e)) throw e;
      listingError = e;
    }
  }
  const must = (error: ToolError | undefined): void => {
    if (error !== undefined) throw error;
  };
  const longOf = (n: number): string | undefined => expansions.find((x) => x.item === n)?.long;

  // Every item but the people first: `item:N` names the best match of a post item. An identifier item that resolved, or whose
  // query cannot be a word, is done; a word-like one that nothing has as id or slug goes on to its kind's outcome under a note.
  const outcomes: Outcome[] = [];
  const idNotes: (string | undefined)[] = [];
  items.forEach((it, i) => {
    const ref = refs[i];
    const k = slugOf[i];
    if (ref !== undefined) {
      const o = identifierOutcome(ref, i + 1, results, listing, p.af_only, ctx, svc, listingError);
      if (!(o.failedAs === "not_found" && isWordLikeId(it.query))) {
        outcomes[i] = o;
        return;
      }
      idNotes[i] = notAnId(it);
    }
    try {
      if (it.kind === "post") {
        must(posts.error);
        outcomes[i] = postOutcome(it, hits[i]!.main, k === undefined ? [] : listablePosts(results, findAlias.postSlug(k), ctx), posts.value, p.af_only);
      } else if (it.kind === "tag") {
        must([...hits[i]!.main, ...hits[i]!.wiki, ...hits[i]!.alias].map((id) => tagFailed.get(id)).find((e) => e !== undefined));
        const answer = k === undefined ? undefined : {
          rows: listed<RawTagCard>(results, findAlias.tagSlug(k), ctx), preview: one(results, findAlias.tagPreview(k), ctx, false),
        };
        outcomes[i] = tagOutcome(it, hits[i]!, longOf(i + 1), answer, tagDocs);
      } else if (it.kind === "sequence") {
        must(seqs.error ?? listingError);
        outcomes[i] = sequenceOutcome(it, hits[i]!, longOf(i + 1), seqs.value, listing, p.af_only);
      }
    } catch (e) {
      if (!isForumFailure(e)) throw e;
      outcomes[i] = unreadOutcome(e, idNotes[i]);
      return;
    }
    const note = idNotes[i];
    if (note !== undefined && outcomes[i] !== undefined) outcomes[i]!.head.notes.unshift(note);
  });

  // The commented_on post, confirmed public, and its commenters (request 3; one discussion per call).
  const explicitRead = attempt(() => (explicit === undefined ? undefined : commentedOnPost(explicit, results, ctx, svc)), undefined);
  const explicitPost = explicitRead.value;
  const forests = new Map<string, Forest>();
  const forestFailed = new Map<string, ToolError>();   // a discussion the forum failed to read: request 3 is spent on it
  for (const [i, it] of items.entries()) {
    if (outcomes[i] !== undefined) continue;
    const target = targets[i];
    const note = idNotes[i];
    // The parts this item reads, before its discussion is loaded: a failed one is the item's Partial line.
    const read = attempt(() => {
      must(users.error);
      if (target !== undefined && "ref" in target && sameRef(target.ref, explicit!)) must(explicitRead.error);
      return guessesOf[i]!.flatMap((k) => {
        const doc = one<RawUserCard>(results, findAlias.userSlug(k), ctx, false);
        return doc !== undefined && userPublic(doc) ? [{ doc, slug: userSlugs[k]! }] : [];
      });
    }, []);
    if (read.error !== undefined) {
      outcomes[i] = unreadOutcome(read.error, note);
      continue;
    }
    const head: ItemHead = { notes: note === undefined ? [] : [note] };
    let post: RawPostCard | undefined;
    if (target !== undefined && "item" in target) {
      const best = outcomes[target.item - 1]?.best?.shown;
      if (best?.kind === "post") post = best.doc;
      else head.notes.push(ignoredNoBest(target.item));
    } else if (target !== undefined) {
      head.notes.push(...target.ref.notes);   // what `ids/parse` set aside (a commentId, stray punctuation) is said, not dropped
      if (!sameRef(target.ref, explicit!)) head.notes.push(IGNORED_ONE_FOREST);
      else if (explicitPost === undefined) head.notes.push(IGNORED_HIDDEN);
      else post = explicitPost;
    }
    let forest: Forest | undefined;
    if (post !== undefined) {
      forest = forests.get(post._id);
      // A discussion the forum failed to read (request 3), or that the 40 s mark stopped, fails the items that need it, like a
      // failed part of request 2: each gets the Partial line, with no candidate, and the other items are listed. A caller's
      // mistake or a bug is the call's error.
      const failed = forestFailed.get(post._id);
      if (failed !== undefined) {
        outcomes[i] = { ...unreadOutcome(failed, undefined), head };
        continue;
      }
      const first = forests.size === 0 && forestFailed.size === 0;
      if (forest === undefined && (first || svc.caches.get("forest", `post:${post._id}`) !== undefined)) {
        try {
          forest = await loadForest({
            kind: "post", id: ctx.confirmPublic("post", post._id), af: post.af,
            hideCommentKarma: (post as Partial<RawPostFull>).hideCommentKarma === true, debate: (post as Partial<RawPostFull>).debate === true,
          }, ctx, svc);
        } catch (e) {
          // Request 3 is optional: one that cannot start, or whose retry is refused, at the 40 s mark fails only these items too.
          const failure = e instanceof CallStopped && e.reason === "time limit" ? callTimeLimitError("find") : e;
          if (!isForumFailure(failure)) throw failure;
          forestFailed.set(post._id, failure);
          outcomes[i] = { ...unreadOutcome(failure, undefined), head };
          continue;
        }
        forests.set(post._id, forest);
      }
      if (forest === undefined) head.notes.push(IGNORED_ONE_FOREST);
      else head.post = post._id;
    }
    outcomes[i] = userOutcome(it, hits[i]!.main, read.value, users.value, forest, head, p.af_only);
  }

  remember(outcomes, svc);

  const rows: Row[] = [];
  const docs = new Map<string, Shown>();
  const failures = new Map<number, string>();
  const cut: number[] = [];
  const short: number[] = [];
  outcomes.forEach((o, i) => {
    const n = i + 1;
    const shown = withinLimit(o.cands, p.limit);
    // An identifier's answer has no search behind it, whatever the forum counted for the same word.
    const byIdentifier = refs[i] !== undefined && idNotes[i] === undefined;
    if (shown.length < o.cands.length) cut.push(n);
    else if (!byIdentifier && o.partial !== true && unread.has(n)) short.push(n);
    for (const c of o.cands) keepDoc(docs, `${c.kind}:${c.id}`, c.shown);
    if (shown.length === 0) {
      if (o.failure !== undefined) failures.set(n, o.failure);
      // An identifier that did not resolve is resolved again on a continuation; an item not read keeps its category.
      const retry = o.partial === true ? { partial: o.failedAs! } : o.failure !== undefined ? { again: true as const } : {};
      rows.push({ ...noneRow(n, o), ...retry });
    } else {
      if (o.removed > 0) o.head.notes.push(nonAf(o.removed));
      if (o.unchecked > 0) o.head.notes.push(unchecked(o.unchecked));
      const forms = formsOf(shown, o.best);
      shown.forEach((c, k) => {
        const again = c.label === LABEL.identifier && c.shown.kind === "echo";
        rows.push({
          item: n, kind: c.kind, id: c.id, label: c.label, best: c === o.best, form: forms[k]!, ...(again && { again: true as const }), ...(c.bySlug && { bySlug: true as const }),
        });
      });
    }
  });
  if (expansions.length > 0) rows.push({ item: 0, kind: "also", id: "", label: "", best: false });

  const args = givenArgs(p, ctx);
  const more = moreText(cut, short.filter((n) => pageable.has(n)), short.filter((n) => !pageable.has(n)), p.limit);
  return render({
    items, afOnly: p.af_only, limit: p.limit, echo: ctx, rows, heads: outcomes.map((o) => o.head), ...(more !== undefined && { more }), docs, failures, expansions,
    args, effective: findEffective(p),
  }, p.max_tokens, svc);
}

/**
 * How each listed candidate prints (spec §2): with a best match, the best match as its full record, the next `RUNNERS_UP` compact
 * and the rest minimal; without one, every candidate compact. Decided from the candidates already read, so `limit` still decides
 * only what is read and listed.
 */
function formsOf(shown: readonly Cand[], best: Cand | undefined): CandForm[] {
  if (best === undefined || !shown.includes(best)) return shown.map(() => "compact");
  let runners = 0;
  return shown.map((c) => (c === best ? "full" : runners++ < RUNNERS_UP ? "compact" : "minimal"));
}

/** The row of an item without candidates, with the counts af_only left out (numbers only, so it is safe in the cursor). */
function noneRow(item: number, o: Outcome): Row {
  return {
    item, kind: "none", id: "", label: "", best: false,
    ...(o.removed > 0 && { removed: o.removed }), ...(o.unchecked > 0 && { unchecked: o.unchecked }),
  };
}

/** Keeps `s` under `key` unless a card is there already: a stand-in (a commenter without a card, an echo) never replaces one. */
function keepDoc(docs: Map<string, Shown>, key: string, s: Shown): void {
  const standIn = (x: Shown): boolean => x.kind === "person" || x.kind === "echo";
  const had = docs.get(key);
  if (had === undefined || (standIn(had) && !standIn(s))) docs.set(key, s);
}

/**
 * Every kept post, person card, tag and sequence under its slug (or id) → its resolution (a commenter without a card, an echo,
 * a collection or a book is not cached); two posts sharing a slug only under their ids.
 */
function remember(outcomes: readonly Outcome[], svc: Services): void {
  const cands = outcomes.flatMap((o) => o.cands);
  const idsBySlug = new Map<string, Set<string>>();
  for (const c of cands) {
    if (c.shown.kind !== "post") continue;
    const ids = idsBySlug.get(c.shown.doc.slug) ?? new Set<string>();
    idsBySlug.set(c.shown.doc.slug, ids.add(c.id));
  }
  for (const { shown: s } of cands) {
    switch (s.kind) {
      case "post": {
        const shared = (idsBySlug.get(s.doc.slug)?.size ?? 0) > 1;
        rememberResolution("post", shared ? s.doc._id : s.doc.slug, resolvedFrom("post", s.doc), svc);
        break;
      }
      case "user":
        rememberResolution("user", s.doc.slug, resolvedFrom("user", s.doc), svc);
        break;
      case "person":
        // A commenter shown without a public card was named from a comment's join (its account status checked there), but no
        // USER_CARD was read for them: it is not cached, so a later tool given this person resolves and checks them afresh.
        break;
      case "tag":
        rememberResolution("tag", s.doc.slug, resolvedFrom("tag", s.doc), svc);
        break;
      case "sequence":
        rememberResolution("sequence", s.doc._id, resolvedFrom("sequence", s.doc), svc);
        break;
    }
  }
}

function findEffective(p: FindParams): Record<string, unknown> {
  return { items: p.items, af_only: p.af_only, limit: p.limit };
}

// a continuation

/** The rows still to show and what they print from, read again in one request. */
interface Reread { rows: Row[]; docs: Map<string, Shown>; failures: Map<number, string> }

/**
 * The visibility check again on the rows still to show: candidates are re-read by id and dropped when their document is gone or
 * no longer passes; an identifier item that did not resolve is resolved again (its line, or now its candidate).
 */
async function reread(rest: readonly Row[], items: readonly FindItem[], afOnly: boolean, ctx: CallContext, svc: Services): Promise<Reread> {
  const ids = (kind: CandKind): string[] => [...new Set(rest.filter((r) => r.kind === kind && r.again !== true).map((r) => r.id))];
  const needsListing = rest.some((r) => r.kind === "collection" || r.kind === "book");
  const retried = new Map(rest.flatMap((r) => {
    const it = items[r.item - 1];
    const ref = r.again && it !== undefined ? refOf(it) : undefined;
    return ref === undefined ? [] : [[r, ref] as const];
  }));
  const plan: FindHydratePlan = {
    postIds: ids("post"), postSlugs: [], userIds: ids("user"), userSlugs: [], tagIds: ids("tag"), tagSlugs: [],
    sequenceIds: ids("sequence"), collections: needsListing && !collectionsCached(svc),
  };
  const ops = [...findHydrateOps(plan), ...[...retried].flatMap(([r, ref]) => resolutionOps(ref, `r${r.item}`, IDENTIFIER_SELECT))];
  const results: AliasResults = ops.length > 0 ? await svc.gql(ops, ctx, HYDRATE_TASK) : new Map();
  const docs = new Map<string, Shown>();
  for (const doc of listed<RawPostCard>(results, "p", ctx)) if (postPublic(doc)) docs.set(`post:${doc._id}`, { kind: "post", doc });
  for (const doc of listed<RawUserCard>(results, "u", ctx)) if (userPublic(doc)) docs.set(`user:${doc._id}`, { kind: "user", doc });
  for (const doc of tagsById(results, plan.tagIds, ctx, tagPublic).values()) docs.set(`tag:${doc._id}`, { kind: "tag", doc });
  for (const doc of listed<RawSeqCard>(results, "s", ctx)) if (sequencePublic(doc)) docs.set(`sequence:${doc._id}`, { kind: "sequence", doc });
  const listing = needsListing ? await loadCollectionsListing(ctx, svc, results) : [];
  for (const c of listing) {
    docs.set(`collection:${c._id}`, { kind: "collection", doc: c });
    for (const doc of c.books) docs.set(`book:${doc._id}`, { kind: "book", doc, slug: collectionSlugOf(c) });
  }
  const rows: Row[] = [];
  const failures = new Map<number, string>();
  for (const row of rest) {
    const ref = retried.get(row);
    if (ref === undefined) {
      const s = docs.get(`${row.kind}:${row.id}`);
      if (row.kind === "none" || row.kind === "also" || (s !== undefined && stillShown(row, s, items[row.item - 1]?.query, afOnly))) rows.push(row);
      continue;
    }
    const o = identifierOutcome(ref, row.item, results, listing, afOnly, ctx, svc);
    const c = o.cands[0];
    if (c !== undefined) {
      keepDoc(docs, `${c.kind}:${c.id}`, c.shown);
      rows.push({ item: row.item, kind: c.kind, id: c.id, label: c.label, best: true, form: "full", ...(c.shown.kind === "echo" && { again: true as const }) });
      continue;
    }
    if (o.failure !== undefined) failures.set(row.item, o.failure);
    rows.push({ ...noneRow(row.item, o), again: true });
  }
  return { rows, docs, failures };
}

/**
 * The visibility check again on a re-read document: identifiers need only be public; everything else listable; af_only and an
 * anonymous search hit's title (`anonymousOffTitle`) as on page 1.
 */
function stillShown(row: Row, s: Shown, query: string | undefined, afOnly: boolean): boolean {
  const identifier = row.label === LABEL.identifier;
  if (s.kind === "post" && !identifier && !postListable(s.doc)) return false;
  if (s.kind === "post" && !identifier && !row.label.includes(LABEL.foundBySlug) && row.bySlug !== true && anonymousOffTitle(s.doc, query)) return false;
  const aliasOf = LABEL.alias("");
  const found = row.label.startsWith(aliasOf) ? row.label.slice(aliasOf.length) : query;   // an alias hit: the long form found it
  if (s.kind === "sequence" && !identifier && (!sequenceListable(s.doc) || anonymousOffTitle(s.doc, found))) return false;
  return !afOnly || s.kind === "tag" || keptByAf(s);
}

async function continuation(entry: CursorEntry, p: FindParams, ctx: CallContext, svc: Services): Promise<ToolOutput> {
  checkContinuation(entry, findEffective(p), ctx);
  const effective = entry.effective as { items: FindItem[]; af_only: boolean; limit: number };
  const state = entry.state.streams[entry.state.current] as ListState;
  const data = entry.state.data as unknown as FindData;
  const rest = listPage(data.cands, state, data.cands.length, rowKey).items;
  const start = data.cands.length - rest.length;
  const { rows, docs, failures } = await reread(rest, effective.items, effective.af_only, ctx, svc);
  const visible = [...data.cands.slice(0, start), ...rows];
  const first = rest[0];
  const from = first !== undefined && visible[start] === first ? data.from : undefined;
  return render({
    // The echo marks `(default)` only what neither the first call nor this one gave.
    items: effective.items, afOnly: effective.af_only, limit: effective.limit, ...resumedFrom(entry, ctx),
    rows: visible, heads: data.heads, ...(data.more !== undefined && { more: data.more }), docs, failures, expansions: findSearchSpecs(effective.items, effective.limit, effective.af_only).expansions,
    state, from,
  }, p.max_tokens, svc);
}

// the reply

interface PageInput {
  items: readonly FindItem[];
  afOnly: boolean;
  limit: number;
  echo: CallContext;                        // its `given` decides the request echo's `(default)` marks
  rows: Row[];
  heads: readonly ItemHead[];
  more?: string;                            // why this is not the end of what the forum holds (server words only: it lives in the cursor)
  docs: ReadonlyMap<string, Shown>;
  failures: ReadonlyMap<number, string>;    // an unresolved identifier item's line, written for this page
  expansions: readonly Expansion[];
  args: Record<string, unknown>;
  effective: Record<string, unknown>;
  state?: ListState;
  from?: number;
}

const rowKey = (r: Row): string => `${r.item}:${r.kind}:${r.id}`;
/** A candidate row's form (`none` and `also` rows have none). */
const formOf = (r: Row): CandForm => r.form ?? "compact";

/**
 * Why the reply is not the end of what the forum holds: items with candidates past `limit`, and items whose search has hits left
 * unread (`short`: its main query, which a larger limit pages further; `aliasOnly`: only an abbreviation's long form, read once, or a main query that a larger limit would not read further).
 */
function moreText(cut: readonly number[], short: readonly number[], aliasOnly: readonly number[], limit: number): string | undefined {
  const named = (items: readonly number[], one: string, many: string): string[] =>
    items.length === 0 ? [] : [items.length === 1 ? `item ${items[0]} ${one}` : `items ${items.join(", ")} ${many}`];
  // A larger limit shows the candidates past this one and reads more of a main query's hits, so those parts say so rather than
  // reading as a hard end.
  const raise = limit < LIMIT_MAX ? ` (raise limit, up to ${LIMIT_MAX}, to see more)` : "";
  const readMore = limit < LIMIT_MAX ? ` (raise limit, up to ${LIMIT_MAX}, to read more)` : "";
  const parts = [
    ...named(cut, `has more candidates than limit ${limit}${raise}`, `have more candidates than limit ${limit}${raise}`),
    ...named(short, `has more hits than were read${readMore}`, `have more hits than were read${readMore}`),
    ...named(aliasOnly, "has more hits than were read", "have more hits than were read"),
  ];
  return parts.length === 0 ? undefined : parts.join("; ");
}

/**
 * The filtered-list template with the item kind's hint, and what af_only left out when it left out some: the
 * non-AF candidates and the unchecked commenters as one suggestion, since the template keeps only two.
 */
function emptyLine(it: FindItem, row: Row): string {
  const { removed = 0, unchecked: notChecked = 0 } = row;
  const left = [...(removed > 0 ? [nonAf(removed)] : []), ...(notChecked > 0 ? [unchecked(notChecked)] : [])];
  return emptyText({
    kind: "filtered", items: "candidates", filters: `${it.kind} ${queryText(it.query)}`,
    suggestions: [HINT[it.kind], ...(left.length > 0 ? [left.join(", and ")] : [])],
  });
}

/** A record's lines without the bullet of a list record. */
const unbullet = (text: string): string[] => text.replace(/^• /u, "").split("\n");

/** A person printed with labels in a card or minimal line (people are never shortened): it counts for collisions only (spec §4, `seen`). */
const userNamed = (u: { id: string; name: string }): Named => ({ kind: "user", id: u.id, name: oneLine(u.name, NAME) });

/** A commenter whose card was not read: `"<Name>" · user_slug … · user_id …`. */
function personLine(person: UserPerson): string {
  const { id, slug, name } = person;
  return [inQuotes(oneLine(name, NAME)), ...(slug ? [`user_slug ${slug}`] : []), `user_id ${id}`].join(SEP);
}

/** A collection, a book, or an echo: one line in every form. */
function oneLineOf(s: Extract<Shown, { kind: "echo" | "collection" | "book" }>): string {
  switch (s.kind) {
    case "echo": return s.text;
    case "collection": return `${inQuotes(oneLine(s.doc.title, NAME))}${SEP}collection_slug ${collectionSlugOf(s.doc)}`;
    case "book": {
      // Only the book's listable sequences, by reference (the listing keeps hidden ones for the neighbours). As on
      // get_sequence's collection page, the ones hidden from the site's lists are counted, each once; a deleted or draft
      // sequence arrives null and is neither listed nor counted.
      const sequences = s.doc.sequences.filter(sequenceListable).map((q) => seqRefText(maskSeqRef(q)));
      const unlisted = new Set(s.doc.sequences.filter((q) => sequencePublic(q) && !sequenceListable(q)).map((q) => q._id)).size;
      const head = `book ${inQuotes(oneLine(s.doc.title, NAME))} in collection_slug ${s.slug}`;
      const note = unlisted === 0 ? ""
        : `; not listed: ${counted(unlisted, "sequence")} hidden from the site's sequence lists but opening by id`;
      return `${sequences.length > 0 ? `${head}: ${sequences.join(", ")}` : head}${note}`;
    }
  }
}

/**
 * A candidate as one minimal line (spec §2): `"<title>" · post_id … · <first author> [+N] · <date> · AF|LW only` for a post (`+N` the other authors), `"<name>" · user_slug … ·
 * karma N` for a person, `"<name>" · tag_slug …` for a tag or wiki page, `"<title>" · sequence_id … · AF|LW only` for a sequence; a collection,
 * book or echo prints its one line. The first author always prints in full (spec §4), registered in `names` for collisions.
 */
export function minimalCandLine(s: Shown, names: NameRegistry): Printed {
  switch (s.kind) {
    case "post": {
      const r = toPostRecord(s.doc);
      const author = r.authors[0] === undefined ? undefined : personShown(r.authors[0], names);
      const others = r.authors.length - 1;
      const byline = author === undefined ? [] : [`${author.text}${others > 0 ? ` +${fmtInt(others)}` : ""}`];
      const fields = [inQuotes(oneLine(r.title, CONFIG.render.caps.title)), `post_id ${r.id}`, ...byline, day(r.postedAt), afWord(r.af)];
      return { text: fields.join(SEP), names: author?.names ?? names };
    }
    case "user": {
      const u = toUserRecord(s.doc);
      return { text: [inQuotes(oneLine(u.name, NAME)), `user_slug ${u.slug}`, `karma ${fmtInt(u.karma)}`].join(SEP), names: names.seen(userNamed(u)) };
    }
    case "person": return { text: personLine(s.person), names: names.seen(userNamed(s.person)) };
    case "tag": {
      const t = toTagRecord(s.doc);
      const fields = [inQuotes(oneLine(t.name, NAME)), `tag_slug ${t.slug}`, ...(t.adminOnly ? [FLAG.ADMIN_ONLY_PAGE] : [])];
      return { text: fields.join(SEP), names: names.seen({ kind: "tag", id: t.id, name: oneLine(t.name, NAME) }) };
    }
    case "sequence": {
      const q = toSequenceRecord(s.doc);
      return { text: [inQuotes(oneLine(q.title, CONFIG.render.caps.title)), `sequence_id ${q.id}`, afWord(q.af)].join(SEP), names };
    }
    case "echo": return { text: s.text, names: seenAll(names, s.named) };
    case "collection":
    case "book": return { text: oneLineOf(s), names };
  }
}

/**
 * The record lines of one candidate in its form, tag names once per page (`names`; people and titles always in full): a post
 * as its full record (no excerpt; its people, title and tags then introduced) or compact record; a person, tag (excerpt at
 * 100 characters) or sequence as its card in either form; any of them as one minimal line.
 */
function candLines(s: Shown, form: CandForm, names: NameRegistry): { lines: string[]; names: NameRegistry } {
  if (form === "minimal") {
    const m = minimalCandLine(s, names);
    return { lines: [m.text], names: m.names };
  }
  switch (s.kind) {
    case "post": {
      const r = toPostRecord(s.doc);
      if (form === "full") return { lines: postLine(r, { prefix: "" }).split("\n"), names: introduceAll(names, postLineNames(r)) };
      const c = compactPostLine(r, names, { prefix: "" });
      return { lines: c.text.split("\n"), names: c.names };
    }
    case "user": {
      const u = toUserRecord(s.doc);
      return { lines: unbullet(userCard(u)), names: names.seen(userNamed(u)) };
    }
    case "person": return { lines: [personLine(s.person)], names: names.seen(userNamed(s.person)) };
    case "tag": {
      const t = tagCardShown(toTagRecord(s.doc), names, { excerpt: true, excerptChars: TAG_EXCERPT_CHARS });
      return { lines: unbullet(t.text), names: t.names };
    }
    case "sequence": {
      const q = sequenceLineShown(toSequenceRecord(s.doc), names);
      return { lines: unbullet(q.text), names: q.names };
    }
    case "echo": return { lines: [s.text], names: seenAll(names, s.named) };
    case "collection":
    case "book": return { lines: [oneLineOf(s)], names };
  }
}

/** A reason this many runners-up of one item share is stated once, on the item's header, and not on their rows. */
const SHARED_MIN = 3;

/**
 * Each item's shared reason: the label that at least `SHARED_MIN` of its runners-up (candidates other than the best match)
 * carry, the commonest; between equally common ones, the one listed first. Per item: no item takes another's.
 */
function sharedReasons(rows: readonly Row[]): Map<number, string> {
  const counts = new Map<number, Map<string, number>>();
  for (const r of rows) {
    if (r.kind === "none" || r.kind === "also" || r.best) continue;
    const item = counts.get(r.item) ?? new Map<string, number>();
    item.set(r.label, (item.get(r.label) ?? 0) + 1);
    counts.set(r.item, item);
  }
  const shared = new Map<number, string>();
  for (const [item, labels] of counts) {
    let top: [string, number] | undefined;
    // A Map iterates in insertion order, so the first label listed wins a tie.
    for (const [label, n] of labels) if (n >= SHARED_MIN && (top === undefined || n > top[1])) top = [label, n];
    if (top !== undefined) shared.set(item, top[0]);
  }
  return shared;
}

function render(input: PageInput, maxTokens: number, svc: Services): ToolOutput {
  const { items, rows, heads, docs } = input;
  const page = listPage(rows, input.state, rows.length, rowKey, () => 0);
  const start = rows.length - page.items.length;
  const startState: ListState = input.state ?? { kind: "list", shown: 0, index: 0, fingerprint: fingerprint(rows, () => 0) };

  // Candidate numbers within each item, and each item's last number.
  const numbers: number[] = [];
  const last = new Map<number, number>();
  rows.forEach((r, i) => {
    if (r.kind === "none" || r.kind === "also") return;
    numbers[i] = (last.get(r.item) ?? 0) + 1;
    last.set(r.item, numbers[i]!);
  });

  // Each item's shared reason (`sharedReasons`), over all its candidates, so that every page of the item states the same one.
  const shared = sharedReasons(rows);
  // The reason is quoted: a label can hold its own `;` (`search; title contains the query`), which unquoted reads as two facts.
  const unmarked = (n: number): string => (shared.has(n) ? `${SEP}unmarked rows: ${inQuotes(shared.get(n)!)}` : "");
  const header = (n: number): string => {
    const it = items[n - 1]!;
    const post = heads[n - 1]?.post;
    return `Item ${n} · ${it.kind} ${queryText(it.query)}${post === undefined ? "" : ` (commenters of post_id ${post} first)`}${unmarked(n)}`;
  };
  const continued = (n: number): string => `Item ${n} · ${items[n - 1]!.kind} ${queryText(items[n - 1]!.query)} (continued)${unmarked(n)}`;
  const body = (r: Row, i: number, names: NameRegistry): Printed => {
    if (r.kind === "none") return { text: `  ${input.failures.get(r.item) ?? (r.partial === undefined ? emptyLine(items[r.item - 1]!, r) : unreadLine(r.partial))}`, names };
    if (r.kind === "also") return { text: input.expansions.map((x) => `Also searched: ${inQuotes(x.long)} for ${queryText(x.short)} (item ${x.item})`).join("\n"), names };
    const shown = candLines(docs.get(`${r.kind}:${r.id}`)!, formOf(r), names);
    const [first = "", ...more] = shown.lines;
    // Every form says how the candidate matched: that is how a model chooses among them. A reason the item's header states (`unmarked`) is not repeated.
    const lead = `  ${numbers[i]}. ${r.best ? `★ best match (${r.label}) — ` : ""}`;
    const tail = r.best || shared.get(r.item) === r.label ? "" : ` (${r.label})`;
    return { text: [`${lead}${first}${tail}`, ...more.map((line) => RECORD_INDENT + line.trimStart())].join("\n"), names: shown.names };
  };
  // Tag names once per page, people always in full (spec §4): the page's first row prints full forms throughout, so its text is the same on every page; a
  // resumed first row introduces nothing. The Request line names no one.
  const rendered = namedItems(page.items.map((r, j) => ({ r, i: start + j })), ({ r, i }, names): Printed => {
    const lines: string[] = [];
    if (r.kind !== "also") {
      const firstOfItem = !rows.slice(0, i).some((o) => o.item === r.item);
      if (i === start && start > 0 && !firstOfItem) lines.push(continued(r.item));
      if (firstOfItem) lines.push(header(r.item), ...(heads[r.item - 1]?.notes ?? []).map((note) => `  ${note}`));
    }
    const b = body(r, i, names);
    lines.push(b.text);
    return { text: lines.join("\n"), names: b.names };
  }, { firstFull: true, resumed: (input.from ?? 0) > 0, seed: NameRegistry.empty() });
  const pageItems = rendered.map((item, j): PageItem => {
    const r = page.items[j]!;
    return { ...item, ...(r.kind !== "also" && { header: continued(r.item) }), ...(j === 0 && input.from !== undefined && { from: input.from }) };
  });
  // One links line for the post candidates that print no URL (compact and minimal).
  const head = page.items.some((r) => r.kind === "post" && formOf(r) !== "full") ? [postLinksLine()] : [];

  const k = items.length;
  const request = [`items 1–${k}`, setting(input.echo, "limit", input.limit)];
  if (input.afOnly) {
    request.push(setting(input.echo, "af_only", true));
    if (items.some((it) => it.kind === "tag")) request.push("af_only does not apply to tag items");
    // Collections and books have no AF status and are never removed.
    if (items.some((it) => it.kind === "sequence")) request.push("af_only does not apply to collections and books");
  }
  const notes = [...(page.driftNote === undefined ? [] : [page.driftNote])];

  const nextFor = (j: number): string => {
    const r = page.items[j]!;
    const i = start + j;
    if (r.kind === "also") return `the "Also searched" lines`;
    if (r.kind === "none") return `item ${r.item}`;
    return `item ${r.item}, ${nextText("candidates", numbers[i]!, last.get(r.item)!)}`;
  };
  const footerFor = (c: Consumed): Footer => {
    if (c.sliceTo === undefined && c.items >= page.items.length) return input.more === undefined ? { kind: "end" } : { kind: "reachable", reason: input.more };
    const state = c.items > 0 ? (page.after[c.items - 1] as ListState) : startState;
    const data: FindData = { cands: rows, heads: [...heads], ...(input.more !== undefined && { more: input.more }), ...(c.sliceTo !== undefined && { from: c.sliceTo }) };
    const cursor = mint(svc, "find", input.args, input.effective, { streams: [state], current: 0, data: data as unknown as Record<string, unknown> });
    return { kind: "more", tool: "find", cursor, next: nextFor(c.items) };
  };
  return reply(
    { tool: "find", subject: `${k} item${k === 1 ? "" : "s"}`, request, notes, head, items: pageItems },
    maxTokens, svc, footerFor,
  );
}

// the tool

const schema = z.strictObject({
  items: P.items().optional(),
  af_only: P.flag("af_only"),
  limit: P.limit(),
  cursor: P.cursor().optional(),
  max_tokens: P.maxTokens(),
});

export const tool: ToolDef<FindParams> = {
  name: "find",
  title: TITLE,
  description: `${DESCRIPTION_QUOTE}\n\n${FORUM_TEXT}`,
  schema,
  required: ["items"],
  run(p, ctx, svc) {
    const entry = openContinuation("find", p.cursor, svc);
    return entry === undefined ? firstPage(p, ctx, svc) : continuation(entry, p, ctx, svc);
  },
};

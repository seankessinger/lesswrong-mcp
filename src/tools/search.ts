// Layer 2. The `search` tool: full-text search of one index, with structured filters instead of query syntax and every
// hit re-read live. Before any request the call is checked in a fixed order (a query with nothing left to search, the sort per
// kind, the facet table, the query-or-filter rule, the phrase rules, dates). Then `user`, `tag` and `post` are resolved
// in at most one request (a hidden post fails here, so no hit on it is ever shown). A round is then one search POST of
// consecutive pages at the index's page size (within the 4 MB estimate and the 10,000-result depth) and one hydrate: every hit
// is checked here against every phrase on its own text (the local phrase check; people after the hydrate, on the fields their
// record carries), its forum fields are reduced to a snippet at once, and the hydrated record decides what is shown (the
// privacy checks: the rules on anonymous authors, person fields, search fields and hidden karma, and the visibility rules).
// A second round runs only while hits are missing, more exist and a request may start. Paging is a `search` stream: the page
// number and the index inside it; a continuation runs again from there, its raw search answers usually cached.
import { z } from "zod";
import { CONFIG } from "../config";
import { toCommentRecord } from "../domain/comments";
import { toPostRecord } from "../domain/posts";
import { toSequenceRecord } from "../domain/sequences";
import { toTagRecord } from "../domain/tags";
import { toUserRecord } from "../domain/users";
import { commentPublic, isPlaceholder, postPublic, sequenceListable, tagSurfaced, userPublic } from "../domain/visibility";
import { badInput, CallStopped, internalError, isForumFailure, type ToolError } from "../errors";
import { buildSearch, buildText, estimateBytes } from "../forum/search";
import { searchAlias, searchHydrateOps } from "../forum/templates/search";
import { echoOf } from "../ids/resolve";
import { searchPageAllowed } from "../paging/pager";
import { renderPage } from "../render/layout";
import { FORUM_TEXT, P, searchSorts } from "../params/vocabulary";
import { CAVEAT, emptyText, END_SEARCH_DEPTH, FLAG, fmtInt, partialLine, postLinksLine, SHORT_PAGE_NOTE } from "../render/messages";
import { NameRegistry, namedItems } from "../render/names";
import { afWord, commentBlock, compactPostLine, personText, sequenceLine, snippetText, tagCard, userCard, type CommentOpts } from "../render/records";
import { effectiveDate, parseRange } from "../text/dates";
import { classify, contains, normalizeText, onlyStopWords, plainForm, queryTermsIn, queryWordsInHandle, sanitizeQuery, stopWordsRefusal } from "../text/phrases";
import { oneLine } from "../text/sanitize";
import type {
  AliasResults, CallContext, ClassifiedPhrase, Consumed, PageSpec, CursorEntry, DateRange, Facet, Footer, KindValue, PageItem, RawCommentList,
  RawPostCard, RawSeqCard, RawTagCard, RawUserCard, SearchHit, SearchIndex, SearchResult, SearchSort, SearchSpec, Services,
  SortValue, StreamState, ToolDef, ToolOutput,
} from "../types";
import {
  checkContinuation, dateEchoes, FILTER_PARAMS, givenArgs, isRecord, mint, nextText, openContinuation, periodText, positionText,
  reply, requestNames, resolveFilters, resumedFrom, searchHitId, setting, tagFilterText, tagIdOf, type FilterParam, type Filters,
} from "./common";
import { aliasData } from "./loaders";
import { inQuotes, SEP } from "../text/format";

type SearchParams = {
  kind: KindValue; query?: string; phrases?: string[]; exclude?: string[]; user?: string; tag?: string; post?: string; af_only: boolean;
  date_from?: string; date_to?: string; sort: SortValue; limit: number; cursor?: string; max_tokens: number;
};

type SearchState = Extract<StreamState, { kind: "search" }>;
/** A hit's place in the result: its 0-based page and its index inside that page. */
interface Pos { page: number; index: number }

const TITLE = "Where is X discussed?";
/** The tool description, verbatim. */
const DESCRIPTION_QUOTE =
  "Full-text search of LessWrong and the Alignment Forum (one index for both; AF items are flagged). kind: post (default; titles and text), comment, user (display name, bio, job, organization, the \"how I can help\" texts), tag (wiki pages: name and text, including extra tabs) or sequence. limit counts hits. query words match loosely: with several words most but not all must match (two need only one), word endings match, typos barely, OR and AND are ignored. Kind user: the forum matches parts of names, so without phrases a person is kept if a listed field holds a query word whole or name or handle holds them all. Posts and comments rank by relevance weighted by karma, not by recency; other kinds by the forum's own mix. A person's name in query also matches what they wrote; use user to filter by author. For exact wording use phrases: every phrase must occur in the same item, as exact words with no word endings, a possessive among them; for several forms (\"mesa optimizer\", \"mesa optimizers\"), search each separately or use query. Hyphens count as spaces; a phrase reads across commas, not sentence or paragraph ends. Kind sequence searches phrases as plain words, checked here. Every hit is checked here for the phrases in its own text (a post's title and text); hits that matched only elsewhere (an author name, formatting, other punctuation) are dropped. The forum's exact matching can't reach a word it keeps whole with punctuation inside (\"Goodhart's\", \"Node.js\", \"GPT-4.5\", \"1,000\", \"cousin_it\") or a word with accented letters (\"Gödel\"), so a phrase holding one is searched loosely and then checked here exactly (hits with only the other apostrophe form are labelled). Not every hit of such a search contains the phrase, so read on with the cursor; it may miss some uses. Other punctuation inside a word (\"R&D\", \"and/or\", \"P(doom)\") splits it, and the parts are matched exactly. With exclude and no phrases, any one of the query words is enough; with phrases, query words only affect ranking, unless every phrase is searched loosely, when they count as words to match; beside a quoted phrase, or exclude and no phrases, query words lose punctuation and accented letters. exclude: single words to leave out (the forum can't exclude a phrase; kind user applies it here, as if none was sent). Filters: user (the primary author only, so coauthored posts are missed; kinds post and comment; for sequences by a person use list_sequences), tag (kind post: tagged posts; kind comment: comments whose post had that tag when the comment was indexed; retagging a post doesn't update them), post (kind comment: comments on one post), af_only (posts, comments and sequences on AF; for kind user, AF members; not for kind tag), date_from/date_to (kinds post and comment; UTC; date_to includes the whole day, month or year it names). sort: relevance (default); for post and comment also new, old and top (karma as of the search index's last update); for user new and old (account creation) and top (karma); for sequence new and old; tag hits by relevance only. Abbreviations and synonyms are not expanded: search \"LLM\" and \"language model\" separately. Search matches each item's current text only, dated by its original posting date, and leaves out posts with negative karma, unlisted posts, retracted comments and comments by authors the site never approved. first_use checks edit history. Comment results can include the turns of old-style debates, flagged \"debate turn\"; post results include event posts, flagged. Each hit shows its ids, context, author, date, live karma, AF status and snippet; the match count is the forum's loose count, not how many items discuss the topic. Results stop 10,000 deep. query or phrases is required, except that a filter (user, tag, post) with sort new, old or top lists everything matching the filters.";

const SEARCH_TASK = "searching the forum";
const HYDRATE_TASK = "reading the search hits";

/** The request rounds of one call: after 0–1 resolve, at most two rounds of one search and one hydrate. */
const MAX_ROUNDS = 2;
/** Under `top` the index's snapshot karma orders the hits, while the karma shown is re-read live. */
const TOP_NOTE = "sort top ranks by karma as of the search index's last update; the karma shown is live, so the order can look slightly off.";
/** The hints of the empty-result template, in this order. */
const HINT = {
  phrases: "phrase searches are exact (no word endings; try other forms or query)",
  narrow: "af_only and date filters narrow a lot",
  user: "the user filter misses coauthored posts",
} as const;

const INDEX: Readonly<Record<KindValue, SearchIndex>> = { post: "posts", comment: "comments", user: "users", tag: "tags", sequence: "sequences" };
/** The kinds whose index has an author facet and a tag facet (`search` facet table), and the kinds with a posting date. */
const AUTHORED: ReadonlySet<KindValue> = new Set(["post", "comment"]);
const DATED: ReadonlySet<KindValue> = new Set(["post", "comment"]);
/** A filter (`user`, `tag`, `post`) with one of these sorts lists everything matching it, with no query. */
const LISTING_SORTS: ReadonlySet<SortValue> = new Set(["new", "old", "top"]);

/**
 * The hit fields a forum snippet may come from, first match first: the item's own text fields only. People never
 * get a forum snippet: theirs is built from the fields their record carries.
 */
const SNIPPET_FIELDS: Readonly<Record<KindValue, readonly string[]>> = {
  post: ["body", "title"], comment: ["body"], user: [], tag: ["description", "name"], sequence: ["plaintextDescription", "title"],
};
/** A local snippet starts this many characters before the first query word or phrase in the text. */
const SNIPPET_LEAD = 40;
const SNIPPET_CAP = CONFIG.render.caps.snippet;
/** How much of a caller's text an error quotes. */
const QUOTED_CAP = 60;
/** A phrase is at most 100 characters; the possessive label quotes the form without the possessive, on one line (the caller's words). */
const PHRASE_CAP = 100;
const ECHO_CAP = 1000;
const WORD_CHAR = /[\p{L}\p{N}]/u;
const LOW_SURROGATE = /[\u{DC00}-\u{DFFF}]/u;

// the checks before any request

/** What one search asks for: the call's parameters on a first page, the cursor's on a continuation. */
interface Ask {
  kind: KindValue; query?: string; phrases?: string[]; exclude?: string[]; user?: string; tag?: string; post?: string;
  afOnly: boolean; dateFrom?: string; dateTo?: string; sort: SortValue; limit: number;
}

/** A checked search: what is sent and how the hits are checked. */
interface Plan {
  ask: Ask;
  index: SearchIndex;
  sort: SearchSort;
  cap: number;                     // hitsPerPage: the index's cap
  text?: string;                   // the sanitized query, when it kept a letter or digit
  sanitized?: { text: string; removed: string[] };
  phrases: ClassifiedPhrase[];
  exclude: string[];
  anyLoose: boolean;               // a phrase is searched loosely: report `k of the first m hits`
  listing: boolean;                // filter-only listing: an empty query that lists everything matching the filters
  range: DateRange;
}

const askOf = (p: SearchParams): Ask => ({
  kind: p.kind, query: p.query, phrases: p.phrases, exclude: p.exclude, user: p.user, tag: p.tag, post: p.post,
  afOnly: p.af_only, dateFrom: p.date_from, dateTo: p.date_to, sort: p.sort, limit: p.limit,
});

/** The sorts each kind refuses, with the reason. */
function checkSort(kind: KindValue, sort: SortValue): void {
  if (searchSorts(kind).includes(sort)) return;
  if (kind === "sequence") throw badInput("sort", `kind sequence can't be sorted by ${sort} (the forum's sequences index has no karma order)`, "Use relevance, new or old.");
  if (kind === "tag") {
    throw badInput("sort", "kind tag is sorted by relevance only (imported pages carry Arbital-era dates, and a page's karma is the likes on the page itself)", "Use relevance.");
  }
  throw internalError("search", `sort ${sort} is not one of kind ${kind}'s`);   // the schema allows only sorts every other kind takes
}

/** Facet table: each refused combination with its reason, in the order user, tag, post, af_only, date_from, date_to. */
function checkFacets(ask: Ask): void {
  const { kind } = ask;
  if (ask.user !== undefined && !AUTHORED.has(kind)) {
    throw badInput("user", `kind ${kind} can't be filtered by author`, kind === "sequence" ? "For a person's sequences use list_sequences {user}." : "Use kind post or comment.");
  }
  if (ask.tag !== undefined && !AUTHORED.has(kind)) throw badInput("tag", `kind ${kind} can't be filtered by tag`, "Use kind post or comment.");
  if (ask.post !== undefined && kind !== "comment") throw badInput("post", "only kind comment can be filtered by post", 'Set kind "comment".');
  if (ask.afOnly && kind === "tag") throw badInput("af_only", "wiki pages have no AF status", "Remove af_only for kind tag.");
  for (const [param, value] of [["date_from", ask.dateFrom], ["date_to", ask.dateTo]] as const) {
    if (value !== undefined && !DATED.has(kind)) throw badInput(param, `kind ${kind} has no posting date to filter`, "Dates filter kinds post and comment only.");
  }
}

/**
 * Every check that needs no request, in this order: a query sanitized to nothing, the sort, the facets, no query or
 * phrases, each phrase, the dates. The first failure is `bad_input`.
 */
function checked(ask: Ask, now: number): Plan {
  const { kind, sort } = ask;
  const sanitized = ask.query === undefined ? undefined : sanitizeQuery(ask.query);
  // A query with no letter or digit left after sanitizing counts as absent (its removals are still echoed).
  const text = sanitized !== undefined && WORD_CHAR.test(sanitized.text) ? sanitized.text : undefined;
  const hasPhrases = (ask.phrases?.length ?? 0) > 0;
  const listing = text === undefined && !hasPhrases && FILTER_PARAMS.some((f) => ask[f] !== undefined) && LISTING_SORTS.has(sort);
  if (ask.query !== undefined && text === undefined && !hasPhrases && !listing) {
    throw badInput("query", `${JSON.stringify(oneLine(ask.query, QUOTED_CAP))} leaves nothing to search for (no letters or digits)`, "Give words to search for, or use phrases.");
  }
  checkSort(kind, sort);
  checkFacets(ask);
  if (text === undefined && !hasPhrases && !listing) {
    throw badInput("query", "give query or phrases", "Or combine a filter (user, tag, post) with sort new, old or top to list everything matching the filters.");
  }
  // The sequences index has no exact matching, so a quoted phrase reaches nothing there: every phrase goes as plain words, checked here.
  const phrases = (ask.phrases ?? []).map((x) => classify(x, "phrases")).map((p) => (ask.kind === "sequence" ? { ...p, mode: "loose" as const } : p));
  // A phrase of stop words sends nothing, so it needs something else to search for; the local check still applies it.
  if (text === undefined && phrases.length > 0 && phrases.every(onlyStopWords)) {
    if (ask.kind !== "sequence") throw stopWordsRefusal(phrases[0]!, "phrases");
    throw badInput(
      "phrases",
      `${JSON.stringify(phrases[0]!.given)} holds only words the forum's search ignores, and kind sequence sends phrases as plain words`,
      "Add a word the search can find, or give query.",
    );
  }
  const range = parseRange(ask.dateFrom, ask.dateTo, now);
  const index = INDEX[kind];
  return {
    ask, index, sort: sort as SearchSort, cap: CONFIG.search.hitsPerPage[index], ...(text !== undefined && { text }),
    ...(sanitized !== undefined && { sanitized }), phrases, exclude: ask.exclude ?? [], anyLoose: phrases.some((x) => x.mode === "loose"), listing, range,
  };
}

// the query of one page

function specFor(plan: Plan, f: Filters, page: number): SearchSpec {
  const facets: Facet[] = [];
  if (plan.ask.afOnly) facets.push({ field: "af", value: true });
  if (f.user !== undefined) facets.push({ field: "userId", value: f.user.id });
  if (f.tag !== undefined) facets.push(plan.ask.kind === "post" ? { field: "tags._id", value: tagIdOf(f.tag) } : { field: "tags", value: tagIdOf(f.tag) });
  if (f.post !== undefined) facets.push({ field: "postId.keyword", value: f.post.id });
  const dated = plan.range.start !== undefined || plan.range.endExclusive !== undefined;
  return {
    index: plan.index, sort: plan.sort, ...(plan.text !== undefined && { query: plan.text }), ...(plan.phrases.length > 0 && { phrases: plan.phrases }),
    ...(plan.exclude.length > 0 && { exclude: plan.exclude }), ...(facets.length > 0 && { facets }), ...(dated && { range: plan.range }),
    page, hitsPerPage: plan.cap,
  };
}

/**
 * One round's pages from `at`: `ceil(need / cap)` of them (at least 1), within the search depth and the 4 MB estimate. A
 * continuation that starts inside a page asks for the same pages as the call before it, so its first POST is usually cached.
 */
function roundSpecs(plan: Plan, f: Filters, at: Pos, need: number): SearchSpec[] {
  const pages = Math.max(1, Math.ceil(need / plan.cap));
  const specs: SearchSpec[] = [];
  for (let page = at.page; page < at.page + pages && searchPageAllowed(page, plan.cap); page++) {
    const spec = specFor(plan, f, page);
    if (specs.length > 0 && estimateBytes(buildSearch([...specs, spec])) > CONFIG.search.maxRequestBytes) break;
    specs.push(spec);
  }
  return specs;
}

// the local phrase check: each hit checked on its own text, then reduced to what is shown

/** One hit after the local phrase check: its forum fields are gone; only the snippets and the verdicts are kept. */
interface Checked {
  id: string;
  pos: Pos;
  verdict: "ok" | "phrase" | "exclude";   // people are checked after the hydrate, so theirs is always "ok" here
  labels: string[];                       // the phrase-form labels
  forumSnippet?: string;
  localSnippet: string;
  ownWord: boolean;                       // the hit's own text holds a query word (`queryTermsIn`), or the query has none to look for
}

const field = (hit: SearchHit, name: string): string => (typeof hit[name] === "string" ? (hit[name] as string) : "");

/** The text the local phrase check reads: title + body for posts, body for comments, name + description for tags, title + description for sequences. */
function ownText(kind: KindValue, hit: SearchHit): string {
  switch (kind) {
    // A title and a text are two blocks, so a phrase does not run from one into the other.
    case "post": return `${field(hit, "title")}\n\n${field(hit, "body")}`;
    case "comment": return field(hit, "body");
    case "tag": return `${field(hit, "name")}\n\n${field(hit, "description")}`;
    case "sequence": return `${field(hit, "title")}\n\n${field(hit, "plaintextDescription")}`;
    case "user": return "";
  }
}

/** Every phrase must occur; a form found only on the other side of the apostrophe rule is kept and labelled. */
function phraseCheck(text: string, phrases: readonly ClassifiedPhrase[]): { ok: boolean; labels: string[] } {
  const labels: string[] = [];
  for (const phrase of phrases) {
    const found = contains(text, phrase);
    if (found === false) return { ok: false, labels: [] };
    if (found === "without-possessive") labels.push(FLAG.withoutPossessive(oneLine(plainForm(phrase), PHRASE_CAP)));
    if (found === "with-possessive") labels.push(FLAG.ONLY_WITH_POSSESSIVE);
  }
  return { ok: true, labels: [...new Set(labels)] };
}

/** In loose mode `exclude` is applied here, as whole words of the normalized text. */
function excludedIn(text: string, exclude: readonly string[]): boolean {
  const words = new Set(normalizeText(text).split(/[^\p{L}\p{N}]+/u));
  return exclude.some((w) => words.has(w.toLowerCase()));
}

/** The forum's snippet of one of the hit's own text fields, when it sent one. */
function forumSnippetOf(kind: KindValue, hit: SearchHit): string | undefined {
  for (const name of SNIPPET_FIELDS[kind]) {
    const value = hit._snippetResult?.[name]?.value;
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  return undefined;
}

/** Up to 300 characters of `text`, starting 40 characters before the first query word or phrase in it. */
function localSnippet(text: string, plan: Plan): string {
  const terms = [...(plan.text?.split(" ") ?? []).filter((w) => WORD_CHAR.test(w)), ...plan.phrases.map((x) => x.given)];
  // Found case-insensitively in `text` itself: a lower-cased copy can be longer ("İ" becomes two code units), shifting its indexes.
  const found = terms.map((t) => text.search(new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu"))).filter((i) => i >= 0);
  let start = found.length === 0 ? 0 : Math.max(0, Math.min(...found) - SNIPPET_LEAD);
  if (start > 0 && LOW_SURROGATE.test(text[start] ?? "")) start -= 1;   // never cut a surrogate pair
  return oneLine(text.slice(start), SNIPPET_CAP);
}

/** Whether `text` holds a word of `query` (`queryTermsIn`); true when there is no query or it has no word to look for. */
function ownWord(text: string, query: string | undefined): boolean {
  return query === undefined || !queryTermsIn(query, query) || queryTermsIn(text, query);
}

function checkHit(plan: Plan, hit: SearchHit, id: string, pos: Pos, excludeLocally: boolean): Checked {
  const kind = plan.ask.kind;
  if (kind === "user") return { id, pos, verdict: "ok", labels: [], localSnippet: "", ownWord: true };
  const own = ownText(kind, hit);
  const { ok, labels } = phraseCheck(own, plan.phrases);
  const verdict = !ok ? "phrase" : excludeLocally && excludedIn(own, plan.exclude) ? "exclude" : "ok";
  const forumSnippet = forumSnippetOf(kind, hit);
  return { id, pos, verdict, labels, ...(forumSnippet !== undefined && { forumSnippet }), localSnippet: localSnippet(own, plan), ownWord: ownWord(own, plan.text) };
}

// the hydrate and the privacy checks

/** A hydrated alias; a refused or missing hit reads as no document. */
function hydrated(results: AliasResults, alias: string, ctx: CallContext): unknown {
  const r = results.get(alias);
  if (r !== undefined && "error" in r && r.error === "login_only") return undefined;
  return aliasData(results, alias, HYDRATE_TASK, ctx);
}

/**
 * The hydrate's documents by id, whatever order the forum answered in. A one-hit alias (comments, tags) the forum failed puts
 * that hit's id in `failed` (the walk stops there); a failed list alias fails the whole hydrate.
 */
function docsOf(
  kind: KindValue, ids: readonly string[], results: AliasResults, ctx: CallContext, failed: Map<string, ToolError>,
): Map<string, Record<string, unknown>> {
  const docs = new Map<string, Record<string, unknown>>();
  const keep = (doc: unknown): void => {
    if (isRecord(doc) && typeof doc._id === "string") docs.set(doc._id, doc);
  };
  const rows = (alias: string): void => {
    const data = hydrated(results, alias, ctx);
    if (isRecord(data) && Array.isArray(data.results)) data.results.forEach(keep);
  };
  const single = (alias: string, id: string): void => {
    let data: unknown;
    try {
      data = hydrated(results, alias, ctx);
    } catch (e) {
      if (!isForumFailure(e)) throw e;
      failed.set(id, e);
      return;
    }
    if (isRecord(data)) keep(data.result);
  };
  const unique = [...new Set(ids)];
  switch (kind) {
    case "post": rows(searchAlias.post); break;
    case "user": rows(searchAlias.user); break;
    case "sequence": rows(searchAlias.sequence); break;
    case "comment": unique.forEach((id, k) => single(searchAlias.comment(k), id)); break;
    case "tag": unique.forEach((id, k) => single(searchAlias.tag(k), id)); break;
  }
  return docs;
}

/** A record, its snippet line and its phrase-form label line. */
function withSnippet(record: string, snippet: string, labels: readonly string[]): string {
  const lines = [record];
  const text = oneLine(snippet, SNIPPET_CAP);
  if (text !== "") lines.push(`  ${snippetText(text)}`);
  if (labels.length > 0) lines.push(`  ${labels.join(SEP)}`);
  return lines.join("\n");
}

/** How a hit prints given the names its page has printed in full so far: only a post hit (a compact record) names anyone once. */
type Show = (names: NameRegistry) => { text: string; names: NameRegistry };
const fixed = (text: string): Show => (names) => ({ text, names });

/**
 * A post hit: the compact record, its snippet line and its phrase-form label line. Under a user filter the person, whom the Request
 * line names, is not named again (spec §5).
 */
function postShow(d: RawPostCard, snippet: string, labels: readonly string[], filterUserId: string | undefined): Show {
  const rec = toPostRecord(d);
  const text = oneLine(snippet, SNIPPET_CAP);
  const opts = { ...(text !== "" && { snippet: text }), ...(filterUserId !== undefined && { filterUserId }) };
  return (names) => {
    const line = compactPostLine(rec, names, opts);
    return { text: labels.length > 0 ? `${line.text}\n  ${labels.join(SEP)}` : line.text, names: line.names };
  };
}

/** The fields a person's hit is checked on and snippeted from. */
function userFields(u: RawUserCard): string {
  return [u.displayName, u.biography?.plaintextDescription, u.jobTitle, u.organization, u.howOthersCanHelpMe?.markdown, u.howICanHelpOthers?.markdown]
    .filter((s): s is string => typeof s === "string" && s.trim() !== "")
    .join("\n");
}

/**
 * What one walked hit adds to the page: its text when shown, whether it holds every phrase and whether the local phrase check
 * dropped it (the dropped line counts it).
 */
interface Judged { show?: Show; contained: boolean; phraseDrop?: true; nameDrop?: true }

/**
 * Whether a hit is hidden by the privacy rules, whatever the phrase check said: no publicly visible document, or an anonymous post
 * or comment (or a placeholder, or one by a deleted account, which name nobody either; the index can still hold the name) under an author filter, since being listed under it would say who wrote it,
 * or whose own text holds none of the query words, since then it most likely matched on its author's name (a search for a person
 * would list their anonymous items). Otherwise an anonymous hit is shown as the forum returned it, and never with its author.
 * Only hits the local phrase check kept (not phrase drops, not excluded here) are hydrated and judged here; this server's own counts (k of n, the dropped
 * lines) count every hit walked, like the forum's loose count, whether or not it is shown, so they are left out where the forum's
 * count is (`countHidden` in the page's head, which prints there only counts of the hits shown).
 */
function privacyHidden(plan: Plan, f: Filters, h: Checked, doc: Record<string, unknown> | undefined): boolean {
  const anonymous = (d: { hideAuthor: boolean }): boolean => d.hideAuthor && (f.user !== undefined || !h.ownWord);
  switch (plan.ask.kind) {
    case "post": {
      const d = doc as RawPostCard | undefined;
      return !postPublic(d) || anonymous({ hideAuthor: d.hideAuthor || !userPublic(d.user) });
    }
    case "comment": {
      // A placeholder (a publicly deleted comment) names nobody either, so it is judged like an anonymous one.
      const d = doc as RawCommentList | undefined;
      return !commentPublic(d) || anonymous({ hideAuthor: d.hideAuthor || isPlaceholder(d) || !userPublic(d.user) });
    }
    // The site's Tags index leaves admin-only pages out, so a hit hydrated as one is dropped like a hidden one.
    case "tag": return !tagSurfaced(doc as RawTagCard | undefined);
    case "sequence": {
      // A sequence owned by an account that is not publicly visible names nobody either: left out when it matched on the name only.
      const d = doc as RawSeqCard | undefined;
      return d === undefined || !sequenceListable(d) || (!userPublic(d.user) && !h.ownWord);
    }
    case "user": return !userPublic(doc as RawUserCard | undefined);
  }
}

/**
 * The filters on a post, comment, tag or sequence hit that passed the local phrase check and the privacy rules (`privacyHidden`):
 * undefined when it is not shown.
 */
function shownText(plan: Plan, f: Filters, h: Checked, doc: Record<string, unknown> | undefined): Show | undefined {
  const afOnly = plan.ask.afOnly;
  switch (plan.ask.kind) {
    case "post": {
      const d = doc as RawPostCard | undefined;
      if (!postPublic(d) || (afOnly && !d.af)) return undefined;
      return postShow(d, h.forumSnippet ?? h.localSnippet, h.labels, f.user?.id);
    }
    case "comment": {
      const d = doc as RawCommentList | undefined;
      if (!commentPublic(d) || (afOnly && !d.af)) return undefined;
      const rec = toCommentRecord(d);
      const place = rec.place?.kind;
      // Under a tag filter only comments on publicly visible posts are kept. A hit whose hydrated post is
      // null or hidden is dropped, wiki-discussion comments included.
      if (f.tag !== undefined && place !== "post" && place !== "quick take") return undefined;
      // Under top, comments with hidden karma are left out.
      if (plan.sort === "top" && (rec.karmaHidden || rec.karma === null)) return undefined;
      const snippet = rec.placeholder !== undefined ? "" : h.forumSnippet ?? h.localSnippet;
      // Under a user filter the person's own comments print no author (spec §5): the Request line names them.
      const opts: CommentOpts = { form: "list", ...(f.user !== undefined && { filterUserId: f.user.id }) };
      return fixed(withSnippet(commentBlock({ ...rec, body: undefined }, opts), snippet, h.labels));
    }
    case "tag": {
      const d = doc as RawTagCard | undefined;
      // The site's Tags index leaves admin-only pages out, so a hit hydrated as one is dropped like a hidden one.
      if (!tagSurfaced(d)) return undefined;
      return fixed(withSnippet(tagCard(toTagRecord(d)), h.forumSnippet ?? h.localSnippet, h.labels));
    }
    case "sequence": {
      const d = doc as RawSeqCard | undefined;
      if (d === undefined || !sequenceListable(d) || (afOnly && !d.af)) return undefined;
      return fixed(withSnippet(sequenceLine(toSequenceRecord(d)), h.forumSnippet ?? h.localSnippet, h.labels));
    }
    case "user":
      throw internalError("search", "a user hit reached the post rules");
  }
}

/**
 * The local phrase check for people (on their hydrated fields): a person who fails a phrase is a phrase drop (`phraseDrop`)
 * like a hit of any other kind, and in loose mode `exclude` is applied here. Then the person-fields rule: with query words
 * only, a hit is kept when a query word occurs whole in the fields this server reads, or when its display name or slug holds
 * every query word inside it (a joined handle such as "paulfchristiano"); any other is dropped and counted (`nameDrop`).
 */
function judgeUser(plan: Plan, doc: Record<string, unknown> | undefined, excludeLocally: boolean): Judged {
  const d = doc as RawUserCard | undefined;
  if (!userPublic(d) || d === undefined) return { contained: false };
  if (plan.ask.afOnly && !(d.groups ?? []).includes(CONFIG.afGroup)) return { contained: false };
  const fields = userFields(d);
  const { ok, labels } = phraseCheck(fields, plan.phrases);
  if (plan.phrases.length > 0) {
    if (!ok) return { contained: false, phraseDrop: true };
  } else if (!(plan.text !== undefined && (queryTermsIn(fields, plan.text) || queryWordsInHandle([d.displayName, d.slug], plan.text)))) {
    return { contained: true, nameDrop: true };
  }
  const contained = labels.length === 0;
  if (excludeLocally && excludedIn(fields, plan.exclude)) return { contained };
  return { contained, show: fixed(withSnippet(userCard(toUserRecord(d)), localSnippet(fields, plan), labels)) };
}

/**
 * What one walked hit adds: a phrase drop (never hydrated), or its phrase result and, when the privacy rules and the filters let
 * it through, its text. A hit the privacy rules hide still counts, as the forum's own count does (none of these counts is
 * printed where that would tell of a hidden hit: `countHidden`).
 */
function judge(plan: Plan, f: Filters, h: Checked, doc: Record<string, unknown> | undefined, excludeLocally: boolean): Judged {
  if (plan.ask.kind === "user") return judgeUser(plan, doc, excludeLocally);
  if (h.verdict === "phrase") return { contained: false, phraseDrop: true };
  const contained = h.labels.length === 0;
  if (h.verdict === "exclude" || privacyHidden(plan, f, h, doc)) return { contained };
  const show = shownText(plan, f, h, doc);
  return { contained, ...(show !== undefined && { show }) };
}

// the rounds

/** The counts of the hits walked so far (the head lines' figures). */
interface Counts { checked: number; contained: number; phraseDrops: number; nameDrops: number }

/** A hit shown, where it is, whether it holds every phrase as written, and the counts of the walk through it: a page cut after it reports those. */
interface Item { show: Show; pos: Pos; contained: boolean; counts: Counts }

/** What the rounds of one call collected and where the next page starts. */
interface Outcome {
  items: Item[];
  nbHits: number;                   // the first page's loose count
  checked: number;                  // hits walked
  contained: number;                // of them, those holding every phrase as written (loose mode's `k`)
  phraseDrops: number;              // dropped by the phrase check (exact mode's dropped line)
  nameDrops: number;                // people dropped by the person-fields rule (their own dropped line)
  resume?: Pos;                     // where the next page starts; undefined when nothing is left
  stopped: boolean;                 // a request could not start (time limit or request cap)
  failure?: ToolError;              // the forum failed a hydrate after the first, or one hit's part of any: the page ends before that hit
  depth: boolean;                   // the end is the forum's search depth, not the end of the results
}

/**
 * `resumedInside`: the page resumes inside the text of the hit at `start`, which the page before already counted; it is
 * shown again but not counted again.
 */
async function collect(plan: Plan, f: Filters, start: Pos, ctx: CallContext, svc: Services, resumedInside = false): Promise<Outcome> {
  const o: Outcome = { items: [], nbHits: 0, checked: 0, contained: 0, phraseDrops: 0, nameDrops: 0, stopped: false, depth: false };
  const { kind, limit } = plan.ask;
  const built = buildText(specFor(plan, f, 0));
  const excludeLocally = built.excludeLocally;
  const seen = new Set<string>();
  let at: Pos | undefined = start;
  for (let round = 0; round < MAX_ROUNDS && at !== undefined && o.items.length < limit; round++) {
    const from: Pos = at;
    const specs = roundSpecs(plan, f, from, limit - o.items.length);
    if (specs.length === 0) {
      o.depth = true;
      at = undefined;
      break;
    }
    if (round > 0 && !ctx.mayStartRequest()) {
      o.stopped = true;
      break;
    }
    let results: SearchResult[];
    try {
      results = await svc.search(buildSearch(specs), ctx, SEARCH_TASK, plan.listing ? "default" : "empty");
    } catch (e) {
      // A later round is optional, as its hydrate is: refused at the 40 s mark, it ends the page stopped early; failed by the
      // forum, with a Partial line. Either way the page keeps the earlier rounds' hits and the cursor reads this round again.
      if (round > 0 && e instanceof CallStopped) {
        o.stopped = true;
        break;
      }
      if (round > 0 && isForumFailure(e)) {
        o.failure = e;
        o.resume = from;
        return o;
      }
      throw e;
    }
    if (round === 0) o.nbHits = results[0]?.nbHits ?? 0;

    // The round's hits from `from` on, and where the results continue after its last page.
    const hits: Checked[] = [];
    let next: Pos | undefined;
    let depth = false;
    for (const [j, r] of results.entries()) {
      const page = specs[j]!.page;
      if (r.ended) {
        depth = true;   // the forum's depth error ends every query of the body
        next = undefined;
        break;
      }
      r.hits.forEach((hit, index) => {
        const id = searchHitId(hit);
        if (id === undefined || (page === from.page && index < from.index)) return;
        hits.push(checkHit(plan, hit, id, { page, index }, excludeLocally));
      });
      next = (page + 1) * plan.cap < r.nbHits ? { page: page + 1, index: 0 } : undefined;
    }
    if (next !== undefined && !searchPageAllowed(next.page, plan.cap)) {
      depth = true;
      next = undefined;
    }

    // The hydrate, then the walk in hit order, stopping at the limit.
    // Only the hits the local phrase check kept can be shown, so only they are hydrated.
    const ids = [...new Set(hits.filter((h) => h.verdict === "ok" && !seen.has(h.id)).map((h) => h.id))];
    let docs = new Map<string, Record<string, unknown>>();
    const failed = new Map<string, ToolError>();
    if (ids.length > 0) {
      try {
        docs = docsOf(kind, ids, await svc.gql(searchHydrateOps(kind, ids), ctx, HYDRATE_TASK), ctx, failed);
      } catch (e) {
        // The first round's hydrate is mandatory (nothing is printed from a hit alone), so its refusal at the 40 s mark, or its
        // failure, is the call's; a later round's ends the page with what the earlier rounds gave, and the cursor reads this round
        // again: stopped early, or with a Partial line when the forum failed it.
        if (round === 0 || !(e instanceof CallStopped || isForumFailure(e))) throw e;
        if (e instanceof CallStopped) o.stopped = true;
        else o.failure = e;
        o.resume = from;
        return o;
      }
    }
    for (const h of hits) {
      if (o.items.length >= limit) {
        o.resume = h.pos;
        return o;
      }
      if (seen.has(h.id)) continue;
      // A hit whose own part of the hydrate the forum failed is not judged: the page ends before it (counted on the page that
      // reads it), with a Partial line, and the cursor reads it again.
      const error = failed.get(h.id);
      if (error !== undefined) {
        o.failure = error;
        o.resume = h.pos;
        return o;
      }
      seen.add(h.id);
      const j = judge(plan, f, h, docs.get(h.id), excludeLocally);
      if (!(resumedInside && h.pos.page === start.page && h.pos.index === start.index)) {
        o.checked += 1;
        if (j.contained) o.contained += 1;
        if (j.phraseDrop) o.phraseDrops += 1;
        if (j.nameDrop) o.nameDrops += 1;
      }
      if (j.show !== undefined) {
        o.items.push({ show: j.show, pos: h.pos, contained: j.contained, counts: { checked: o.checked, contained: o.contained, phraseDrops: o.phraseDrops, nameDrops: o.nameDrops } });
      }
    }
    o.depth = depth;
    at = next;
  }
  if (at !== undefined) o.resume = at;
  return o;
}

// the page

interface PageInput {
  plan: Plan;
  filters: Filters;
  state: SearchState;               // where this page started
  from?: number;
  echo: CallContext;                // its `given` decides the request echo's `(default)` marks
  args: Record<string, unknown>;
  effective: Record<string, unknown>;
}

/** The nonce of a trial render, whose text is never sent. */
const TRIAL_NONCE = "000000";

const next1 = (pos: Pos, cap: number): Pos => (pos.index + 1 < cap ? { page: pos.page, index: pos.index + 1 } : { page: pos.page + 1, index: 0 });

/** The request echo, in order. */
function requestEcho(input: PageInput): string[] {
  const { plan, filters, echo } = input;
  const { ask } = plan;
  const request = [setting(echo, "kind", ask.kind)];
  const sanitizedChanged = plan.sanitized !== undefined && (plan.sanitized.removed.length > 0 || plan.sanitized.text !== ask.query);
  // A filter listing whose query sanitized to nothing sends an empty text; its removals are still said on the next line.
  const { text: sent, excludeLocally } = buildText(specFor(plan, filters, 0));
  if ((plan.phrases.length > 0 || plan.exclude.length > 0 || sanitizedChanged) && sent !== "") request.push(`searched as: ${oneLine(sent, ECHO_CAP)}`);
  // An exclude the forum is not sent is said here, so that it does not look ignored.
  if (excludeLocally) request.push(`exclude ${oneLine(plan.exclude.join(", "), ECHO_CAP)} (applied here)`);
  if (plan.sanitized !== undefined && plan.sanitized.removed.length > 0) request.push(`query: removed ${oneLine(plan.sanitized.removed.join(", "), ECHO_CAP)}`);
  request.push(...filterEchoes(input), setting(echo, "sort", ask.sort), setting(echo, "limit", ask.limit));
  return request;
}

/** The resolved filters, `af_only` and the dates (the period in UTC, as every tool echoes it) as the echo and the empty template name them. */
function filterEchoes(input: PageInput): string[] {
  const { plan, filters } = input;
  const out = FILTER_PARAMS.flatMap((param) => {
    const r = filters[param];
    return r === undefined ? [] : [echoOf(param, r)];
  });
  if (plan.ask.afOnly) out.push(setting(input.echo, "af_only", true));
  out.push(...dateEchoes(plan.range));
  return out;
}

/**
 * The filtered-list template: the text as sent, the filters restated by name (not in the echo's arrow form), and at most two
 * hints. `visible`: the forum's count is printed above, so the line speaks of publicly visible hits and does not contradict it.
 */
function emptyLine(input: PageInput, visible: boolean): string {
  const { plan, filters } = input;
  const built = buildText(specFor(plan, filters, 0));
  const sent = built.text;
  const hints = [
    ...(plan.phrases.length > 0 ? [HINT.phrases] : []),
    ...(plan.ask.afOnly || plan.ask.dateFrom !== undefined || plan.ask.dateTo !== undefined ? [HINT.narrow] : []),
    ...(filters.user !== undefined && plan.ask.kind === "post" ? [HINT.user] : []),
  ];
  const u = filters.user;
  const period = periodText(plan.range);
  const named = [
    ...(sent === "" ? [] : [oneLine(sent, ECHO_CAP)]),
    // An exclude applied here is not in the text sent, and is named as the request echo names it.
    ...(built.excludeLocally ? [`excluding ${oneLine(plan.exclude.join(", "), ECHO_CAP)} (applied here)`] : []),
    ...(u === undefined ? [] : [`by ${personText({ kind: "user", id: u.id, slug: u.slug ?? null, name: u.name })}`]),
    ...(filters.tag === undefined ? [] : [`tagged ${tagFilterText(filters.tag)}`]),
    ...(filters.post === undefined ? [] : [`on ${inQuotes(filters.post.name)} (post_id ${filters.post.id}${filters.post.af === undefined ? "" : `, ${afWord(filters.post.af)}`})`]),
    ...(plan.ask.afOnly ? ["AF only"] : []),
    ...(period === undefined ? [] : [period]),
  ];
  return emptyText({ kind: "filtered", items: `${visible ? "publicly visible " : ""}${plan.ask.kind} hits`, filters: named.join(", "), suggestions: hints });
}

function subjectOf(plan: Plan): string {
  if (plan.listing) return `${plan.ask.kind} hits (filters only)`;
  const asked = [...(plan.text !== undefined && plan.ask.query !== undefined ? [plan.ask.query] : []), ...plan.phrases.map((x) => x.given)];
  return `${plan.ask.kind} hits for ${inQuotes(oneLine(asked.join(", "), CONFIG.render.caps.title))}`;
}

async function searchPage(input: PageInput, maxTokens: number, ctx: CallContext, svc: Services): Promise<ToolOutput> {
  const { plan, filters, state } = input;
  const { kind, limit } = plan.ask;
  const o = await collect(plan, filters, { page: state.page, index: state.index }, ctx, svc, input.from !== undefined);
  const shown0 = state.shown;
  // A cursor that would start past the search depth is the depth's end instead.
  const resume = o.resume !== undefined && searchPageAllowed(o.resume.page, plan.cap) ? o.resume : undefined;
  const depth = o.depth || (o.resume !== undefined && resume === undefined);
  const items = o.items;

  const notes = [CAVEAT["C-SEARCH"]];
  if (filters.user !== undefined && kind === "post") notes.push(CAVEAT["C-COAUTHOR-SEARCH"]);
  if (plan.sort === "top") notes.push(TOP_NOTE);
  if (kind === "comment" && plan.sort === "top") notes.push(CAVEAT["C-HIDDEN-KARMA-ORDER"]);

  // The head lines for the counts of a walk.
  const headFor = (k: Counts, whole: boolean, list: readonly Item[], ends = true): string[] => {
    const head: string[] = [];
    // Under these filters no count of hits walked is printed: neither the forum's nor this server's own (k of n, the dropped
    // hits, the scan line), which count a person's anonymous items or comments on hidden posts too. Otherwise every count
    // includes hidden hits: leaving one out only when such a hit was walked would itself say that one was. Only counts of what
    // the pages show are printed there: how many hits shown hold the phrase, and on the page that ends the result, how many
    // were listed in all (`ends`: no hit of the page goes on to the next).
    const countHidden = filters.user !== undefined || (kind === "comment" && filters.tag !== undefined);
    // One links line for the compact post records the page lists.
    if (kind === "post" && list.length > 0) head.push(postLinksLine());
    if (o.nbHits > 0 && !countHidden) head.push(FLAG.looseCount(o.nbHits));
    const read = state.page === 0 && state.index === 0 ? "first" : "next";
    if (plan.anyLoose && k.checked > 0 && !countHidden) head.push(`${fmtInt(k.contained)} of the ${read} ${fmtInt(k.checked)} hits contain the exact phrase`);
    // Under these filters only counts of what the page itself shows are printed: they cannot include a hidden hit.
    if (countHidden && plan.anyLoose && list.length > 0) {
      const n = list.length;
      head.push(`${fmtInt(list.filter((it) => it.contained).length)} of the ${fmtInt(n)} hit${n === 1 ? "" : "s"} shown here contain${n === 1 ? "s" : ""} the exact phrase`);
    }
    if (countHidden && whole && ends && resume === undefined && !depth && !o.stopped && o.failure === undefined && shown0 + list.length > 0) {
      const n = shown0 + list.length;
      head.push(`${fmtInt(n)} ${kind} hit${n === 1 ? "" : "s"} listed in all`);
    }
    if (!plan.anyLoose && k.phraseDrops > 0 && !countHidden) {
      const n = k.phraseDrops;
      head.push(`${fmtInt(n)} hit${n === 1 ? "" : "s"} matched the search but not the phrase in ${n === 1 ? "its" : "their"} own text and ${n === 1 ? "was" : "were"} dropped`);
    }
    if (k.nameDrops > 0) {
      const n = k.nameDrops;
      head.push(`${fmtInt(n)} ${n === 1 ? "person" : "people"} the forum matched ${n === 1 ? "was" : "were"} dropped: neither a whole query word in their name or profile text nor all its query words of 3 or more characters inside their name or handle`);
    }
    if (items.length === 0) {
      if (resume !== undefined) {
        if (o.checked > 0) head.push(emptyText(countHidden ? { kind: "scan" } : { kind: "scan", checked: o.checked }));
      } else if (shown0 === 0) {
        head.push(emptyLine(input, o.nbHits > 0 && !countHidden));
      }
    } else if (items.length < limit && resume !== undefined && !o.stopped && o.failure === undefined) {
      head.push(SHORT_PAGE_NOTE);
    }
    // A page that ends where the forum failed a read says so (a page cut before that point by max_tokens does not reach it).
    if (whole && o.failure !== undefined) head.push(partialLine(`hits after ${fmtInt(shown0 + items.length)}`, o.failure));
    return head;
  };

  // Post hits print compact records, names once per page (spec §4); the user filter's person is named on the Request line.
  const pageItemsOf = (list: readonly Item[]): PageItem[] =>
    namedItems(list, (it, names) => it.show(names), { firstFull: true, resumed: (input.from ?? 0) > 0, seed: requestNames(filters.user, filters.tag, filters.post) })
      .map((item, j) => ({ ...item, ...(j === 0 && input.from !== undefined && { from: input.from }) }));
  const positionOf = (list: readonly Item[]) => list.length === 0 ? undefined : (c: Consumed): string =>
    positionText("hits", shown0 + 1, shown0 + Math.max(1, Math.min(c.items, list.length) + (c.sliceTo === undefined ? 0 : 1)));
  // The position line is left out only when the page is the whole result (one hit of a longer list keeps it).
  const oneItem = shown0 === 0 && items.length === 1 && resume === undefined && !depth && !o.stopped;
  const specOf = (list: readonly Item[], head: string[]): PageSpec => {
    const position = positionOf(list);
    return { tool: "search", subject: subjectOf(plan), request: requestEcho(input), ...(position !== undefined && { position }), oneItem, notes, head, items: pageItemsOf(list) };
  };

  // When max_tokens cuts the page, the next page walks again from just after the last hit shown (or from inside it), so the
  // head counts cover the walk only that far: the page is built again with the hits shown and the counts through the last.
  let shown: readonly Item[] = items;
  let head = headFor(o, true, items);
  if (items.length > 0) {
    const trial = renderPage(specOf(items, head), maxTokens, TRIAL_NONCE, () => ({ kind: "end" })).consumed;
    const reached = Math.min(trial.items, items.length) + (trial.sliceTo !== undefined && trial.items < items.length ? 1 : 0);
    if (items.length > 1 && reached >= 1 && reached < items.length) {
      shown = items.slice(0, reached);
      head = headFor(items[reached - 1]!.counts, false, shown);
    } else if (trial.sliceTo !== undefined) {
      // Every hit is on the page but the last goes on to the next: the result has not ended here. (With the shorter head the
      // hit may then fit whole; the page then ends without the total, never with a total and a cursor.)
      head = headFor(o, true, items, false);
    }
  }

  const footerFor = (c: Consumed): Footer => {
    const n = Math.min(c.items, shown.length);
    const cursorAt = (pos: Pos, from?: number): string => {
      const next: SearchState = { kind: "search", shown: shown0 + n, page: pos.page, index: pos.index };
      return mint(svc, "search", input.args, input.effective, { streams: [next], current: 0, ...(from !== undefined && { data: { from } }) });
    };
    const more = (cursor: string): Footer => ({ kind: "more", tool: "search", cursor, next: nextText("hits", shown0 + n + 1, shown0 + n + limit) });
    if (c.sliceTo !== undefined && n < shown.length) return more(cursorAt(shown[n]!.pos, c.sliceTo));
    if (n < items.length) return more(cursorAt(n === 0 ? items[0]!.pos : next1(items[n - 1]!.pos, plan.cap)));
    if (resume === undefined) return depth ? { kind: "reachable", reason: END_SEARCH_DEPTH } : { kind: "end" };
    if (o.stopped) return { kind: "stopped", why: ctx.stopped ?? "time limit", tool: "search", cursor: cursorAt(resume) };
    return more(cursorAt(resume));
  };

  return reply(specOf(shown, head), maxTokens, svc, footerFor);
}

// first page and continuation

/** The effective values a cursor compares: defaults applied, filters as resolved ids, dates as instants. */
function searchEffective(ask: Ask, f: Filters): Record<string, unknown> {
  return {
    kind: ask.kind, query: ask.query, phrases: ask.phrases, exclude: ask.exclude, user: f.user?.id,
    tag: f.tag === undefined ? undefined : tagIdOf(f.tag), post: f.post?.id, af_only: ask.afOnly,
    date_from: effectiveDate(ask.dateFrom, "from"), date_to: effectiveDate(ask.dateTo, "to"), sort: ask.sort, limit: ask.limit,
  };
}

const filterInputs = (ask: Ask): Partial<Record<FilterParam, string>> => ({ user: ask.user, tag: ask.tag, post: ask.post });

async function firstPage(p: SearchParams, ctx: CallContext, svc: Services): Promise<ToolOutput> {
  const ask = askOf(p);
  const plan = checked(ask, ctx.now());
  const filters = await resolveFilters(filterInputs(ask), ctx, svc);
  const args = givenArgs(p, ctx);
  return searchPage(
    { plan, filters, state: { kind: "search", shown: 0, page: 0, index: 0 }, echo: ctx, args, effective: searchEffective(ask, filters) },
    p.max_tokens, ctx, svc,
  );
}

/** The search a cursor continues: its stored values, with the filters and dates as the first call gave them (to resolve again). */
function storedAsk(entry: CursorEntry): Ask {
  const e = entry.effective as { kind: KindValue; query?: string; phrases?: string[]; exclude?: string[]; af_only: boolean; sort: SortValue; limit: number };
  const a = entry.args as Partial<SearchParams>;
  return {
    kind: e.kind, query: e.query, phrases: e.phrases, exclude: e.exclude, user: a.user, tag: a.tag, post: a.post,
    afOnly: e.af_only, dateFrom: a.date_from, dateTo: a.date_to, sort: e.sort, limit: e.limit,
  };
}

async function continuation(entry: CursorEntry, p: SearchParams, ctx: CallContext, svc: Services): Promise<ToolOutput> {
  // Parameters given again are checked and resolved first, so a slug equals the id it resolves to.
  if (ctx.given.has("date_from") || ctx.given.has("date_to")) parseRange(p.date_from, p.date_to, ctx.now());
  const given = askOf(p);
  const givenFilters = await resolveFilters(
    Object.fromEntries(FILTER_PARAMS.filter((f) => ctx.given.has(f)).map((f) => [f, given[f]])) as Partial<Record<FilterParam, string>>, ctx, svc,
  );
  checkContinuation(entry, searchEffective(given, givenFilters), ctx);
  const ask = storedAsk(entry);
  const plan = checked(ask, ctx.now());
  // On every continuation: the filters are resolved again (from the cache, or with one request).
  const filters = await resolveFilters(filterInputs(ask), ctx, svc);
  const state = entry.state.streams[entry.state.current] as SearchState;
  const from = isRecord(entry.state.data) && typeof entry.state.data.from === "number" ? entry.state.data.from : undefined;
  return searchPage(
    {
      plan, filters, state, ...(from !== undefined && { from }),
      ...resumedFrom(entry, ctx),
    },
    p.max_tokens, ctx, svc,
  );
}

// the tool

const schema = z.strictObject({
  kind: P.kind(["post", "comment", "user", "tag", "sequence"], "post"),
  query: P.query().optional(),
  phrases: P.phrases().optional(),
  exclude: P.exclude().optional(),
  user: P.user().optional(),
  tag: P.tag().optional(),
  post: P.post().optional(),
  af_only: P.flag("af_only"),
  date_from: P.dateFrom().optional(),
  date_to: P.dateTo().optional(),
  sort: P.sort("search"),
  limit: P.limit(),
  cursor: P.cursor().optional(),
  max_tokens: P.maxTokens(),
});

export const tool: ToolDef<SearchParams> = {
  name: "search",
  title: TITLE,
  description: `${DESCRIPTION_QUOTE}\n\n${FORUM_TEXT}`,
  schema,
  run(p, ctx, svc) {
    const entry = openContinuation("search", p.cursor, svc);
    return entry === undefined ? firstPage(p, ctx, svc) : continuation(entry, p, ctx, svc);
  },
};

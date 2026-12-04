// Layer 2. The `first_use` tool: a measured recipe as one call. Each form is classified (`classify` in text/phrases); the
// search is then one POST of `posts_oldest_first` and, with `include_comments`, `comments_oldest_first` per form, an exact form
// quoted and a loose one sent unquoted (`buildText` asks for most or all of its words), with the per-index page sizes and the
// `af` facet; the next page of the queries that had more is read only while the candidates run out, at most `SEARCH_PAGES`
// pages per form (a second search POST). Hits come in date order, so a query that holds every use of a form shows its earliest
// use first, however many other hits it holds. The local check then reads each hit's own text (`contains` in text/phrases, with
// the apostrophe needle): a use of any form makes it a candidate, only the other apostrophe form sets it aside, anything else
// is a rejected hit with its reason; a loose search's rejected hit is only counted, because it never looked like a use. The date
// from which a query's hits went unread is stated beside the earliest verified use. Search fields are read only for that
// check and never printed. Candidates are each search page's hits in date order, pages one after the other, so that a page read
// later never reorders the candidates already shown; `limit` of them make a page (a `list` stream) and the first
// `min(limit, 10)` are checked. Request 1 hydrates the page's candidates and the earlier-dated rejected hits (the visibility check);
// request 2 reads the history lists of the checked candidates that passed it; request 3 the as-published texts, ids taken from
// those lists only; up to 2 rounds of `findIntroduction` re-date the 2 earliest candidates whose phrase came with a later edit.
// The page re-ranks its candidates by effective date and names the earliest verified one. A part that fails after the hydrate
// is a `Partial:` line and leaves its candidates without a verdict; a deadline stop after the hydrate lists them unchecked and
// continues with a cursor that checks the same page again. No editor is ever printed.
import { z } from "zod";
import { CONFIG } from "../config";
import { toCommentRecord } from "../domain/comments";
import { toPostRecord } from "../domain/posts";
import { allListed, byDate as inForumPlaces, findIntroduction, IMPORTED_BEFORE_MS, SNAPSHOT_BEFORE_MS, toRevisionRecord, type IntroSeries } from "../domain/revisions";
import { commentPublic, isPlaceholder, postListable, userPublic } from "../domain/visibility";
import { CallStopped, internalError, isToolError, ToolError } from "../errors";
import { buildSearch } from "../forum/search";
import { AS_PUBLISHED_LIMIT, firstUseHistoryOps, firstUseHydrateOps } from "../forum/templates/first_use";
import { isEntityId } from "../ids/parse";
import { fingerprint, listPage } from "../paging/pager";
import { FORUM_TEXT, P } from "../params/vocabulary";
import { fitsWhole } from "../render/layout";
import { CAVEAT, driftNote, emptyText, FLAG, fmtInt, partialLine } from "../render/messages";
import { afWord, personText, placeText } from "../render/records";
import { UNKNOWN_DATE, compareMs, day } from "../text/dates";
import { classify, contains, onlyStopWords, plainForm, stopWordsRefusal } from "../text/phrases";
import { oneLine } from "../text/sanitize";
import type {
  AliasResult, AliasResults, CallContext, ClassifiedPhrase, CursorEntry, Facet, Footer, PageItem, PageSpec, PublicDocId, RawCommentList,
  RawPostCard, RawRevRow, RevisionDoc, RevisionRecord, SearchHit, SearchResult, SearchSpec, Services, StopReason, StreamState, ToolDef,
  ToolOutput,
} from "../types";
import {
  checkContinuation, givenArgs, isRecord, mint, nextText, openContinuation, positionText, reply, resumedFrom, rowsOf, setting,
} from "./common";
import { aliasData, introductionRounds, noPage, revisionTexts } from "./loaders";
import { inQuotes, SEP } from "../text/format";

type FirstUseParams = {
  forms?: string[]; include_comments: boolean; af_only: boolean; limit: number; cursor?: string; max_tokens: number;
};

type ListState = Extract<StreamState, { kind: "list" }>;
type Kind = "post" | "comment";

const TITLE = "Who first used this phrase, and was it original?";
/** The tool description, verbatim. */
const DESCRIPTION_QUOTE = "Who first used a phrase on LessWrong or the Alignment Forum, and was it in the original text? forms: the phrase and up to 4 other forms of it (word endings, a possessive among them, are not matched, so give \"mesa optimizers\" and \"mesa optimizer's\" yourself; hyphens count as spaces; a phrase reads across commas, not sentence or paragraph ends); a use of any form counts. Searches posts (and comments, unless include_comments=false) oldest first for each form, keeps only hits whose text really contains it, then checks the edit history of the earliest posts: was the phrase in the text as published, or added by a later edit, and when? A comment's earlier versions are not available, so a comment edited after posting holds the phrase now but can't be verified. limit counts candidates per page; the history of at most 10 candidates is checked per call, and any others on the page are listed as \"not checked yet\" (continue with the cursor to check them). Returns the earliest verified use, the other candidates with dates and authors (a post with it only in its title is listed, unverified), and why earlier-looking hits were ruled out (such as quoted only). The answer means \"the earliest public use that could be verified\", not a guaranteed first use. Search matches each item's current text only, dated by its original posting date, and leaves out posts with negative karma, unlisted posts, retracted comments and comments by authors the site never approved. So a phrase first used in one of those is missed. Texts from before 13 February 2019 exist only as a 2019 snapshot, so presence at publication can't be confirmed for them. The pre-2009 archive is nearly all Eliezer Yudkowsky's Overcoming Bias posts, 5 old essays carry placeholder 1 January dates, and a post's date can be later than its first public appearance. The forum's exact matching can't reach a word it keeps whole with punctuation inside (\"Goodhart's\", \"Node.js\", \"GPT-4.5\") or a word with accented letters (\"Gödel\"). A form holding such a word is searched loosely, oldest first, and each hit is checked for the form as written (uses of the other apostrophe form are reported separately); only the oldest hits are read, and the reply says when hits before the earliest verified use went unread. Writers often use ASCII spellings (\"Godel\", \"Lob's theorem\"), which can be given as forms. af_only searches AF items only.";

const SEARCH_TASK = "searching for the earliest uses";
const HYDRATE_TASK = "reading the candidates";
const HISTORY_TASK = "reading the edit histories";
const TEXT_TASK = "reading the published texts";
const PROBE_TASK = "finding the edits that added the phrase";

/**
 * The search reads at most this many pages of each query (the second POST only when the candidates run out), over
 * a whole cursor chain, so a call sends at most 2 search POSTs. Past them the list ends `End of reachable results` (a deliberate
 * limit: reading deeper pages would need the cursor to carry the candidates and search positions).
 */
const SEARCH_PAGES = 2;
/** The history of at most this many candidates is checked per call. */
const CHECKED_MAX = 10;
/** At most this many earlier-dated rejected hits are hydrated, so that they can be named. */
const REJECTED_HYDRATED = 10;
/** `findIntroduction` re-dates this many candidates (in the rounds `introductionRounds` allows). */
const REDATED_MAX = 2;

const TITLE_CAP = CONFIG.render.caps.title;
const VERSION_CAP = CONFIG.render.caps.version;
const POST_HITS = CONFIG.search.hitsPerPage.posts;
const COMMENT_HITS = CONFIG.search.hitsPerPage.comments;

/** Why a hit that matched the search is not a use. */
type Reason = "only in a quoted passage" | "its text does not hold the phrase";
/** The verdicts that need no argument. */
const IN_SNAPSHOT = "in the oldest kept text (a February-2019 snapshot); original wording not recorded";
const AT_PUBLICATION = "present at publication";
const NOT_AVAILABLE = "published text not available";
const NO_HISTORY = "not checked (its edit history is unavailable)";
const NO_TEXT = "not checked (its published text is unavailable)";
const NOT_YET = "not checked yet";
const EDITED_COMMENT = "in its current text, but it was edited after posting, and a comment's earlier versions are not available";
const EDIT_UNDATED_COMMENT = "in its current text, but the forum sent an unreadable date for its posting or its last edit, so whether it was edited after posting can't be told";
const DOC_UNDATED = "in its current text, but the forum sent an unreadable posting date for it, so it can't be dated";
const TITLE_ONLY = "in its title only; a title's earlier wording isn't recorded, so this isn't verified";
/** A ruled-out hit that is a re-dated candidate printed on the page: its candidate line above holds the edit. */
const REDATED = "phrase added by an edit (above)";
const NOT_ON_PAGE = "in the forum's search text but not found on its page, so it can't be dated";
/** The `Partial:` sections. */
const PARTIAL = { search: "further search pages", history: "edit history", texts: "published texts", probes: "edit probes" } as const;
const NONE_VERIFIED = "No candidate checked on this page could be verified.";
/** The verdicts of a candidate whose check did not happen or did not finish. */
const NOT_CHECKED: ReadonlySet<Verdict["kind"]> = new Set(["unchecked", "no history", "no text"]);

const quoted = (s: string): string => inQuotes(oneLine(s, TITLE_CAP));
const plural = (n: number, one: string): string => `${fmtInt(n)} ${one}${n === 1 ? "" : "s"}`;

// the forms

/** The forms classified, in order, a repeated one (the same needle searched the same way) once; a form with nothing to search for is refused. */
function formsOf(forms: readonly string[]): ClassifiedPhrase[] {
  const out: ClassifiedPhrase[] = [];
  for (const form of forms) {
    const c = classify(form, "forms");
    if (onlyStopWords(c)) throw stopWordsRefusal(c, "forms");
    if (!out.some((o) => o.needle === c.needle && o.sent === c.sent)) out.push(c);
  }
  return out;
}

/** What a hit set aside holds instead: the form without its possessive, or for a form with none, a possessive of it. */
function otherForm(form: ClassifiedPhrase): string {
  const plain = plainForm(form);
  return plain !== form.given ? `the other apostrophe form, ${inQuotes(plain)}` : `a possessive form of ${inQuotes(form.given)}`;
}

// the search and the local check

/** What one search asks for: the call's parameters on a first page, the cursor's on a continuation. */
interface Ask { forms: ClassifiedPhrase[]; includeComments: boolean; afOnly: boolean; limit: number }

/** A hit as the local check left it: no search field but its id, kind and date survives the check. */
interface Hit { id: string; kind: Kind; postedMs: number }
/**
 * A candidate, with the forms its text holds exactly (the phrases `findIntroduction` looks for); `inTitle`: a post's title holds
 * them, its text does not.
 */
interface Candidate extends Hit { forms: ClassifiedPhrase[]; inTitle?: true }
/** A hit that holds no form. `counted`: a loose search's hit that never looked like a use, so it is not hydrated or named. */
interface Rejected extends Hit { reason: Reason; counted: boolean }

interface Searched {
  /** Each search page's candidates in date order, the pages one after the other. */
  candidates: Candidate[];
  rejected: Rejected[];
  /** Per form, the hits that hold only its other apostrophe form. */
  aside: number[];
  /** Hits that hold a form but whose date the forum sent unreadable: not candidates, since they cannot be placed in time. */
  undated: number;
  /** The search pages read. */
  pages: number;
  /** After each search page read, how many candidates the pages so far hold (a cursor's fingerprint covers the pages it read). */
  ends: number[];
  /** A query read up to its last page still had more hits. */
  more: boolean;
  /** For each such query, the date of the last hit read: its hits after that time went unread (from that UTC day on, as the reply says). */
  stops: { kind: Kind; ms: number }[];
  /** Why a later search page was not read while candidates were still wanted (the time limit or the request cap): the page says it stopped. */
  stopped?: StopReason;
  /** The optional page that failed: the page's `Partial:` line; `more` stays, so the cursor reads it next. */
  failure?: ToolError;
}

interface Query { kind: Kind; loose: boolean; spec: SearchSpec }

/** Per form, the oldest-first posts and, with `include_comments`, comments, at the per-index page size. */
function queriesOf(ask: Ask): Query[] {
  const facets: Facet[] = ask.afOnly ? [{ field: "af", value: true }] : [];
  const query = (kind: Kind, form: ClassifiedPhrase): Query => ({
    kind,
    loose: form.mode === "loose",
    spec: { index: kind === "post" ? "posts" : "comments", sort: "old", phrases: [form], facets, page: 0, hitsPerPage: kind === "post" ? POST_HITS : COMMENT_HITS },
  });
  return ask.forms.flatMap((form) => [query("post", form), ...(ask.includeComments ? [query("comment", form)] : [])]);
}

/** `dated <day>`, or `date unknown` for a date that cannot be read. */
const datedText = (iso: string): string => (day(iso) === UNKNOWN_DATE ? UNKNOWN_DATE : `dated ${day(iso)}`);

const textField = (hit: SearchHit, name: string): string => (typeof hit[name] === "string" ? (hit[name] as string) : "");
/** A line of a quoted passage (`>`), which holds someone else's words. */
const QUOTED_LINE = /^\s*>/u;
/** A text's own words: its quoted lines left out, each a break, so the words on either side do not join into a phrase. */
const ownWords = (text: string): string => text.split("\n").filter((line) => !QUOTED_LINE.test(line)).join("\n\n");

/**
 * A hit checked for every form with `contains`: a candidate when its own text (`body`, quoted lines left out) holds one
 * exactly, or when a post's title does; set aside when the whole body holds only a form's other apostrophe form; else rejected,
 * `only in a quoted passage` when the whole body holds a form exactly (so only its quoted lines do).
 */
function sortHit(raw: SearchHit, q: Query, forms: readonly ClassifiedPhrase[], s: Searched, page: { candidates: Candidate[]; rejected: Rejected[] }): Hit | undefined {
  const { kind } = q;
  const id = typeof raw._id === "string" ? raw._id : raw.objectID;
  const postedMs = Date.parse(textField(raw, "postedAt"));
  if (typeof id !== "string" || !isEntityId(id)) return undefined;
  const hit: Hit = { id, kind, postedMs };
  const body = textField(raw, "body");
  const own = ownWords(body);
  const exact = forms.filter((f) => contains(own, f) === "exact");
  if (!Number.isFinite(postedMs)) {
    // Cannot be placed in time, so it is no candidate; it is counted, since an earlier use among such hits is possible.
    if (exact.length > 0 || (kind === "post" && forms.some((f) => contains(textField(raw, "title"), f) === "exact"))) s.undated += 1;
    return hit;
  }
  if (exact.length > 0) {
    page.candidates.push({ ...hit, forms: exact });
    return hit;
  }
  const titled = kind === "post" ? forms.filter((f) => contains(textField(raw, "title"), f) === "exact") : [];
  if (titled.length > 0) {
    page.candidates.push({ ...hit, forms: titled, inTitle: true });
    return hit;
  }
  const other = forms.findIndex((f) => {
    const found = contains(body, f);
    return found === "with-possessive" || found === "without-possessive";
  });
  if (other >= 0) {
    s.aside[other] += 1;
    return hit;
  }
  const quoted = forms.some((f) => contains(body, f) === "exact");
  page.rejected.push({ ...hit, reason: quoted ? "only in a quoted passage" : "its text does not hold the phrase", counted: q.loose && !quoted });
  return hit;
}

const byDate = (a: Hit, b: Hit): number => (a.postedMs !== b.postedMs ? a.postedMs - b.postedMs : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * The search and the local check over the search pages: the pages a cursor says were read (`pages`; the raw-response cache
 * usually answers them), then the next one while fewer than `want` candidates were found, a query had more and a request may
 * start, up to `SEARCH_PAGES`. A hit already seen (another form's) counts once, as the earliest form's. The first page is
 * mandatory; so is a page read before, since the cursor's place in the candidates depends on it. A later page that fails is
 * `failure` (a `Partial:` line) and the search is left open, so the cursor reads that page next.
 */
async function searchForms(ask: Ask, pages: number, want: number, ctx: CallContext, svc: Services): Promise<Searched> {
  const s: Searched = { candidates: [], rejected: [], aside: ask.forms.map(() => 0), undated: 0, pages: 0, ends: [], more: false, stops: [] };
  const seen = new Set<string>();
  const readTo = new Map<Query, number>();
  let open = queriesOf(ask);
  for (let page = 0; page < SEARCH_PAGES && open.length > 0; page++) {
    const known = page < pages;
    if (page > 0 && !known && s.candidates.length >= want) break;
    if (page > 0 && !known && !ctx.mayStartRequest()) {
      s.stopped = ctx.stopped ?? "request cap";
      break;
    }
    let results: SearchResult[];
    try {
      results = await svc.search(buildSearch(open.map((q) => ({ ...q.spec, page }))), ctx, SEARCH_TASK, "empty");
    } catch (e) {
      // The optional page's failure is a `Partial:` line; the candidates in hand make the page, and the cursor reads it next.
      if (page > 0 && !known) {
        if (e instanceof CallStopped) {
          s.stopped = e.reason;
          break;
        }
        if (isToolError(e)) {
          s.failure = e;
          break;
        }
      }
      throw e;
    }
    const found = { candidates: [] as Candidate[], rejected: [] as Rejected[] };
    const next: Query[] = [];
    results.forEach((r, j) => {
      const q = open[j]!;
      if (r.ended) return;
      for (const raw of r.hits) {
        const postedMs = Date.parse(textField(raw, "postedAt"));
        if (Number.isFinite(postedMs)) readTo.set(q, postedMs);
        const id = typeof raw._id === "string" ? raw._id : raw.objectID;
        if (typeof id === "string" && seen.has(id)) continue;
        const hit = sortHit(raw, q, ask.forms, s, found);
        if (hit !== undefined) seen.add(hit.id);
      }
      if ((page + 1) * (q.spec.hitsPerPage ?? 0) < r.nbHits) next.push(q);
    });
    s.candidates.push(...found.candidates.sort(byDate));
    s.rejected.push(...found.rejected.sort(byDate));
    s.pages = page + 1;
    s.ends.push(s.candidates.length);
    open = next;
  }
  s.more = open.length > 0;
  s.stops = open.flatMap((q) => {
    const ms = readTo.get(q);
    return ms === undefined ? [] : [{ kind: q.kind, ms }];
  });
  return s;
}

// request 1: the hydrate and the visibility check

/** What the hydrate showed of one post or comment that passed the visibility rules. */
interface Doc {
  kind: Kind;
  id: string;
  af: boolean;
  postedAt: string;
  postedMs: number;
  hideAuthor: boolean;
  /** Anonymous, or by an account that is not publicly visible (deleted): the search index can still hold its name. */
  authorHidden: boolean;
  /** A comment edited after it was posted. */
  edited: boolean;
  /** A comment with an edit whose date, or whose posting date, is unreadable. */
  editUnknown?: true;
  /** The candidate line without its verdict: `post "<title>" — <authors> · post_id … · AF · <day>`, or the comment's. */
  line: string;
  /** How the rejected section names it: `"<title>" (post_id …, AF, dated <day>)`, or `comment_id … (AF) by … on …, dated <day>`. */
  ref: string;
}

/** A hydrated alias; a refused or missing hit reads as no document. */
function hydrated(results: AliasResults, alias: string, ctx: CallContext): unknown {
  const r = results.get(alias);
  if (r !== undefined && "error" in r && r.error === "login_only") return undefined;
  return aliasData(results, alias, HYDRATE_TASK, ctx);
}

/**
 * An old-style debate post's page shows its turns in place of its body (PostsPage: `!post.debate`), while a phrase is checked in the post's own body,
 * where the debate editor asked authors to write their first dialogue comment: its candidate line and its reference say so.
 */
const DEBATE_MARK = "old-style debate post (its page shows the debate turns in place of the body checked here)";
/** The same, inside a ruled-out hit's reference, after its id, AF mark and date. */
const DEBATE_REF = "old-style debate post: its page shows the debate turns in place of the body checked";

/** A post shown here is public, listed and not a quick-takes container; with `af_only`, on AF. */
function postDoc(d: RawPostCard, afOnly: boolean): Doc | undefined {
  if (!postListable(d) || (afOnly && !d.af)) return undefined;
  const r = toPostRecord(d);
  const dated = day(r.postedAt) + (r.status.placeholderDate ? `${SEP}${FLAG.PLACEHOLDER_DATE}` : "");
  return {
    kind: "post", id: r.id, af: r.af, postedAt: r.postedAt, postedMs: r.postedMs, hideAuthor: d.hideAuthor, authorHidden: d.hideAuthor || !userPublic(d.user), edited: false,
    line: [`post ${quoted(r.title)} — ${r.authors.map(personText).join(", ")}`, `post_id ${r.id}`, afWord(r.af), dated, ...(r.status.debate ? [DEBATE_MARK] : [])].join(SEP),
    ref: `${quoted(r.title)} (post_id ${r.id}, ${afWord(r.af)}, ${datedText(r.postedAt)}${r.status.debate ? `, ${DEBATE_REF}` : ""})`,
  };
}

/** A comment shown here is public and not a deleted placeholder. */
function commentDoc(d: RawCommentList, afOnly: boolean): Doc | undefined {
  if (!commentPublic(d) || isPlaceholder(d) || (afOnly && !d.af)) return undefined;
  const r = toCommentRecord(d);
  const place = r.place ?? { kind: "hidden post" };
  const where = place.kind === "quick take" && place.reply !== true ? `${SEP}${FLAG.QUICK_TAKE}` : ` ${placeText(place)}`;
  const named = `comment_id ${r.id} (${afWord(r.af)}) by ${personText(r.author)}${where}`;
  return {
    kind: "comment", id: r.id, af: r.af, postedAt: r.postedAt, postedMs: r.postedMs, hideAuthor: d.hideAuthor, authorHidden: d.hideAuthor || !userPublic(d.user), edited: r.edited, ...(r.editUnknown && { editUnknown: true as const }),
    line: `${named}${SEP}${day(r.postedAt)}`, ref: `${named}, ${datedText(r.postedAt)}`,
  };
}

/**
 * Request 1, the hydrate: the documents of `hits` by id, whatever order the forum answered in, each kept only when it passes
 * the visibility rules.
 */
async function hydrate(hits: readonly Hit[], afOnly: boolean, ctx: CallContext, svc: Services): Promise<Map<string, Doc>> {
  const postIds = hits.filter((h) => h.kind === "post").map((h) => h.id);
  const commentIds = [...new Set(hits.filter((h) => h.kind === "comment").map((h) => h.id))];
  const docs = new Map<string, Doc>();
  const ops = firstUseHydrateOps(postIds, commentIds);
  if (ops.length === 0) return docs;
  const results = await svc.gql(ops, ctx, HYDRATE_TASK);
  const wanted = new Set(postIds);
  for (const row of rowsOf<Record<string, unknown>>(hydrated(results, "p", ctx))) {
    if (typeof row._id !== "string" || !wanted.has(row._id)) continue;
    const doc = postDoc(row as unknown as RawPostCard, afOnly);
    if (doc !== undefined) docs.set(doc.id, doc);
  }
  commentIds.forEach((id, i) => {
    const data = hydrated(results, `c${i + 1}`, ctx);
    const row = isRecord(data) ? data.result : undefined;
    if (!isRecord(row) || row._id !== id) return;
    const doc = commentDoc(row as unknown as RawCommentList, afOnly);
    if (doc !== undefined) docs.set(doc.id, doc);
  });
  return docs;
}

// requests 2 and 3 (history lists, as-published texts) and the verdicts

/** One checked candidate's history: the as-published row (when the list showed one) and the visible rows after it, oldest first. */
interface History {
  published?: RevisionRecord;
  /** The as-published list came back full. */
  publishedFull: boolean;
  after: RevisionRecord[];
  /** The list after publication came back full, so it may not reach back to publication. */
  afterFull: boolean;
}

type Verdict =
  | { kind: "snapshot" } | { kind: "published" } | { kind: "edit"; row: RevisionRecord } | { kind: "undetermined" }
  | { kind: "not located" } | { kind: "not available" } | { kind: "no history" } | { kind: "no text" } | { kind: "unchecked" } | { kind: "edited comment" } | { kind: "comment edit undated" } | { kind: "doc undated" }
  | { kind: "title" } | { kind: "not on page" };

/** A candidate of the page that the hydrate kept. */
interface Shown {
  c: Candidate;
  doc: Doc;
  /** Its index among the page's candidates (`listPage` items). */
  at: number;
  /** One of the first `min(limit, 10)` of the page: its history is checked in this call. */
  checked: boolean;
  publicId?: PublicDocId;
  verdict: Verdict;
}

/** An edit whose date the forum sent unreadable is named, but its use cannot be dated, so it is not a verified use. */
const datedEdit = (v: Verdict): v is { kind: "edit"; row: RevisionRecord } => v.kind === "edit" && Number.isFinite(v.row.editedMs);
const verified = (v: Verdict): boolean => v.kind === "snapshot" || v.kind === "published" || datedEdit(v);
/** A re-dated candidate's date is the edit that added the phrase; any other's (an undated edit's too) is its posting date. */
const effectiveMs = (s: Shown): number => (datedEdit(s.verdict) ? s.verdict.row.editedMs : s.doc.postedMs);

function revisionDoc(doc: Doc): RevisionDoc {
  return { kind: "post", id: doc.id, hideAuthor: doc.hideAuthor, postedAt: doc.postedAt, af: doc.af };
}

/**
 * A comment's verdict, with no request: what it held when posted is known only if it was never edited. Comments from before the 2019
 * import exist only as that snapshot.
 */
function commentVerdict(doc: Doc): Verdict {
  if (doc.edited) return { kind: "edited comment" };
  if (doc.editUnknown) return { kind: "comment edit undated" };
  // The cutoff is the end of the import's day (SNAPSHOT_BEFORE_MS, 14 February 00:00 UTC), a day later than C-PRE2019's
  // 13 February on purpose: a comment posted on 13 February, before or while the import ran, may hold only the snapshot,
  // and with no history to check it is not called published.
  return doc.postedMs < SNAPSHOT_BEFORE_MS ? { kind: "snapshot" } : { kind: "published" };
}

/** A list alias's rows and total, or the error the alias carried (the forum's "nothing here" is no rows). */
function listOf(r: AliasResult | undefined): { rows: Record<string, unknown>[]; totalCount: number | null } | ToolError {
  if (r === undefined) return { rows: [], totalCount: null };
  if ("error" in r) return r.error === "not_found" || r.error === "not_public" ? { rows: [], totalCount: null } : new ToolError(r.error, r.message);
  return { rows: rowsOf<Record<string, unknown>>(r.data), totalCount: isRecord(r.data) && typeof r.data.totalCount === "number" ? r.data.totalCount : null };
}

/**
 * The as-published row (`_id version editedAt updateType`) as a revision record of `doc`; `undefined` for an unreadable row. The
 * forum chose it by its own date (saved by publication), so a date this server cannot read does not make it unreadable.
 */
function publishedRow(row: Record<string, unknown> | undefined, doc: Doc): RevisionRecord | undefined {
  if (row === undefined || typeof row._id !== "string" || typeof row.editedAt !== "string") return undefined;
  const raw: RawRevRow = {
    _id: row._id, documentId: doc.id, collectionName: null,
    // The forum's resolver answers `1.0.0` for a revision stored without a version.
    version: typeof row.version === "string" ? row.version : "1.0.0", editedAt: row.editedAt,
    updateType: typeof row.updateType === "string" ? (row.updateType as RawRevRow["updateType"]) : null,
    commitMessage: null, changeMetrics: null, wordCount: 0, userId: null, user: null,
  };
  return toRevisionRecord(raw, revisionDoc(doc));
}

/**
 * The visible rows after publication, oldest first (ties by id), without the as-published row should the two lists share it. The
 * forum lists them newest first; one whose date cannot be read keeps the place it gave it, so the search for the edit that added
 * a phrase still reads it.
 */
function afterRows(rows: readonly Record<string, unknown>[], doc: Doc, published: RevisionRecord | undefined): RevisionRecord[] {
  const records = rows
    .filter((r) => typeof r._id === "string" && r._id !== published?.id && typeof r.editedAt === "string")
    .map((r) => toRevisionRecord(r as unknown as RawRevRow, revisionDoc(doc)));
  return inForumPlaces(records, "old", (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Request 2's answer for the candidate under `key`, or the first error of its two aliases. */
function historyOf(results: AliasResults, key: string, doc: Doc): History | ToolError {
  const pub = listOf(results.get(`pub${key}`));
  if (pub instanceof ToolError) return pub;
  const aft = listOf(results.get(`aft${key}`));
  if (aft instanceof ToolError) return aft;
  const published = publishedRow(pub.rows[0], doc);
  return {
    ...(published !== undefined && { published }),
    publishedFull: !allListed({ rows: pub.rows.length, limit: AS_PUBLISHED_LIMIT, totalCount: pub.totalCount }),
    after: afterRows(aft.rows, doc, published),
    afterFull: !allListed({ rows: aft.rows.length, limit: CONFIG.paging.revisionPage, totalCount: aft.totalCount }),
  };
}

/**
 * The texts of revisions `ids`, each from a visible list of a confirmed post (`owners` maps it to that post): their own
 * pages, read by `revisionTexts` (the `revtext` cache, shared with `get_history`, then one request). A text the forum no longer
 * returns, one of another document, or one with no page is left out; `error` is the first problem, for a `Partial:` line: an
 * alias error beyond "nothing here" as the forum gave it, or the missing page.
 */
async function pageTexts(
  ids: readonly string[], owners: ReadonlyMap<string, string>, task: string, ctx: CallContext, svc: Services,
): Promise<{ texts: Map<string, string>; error?: ToolError }> {
  const wanted = ids.flatMap((id) => {
    const docId = owners.get(id);
    return docId === undefined ? [] : [{ id, source: id, docId }];
  });
  const { texts, error } = await revisionTexts(wanted, { post: true }, task, ctx, svc);
  if (error === undefined) return { texts };
  return { texts, error: error === "no page" ? noPage() : new ToolError(error.error, error.message) };
}

/** What the history check (`checkHistories`) found for the page: verdicts are set on the `Shown` records themselves. */
interface Checked { partials: string[]; stopped?: StopReason }

/**
 * The verdict for one re-dated candidate: the earliest row where one of its forms was found, unless another form's open interval
 * starts before it (that form may have come earlier); else not determined.
 */
function introVerdict(s: Shown, rows: readonly RevisionRecord[], search: Awaited<ReturnType<typeof findIntroduction>>): Verdict {
  const indexOf = (r: RevisionRecord): number => rows.findIndex((x) => x.id === r.id);
  const keys = s.c.forms.map((f) => `${s.c.id}|${f.given}`);
  const found = keys.flatMap((k) => (search.found[k] === undefined ? [] : [indexOf(search.found[k]!)])).filter((i) => i > 0);
  if (found.length === 0) return { kind: "undetermined" };
  const first = Math.min(...found);
  const open = keys.flatMap((k) => (search.between[k] === undefined ? [] : [indexOf(search.between[k]!.from)]));
  return open.some((i) => i < first) ? { kind: "undetermined" } : { kind: "edit", row: rows[first]! };
}

/**
 * The history check for the checked candidates of the page: request 2 (history lists), request 3 (the as-published texts, from
 * those lists only) and up to 2 rounds of `findIntroduction` for the 2 earliest candidates whose phrase a later edit added. A
 * failure of a part leaves its candidates without a verdict and gives one `Partial:` line; a stop before request 2 or 3 leaves
 * every candidate unchecked, one during the rounds leaves the open ones not determined.
 */
async function checkHistories(shown: readonly Shown[], ask: Ask, ctx: CallContext, svc: Services): Promise<Checked> {
  const partials: string[] = [];
  const candidates = shown.filter((s) => s.checked && s.publicId !== undefined);
  for (const s of candidates) {
    if (!Number.isFinite(s.doc.postedMs)) s.verdict = { kind: "doc undated" };
    else if (s.c.inTitle) s.verdict = { kind: "title" };
    else if (s.doc.kind === "comment") s.verdict = commentVerdict(s.doc);
  }
  const checked = candidates.filter((s) => s.doc.kind === "post" && !s.c.inTitle && Number.isFinite(s.doc.postedMs));
  if (checked.length === 0) return { partials };
  // A stop before request 2 or 3 leaves the whole page unchecked; the cursor checks it again.
  const unchecked = (stopped: StopReason): Checked => {
    for (const s of shown) s.verdict = { kind: "unchecked" };
    return { partials, stopped };
  };

  // Request 2: the history lists, only for the candidates the hydrate confirmed.
  const histories = new Map<Shown, History>();
  try {
    const results = await svc.gql(firstUseHistoryOps(checked.map((s, k) => ({ key: String(k), docId: s.publicId!, postedMs: s.doc.postedMs }))), ctx, HISTORY_TASK);
    let failed: ToolError | undefined;
    checked.forEach((s, k) => {
      const h = historyOf(results, String(k), s.doc);
      if (h instanceof ToolError) {
        failed ??= h;
        s.verdict = { kind: "no history" };
      } else {
        histories.set(s, h);
      }
    });
    if (failed !== undefined) partials.push(partialLine(PARTIAL.history, failed));
  } catch (e) {
    if (e instanceof CallStopped) return unchecked(e.reason);
    if (!isToolError(e)) throw e;
    for (const s of checked) s.verdict = { kind: "no history" };
    return { partials: [partialLine(PARTIAL.history, e)] };
  }

  // Request 3: the as-published texts, ids from those lists only.
  const owners = new Map<string, string>();
  for (const [s, h] of histories) for (const r of [...(h.published === undefined ? [] : [h.published]), ...h.after]) owners.set(r.id, s.doc.id);
  const wanted = [...histories.values()].flatMap((h) => (h.published === undefined ? [] : [h.published.id]));
  let texts = new Map<string, string>();
  try {
    const got = await pageTexts(wanted, owners, TEXT_TASK, ctx, svc);
    texts = got.texts;
    if (got.error !== undefined) partials.push(partialLine(PARTIAL.texts, got.error));
  } catch (e) {
    if (e instanceof CallStopped) return unchecked(e.reason);
    if (!isToolError(e)) throw e;
    partials.push(partialLine(PARTIAL.texts, e));
  }

  // The verdicts; a phrase a later edit added is located for the 2 earliest candidates whose list can show it.
  const added: { s: Shown; rows: RevisionRecord[] }[] = [];
  for (const [s, h] of histories) {
    if (h.published === undefined) {
      s.verdict = { kind: h.publishedFull ? "not located" : "not available" };
      continue;
    }
    const text = texts.get(h.published.id);
    if (text === undefined) {
      s.verdict = { kind: "no text" };
      continue;
    }
    if (ask.forms.some((f) => contains(ownWords(text), f) === "exact")) {
      // C-PRE2019: a text posted before the import has only its snapshot's wording, whatever row stands first.
      s.verdict = { kind: h.published.kind === "2019 import snapshot" || s.doc.postedMs < IMPORTED_BEFORE_MS ? "snapshot" : "published" };
      continue;
    }
    // Its only version's page does not hold the phrase, though the forum's search text does.
    if (h.after.length === 0 && !h.afterFull) {
      s.verdict = { kind: "not on page" };
      continue;
    }
    s.verdict = { kind: "undetermined" };
    // With no row after publication, or a list that may not reach back to it, there is nothing to search.
    if (h.after.length > 0 && !h.afterFull && added.length < REDATED_MAX) added.push({ s, rows: [h.published, ...h.after] });
  }
  if (added.length === 0) return { partials };

  const series: IntroSeries[] = added.map(({ s, rows }) => ({ key: s.c.id, rows, phrases: s.c.forms }));
  // The writer's own words: a version that only quotes the phrase does not hold it.
  const fetchTexts = async (ids: readonly string[]): Promise<ReadonlyMap<string, string>> => {
    const got = await pageTexts(ids, owners, PROBE_TASK, ctx, svc);
    if (got.error !== undefined) throw got.error;
    return new Map([...got.texts].map(([id, text]) => [id, ownWords(text)]));
  };
  // A round that fails keeps what the earlier ones found, under a Partial line.
  const searched = await introductionRounds(series, fetchTexts, ctx);
  const { search } = searched;
  let stopped = searched.stopped;
  if (searched.error !== undefined) partials.push(partialLine(PARTIAL.probes, searched.error));
  for (const { s, rows } of added) s.verdict = introVerdict(s, rows, search);
  // An edit is named only once its page holds the phrase: the search takes the newest version to hold it, and may not have read it.
  // A text already read costs nothing; the rest need one request, which a stop or the request cap may refuse.
  const named = added.flatMap(({ s }) => (s.verdict.kind === "edit" ? [{ s, row: s.verdict.row }] : []));
  if (named.length > 0) {
    let texts: ReadonlyMap<string, string> = new Map();
    if (stopped === undefined) {
      try {
        const got = await pageTexts(named.map((n) => n.row.id), owners, PROBE_TASK, ctx, svc);
        texts = got.texts;
        if (got.error !== undefined) partials.push(partialLine(PARTIAL.probes, got.error));
      } catch (e) {
        if (e instanceof CallStopped) stopped = e.reason;
        else if (!isToolError(e)) throw e;
        else partials.push(partialLine(PARTIAL.probes, e));
      }
    }
    for (const { s, row } of named) {
      const text = texts.get(row.id) ?? svc.caches.get<string>("revtext", row.id);
      if (text === undefined) s.verdict = { kind: "undetermined" };
      else if (!s.c.forms.some((f) => contains(ownWords(text), f) === "exact")) s.verdict = { kind: "not on page" };
    }
  }
  return { partials, ...(stopped !== undefined && { stopped }) };
}

// the page

/** One page's inputs: what is asked, where the page starts, the search pages a cursor read, and what its cursors store. */
interface PageInput {
  ask: Ask;
  state?: ListState;
  pages: number;
  echo: CallContext;
  args: Record<string, unknown>;
  effective: Record<string, unknown>;
}

function verdictText(s: Shown): string {
  const v = s.verdict;
  switch (v.kind) {
    case "snapshot": return IN_SNAPSHOT;
    case "published": return AT_PUBLICATION;
    case "edit": {
      const { row } = v;
      return Number.isFinite(row.editedMs)
        ? `added by an edit on ${day(row.editedMs)} (v${oneLine(row.version, VERSION_CAP)}, revision_id ${row.id})`
        : `added after publication by an edit whose date the forum sent unreadable (v${oneLine(row.version, VERSION_CAP)}, revision_id ${row.id})`;
    }
    case "undetermined": {
      const phrases = s.c.forms.map((f) => JSON.stringify(f.given)).join(", ");
      return `added after publication (version not determined; get_history {post: "${s.doc.id}", phrases: [${phrases}]} finds it)`;
    }
    case "not located": return `published version not located in this call; get_history {post: "${s.doc.id}", revision: "original"} reads further`;
    case "not available": return NOT_AVAILABLE;
    case "no history": return NO_HISTORY;
    case "no text": return NO_TEXT;
    case "unchecked": return NOT_YET;
    case "edited comment": return EDITED_COMMENT;
    case "comment edit undated": return EDIT_UNDATED_COMMENT;
    case "doc undated": return DOC_UNDATED;
    case "title": return TITLE_ONLY;
    case "not on page": return NOT_ON_PAGE;
  }
}

const lineOf = (s: Shown): string => `${s.doc.line}${SEP}${verdictText(s)}`;

/** Ordering: effective date, then posting date, then id. */
function byEffective(a: Shown, b: Shown): number {
  // An unreadable date sorts last (compareMs), so the order of the dated ones holds.
  return compareMs(effectiveMs(a), effectiveMs(b), 1) || compareMs(a.doc.postedMs, b.doc.postedMs, 1) || idAsc(a, b);
}
const idAsc = (a: Shown, b: Shown): number => (a.doc.id < b.doc.id ? -1 : a.doc.id > b.doc.id ? 1 : 0);

/** `"<form 1>" (also: "<form 2>", …)`. */
function subjectOf(forms: readonly ClassifiedPhrase[]): string {
  const [first, ...rest] = forms.map((f) => inQuotes(f.given));
  return rest.length === 0 ? first! : `${first} (also: ${rest.join(", ")})`;
}

/** The request echo: the forms (with how a changed one was searched), `include_comments`, `af_only` when on or given, `limit`. */
function requestEcho(x: PageInput): string[] {
  const { ask, echo } = x;
  const forms = ask.forms.map((f) => {
    if (f.mode === "loose") return `${inQuotes(f.given)} (searched loosely)`;
    return f.sent === f.given ? inQuotes(f.given) : `${inQuotes(f.given)} (searched as ${inQuotes(f.sent)})`;
  });
  return [
    `forms [${forms.join(", ")}]`,
    setting(echo, "include_comments", ask.includeComments),
    ...(ask.afOnly || echo.given.has("af_only") ? [setting(echo, "af_only", ask.afOnly)] : []),
    setting(echo, "limit", ask.limit),
  ];
}

/**
 * No candidate, and some hits hold a form only in quoted passages: the form was found, in nobody's own words. `hidden`: some
 * candidates were not publicly visible, so the claim is about the publicly visible hits only.
 */
function quotedOnlyLine(ask: Ask, s: Searched, hidden: boolean): string | undefined {
  const n = s.rejected.filter((r) => r.reason === "only in a quoted passage").length;
  if (n === 0) return undefined;
  const others = ask.forms.length > 1 ? " (or the other forms)" : "";
  return `The forum's search found ${inQuotes(ask.forms[0]!.given)}${others}${ask.afOnly ? " on AF" : ""} only inside quoted passages (${plural(n, "hit")}), ${hidden ? "among the publicly visible hits" : "never in a writer's own words"}.`;
}

/**
 * The empty result: what the forum's search found, which leaves some items out (C-SEARCH); with a form searched loosely, that no
 * hit read holds a form as written. `hidden`: the search did find
 * candidates, but none is publicly visible, so the line says only that no publicly visible one was found.
 */
function emptyLine(ask: Ask, hidden: boolean): string {
  const others = ask.forms.length > 1 ? " (or the other forms)" : "";
  const kinds = `${hidden ? "publicly visible " : ""}${ask.afOnly ? "AF " : ""}${ask.includeComments ? "post or comment" : "post"}`;
  const afHint = ask.afOnly ? ` af_only searched AF ${ask.includeComments ? "posts and comments" : "posts"} only; leave it out to search all of LessWrong.` : "";
  // A form searched loosely did find hits, none holding it as written: the search was not exact, so the line says what was checked.
  if (ask.forms.some((f) => f.mode === "loose")) {
    return `No ${kinds} the forum's search found holds ${inQuotes(ask.forms[0]!.given)}${others} as written. Try other word forms or spellings, such as ASCII ones.${afHint}`;
  }
  return `The forum's search found no ${kinds} using ${inQuotes(ask.forms[0]!.given)}${others}. Phrase search is exact: try other word forms, or hyphenated and spaced spellings.${afHint}`;
}

/**
 * No candidate, while the forum has more hits than the search pages this server reads: the empty text would say too much.
 * `hidden`: some candidates were not publicly visible, so the claim is about the publicly visible hits only.
 */
function noneRead(forms: readonly ClassifiedPhrase[], hidden: boolean, s: Searched): string {
  const others = forms.length > 1 ? " or another of the forms" : "";
  // A hit that holds a form only in a quoted passage does hold the phrase: the line then speaks of a writer's own words.
  const quoted = s.rejected.filter((r) => r.reason === "only in a quoted passage").length;
  const own = quoted > 0 ? ` in a writer's own words (${plural(quoted, "hit")} held it only inside quoted passages)` : "";
  return `None of the ${hidden ? "publicly visible hits among the oldest hits" : "oldest hits"} read holds ${inQuotes(forms[0]!.given)}${others} as an exact phrase${own}.`;
}

/** What went unread before `beforeMs`, the earliest verified use's date: a use there would be earlier. */
function unreadLine(s: Searched, beforeMs: number): string[] {
  const gaps = (["post", "comment"] as const).flatMap((kind) => {
    const dates = s.stops.filter((x) => x.kind === kind && x.ms < beforeMs).map((x) => x.ms);
    return dates.length === 0 ? [] : [`${kind} hits from ${day(Math.min(...dates))} on`];
  });
  return gaps.length === 0 ? [] : [`Not read: ${gaps.join(" and ")}, so an earlier use there is possible.`];
}

/** The hits that hold a form but have an unreadable date: an earlier use among them cannot be ruled out. */
function undatedLine(s: Searched): string[] {
  if (s.undated === 0) return [];
  const which = s.undated === 1 ? "1 hit holds the phrase, but the forum sent an unreadable date for it" : `${fmtInt(s.undated)} hits hold the phrase, but the forum sent unreadable dates for them`;
  return [`Not dated: ${which}, so an earlier use there is possible.`];
}

/** The hits set aside for each form, as one line each. */
function asideLines(ask: Ask, s: Searched): string[] {
  return ask.forms.flatMap((f, i) => (s.aside[i]! > 0 ? [`Not counted (only ${otherForm(f)}): ${plural(s.aside[i]!, "hit")}.`] : []));
}

/** The end of the candidates when only the search pages read hold them: the forum has later hits that this server does not read. */
function pagesRead(ask: Ask): string {
  const comments = ask.includeComments ? ` and ${fmtInt(SEARCH_PAGES * COMMENT_HITS)} comment hits` : "";
  return `first_use reads the oldest ${fmtInt(SEARCH_PAGES * POST_HITS)} post hits${comments} of each form; later uses are not checked`;
}

/**
 * The items after the candidates: the rejected earlier-looking hits (candidates re-dated past the earliest verified one, as
 * `candidate N` of `shown`, the candidates as printed, and the hydrated rejected hits dated before it, oldest first, then the
 * count of the rest), the set-aside counts and the `get_history` pointer. With no verified candidate the bound is the readable
 * date of the newest checked candidate this page shows: a hit dated after every candidate shown is not earlier-looking, whether
 * the others were cut by max_tokens or dropped as hidden.
 * Rejected hits before the bound that were not hydrated (past the cap, hidden or anonymous) are counted, not named.
 */
function afterLines(ask: Ask, s: Searched, shown: readonly Shown[], named: ReadonlyMap<string, { r: Rejected; doc: Doc }>, ev: Shown | undefined): string[] {
  const evMs = ev !== undefined ? effectiveMs(ev) : Math.max(Number.NEGATIVE_INFINITY, ...shown.filter((y) => y.checked && Number.isFinite(y.doc.postedMs)).map((y) => y.doc.postedMs));
  const lines: { ms: number; id: string; text: string }[] = [];
  // A re-dated candidate is one of the candidates this page prints (spec §5): it is named by its number there, whose line holds
  // the title, author, id and the edit. Only a dated edit moves a candidate past the earliest verified use, so that is its reason.
  shown.forEach((x, i) => {
    if (ev !== undefined && x !== ev && x.doc.postedMs < evMs && effectiveMs(x) > evMs) lines.push({ ms: x.doc.postedMs, id: x.doc.id, text: `candidate ${i + 1}: ${REDATED}` });
  });
  const namedIds = new Set<string>();
  for (const { r, doc } of named.values()) {
    if (doc.postedMs >= evMs) continue;
    namedIds.add(r.id);
    lines.push({ ms: doc.postedMs, id: doc.id, text: `${doc.ref}: ${r.reason}` });
  }
  // A hit dated in the search can still have an unreadable date in the forum's record: it sorts last (compareMs).
  lines.sort((a, b) => compareMs(a.ms, b.ms, 1) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  // The hits not named, counted by their reason: one that holds a form only in a quoted passage does hold the phrase.
  const unnamed = s.rejected.filter((r) => !namedIds.has(r.id) && r.postedMs < evMs);
  const quotedOnly = unnamed.filter((r) => r.reason === "only in a quoted passage").length;
  const others = unnamed.length - quotedOnly;
  const rejected = [
    ...lines.map((l) => `  - ${l.text}`),
    ...(quotedOnly > 0 ? [`  - ${plural(quotedOnly, "other hit")} held the phrase only in a quoted passage`] : []),
    ...(others > 0 ? [`  - ${plural(others, "other hit")} matched the search but not the phrase`] : []),
  ];
  return [
    ...(rejected.length > 0 ? ["Earlier-looking hits ruled out:", ...rejected] : []),
    ...asideLines(ask, s),
    ...(ev === undefined ? [] : [readLine(ev)]),
  ];
}

/**
 * Where to read the earliest verified use: a post's version that added the phrase (an edit), its published text, or its oldest
 * kept text (the 2019 import snapshot, which is not the published wording); a comment in its thread.
 */
function readLine(ev: Shown): string {
  if (ev.doc.kind !== "post") return `Read it: get_comments {comment: "${ev.doc.id}"}`;
  const v = ev.verdict;
  if (v.kind === "edit") return `Read the version that added it: get_history {post: "${ev.doc.id}", revision: "${v.row.id}"}`;
  const what = v.kind === "snapshot" ? "the oldest kept text (a February-2019 snapshot)" : "the published text";
  return `Read ${what}: get_history {post: "${ev.doc.id}", revision: "original"}`;
}

const candidateId = (c: Candidate): string => c.id;
const candidateMs = (c: Candidate): number => c.postedMs;

/**
 * The page of candidates from `state` on (`listPage`). A cursor's fingerprint covers the search pages it had read (`pages`);
 * a search page read since only adds candidates after theirs, so the fingerprint is compared over those pages alone: the list
 * reads as changed only when they changed or the last candidate shown is gone. The states after the page's candidates carry the
 * fingerprint of every candidate found, which covers the pages this call read (the pages those cursors store).
 */
function candidatePage(s: Searched, state: ListState | undefined, pages: number, limit: number): ReturnType<typeof listPage<Candidate>> {
  const read = pages >= 1 && pages < s.pages ? s.ends[pages - 1]! : s.candidates.length;
  if (state?.fingerprint === undefined || read === s.candidates.length) return listPage(s.candidates, state, limit, candidateId, candidateMs);
  const { fingerprint: was, ...rest } = state;
  // Without the stored fingerprint, `listPage` gives a note only for a lost last candidate; its count is set here.
  const page = listPage(s.candidates, rest, limit, candidateId, candidateMs);
  const cur = fingerprint(s.candidates.slice(0, read), candidateMs);
  if (page.driftNote === undefined && was.count === cur.count && was.newestMs === cur.newestMs) return page;
  return { ...page, driftNote: driftNote(cur.count - was.count) };
}

/**
 * One page, from the search on, resuming at `x.state`. The page's candidates are hydrated with the earlier-dated rejected hits,
 * the checked ones get their verdicts, and the page shows as many of them (from the first, in candidate order) as fit whole
 * with the lines after them, re-ranked by effective date. The cursor resumes after the last candidate checked and shown, so
 * candidates listed `not checked yet` are checked on the next page; after a stop it repeats this page.
 */
async function pageOf(x: PageInput, maxTokens: number, ctx: CallContext, svc: Services): Promise<ToolOutput> {
  const { ask, state } = x;
  const start = state?.index ?? 0;
  const s = await searchForms(ask, x.pages, start + ask.limit, ctx, svc);
  const page = candidatePage(s, state, x.pages, ask.limit);
  const shown0 = state?.shown ?? 0;
  const first: ListState = state ?? { kind: "list", shown: 0, index: 0 };
  const checkN = Math.min(ask.limit, CHECKED_MAX);

  // Request 1, the hydrate: the page's candidates, then the rejected hits dated before the newest checked one, oldest first.
  const toCheck = page.items.slice(0, checkN);
  const newestChecked = toCheck.length === 0 ? Number.NEGATIVE_INFINITY : Math.max(...toCheck.map((c) => c.postedMs));
  const earlier = s.rejected.filter((r) => !r.counted && r.postedMs < newestChecked).slice(0, REJECTED_HYDRATED);
  const docs = page.items.length === 0 ? new Map<string, Doc>() : await hydrate([...page.items, ...earlier], ask.afOnly, ctx, svc);
  const kept: Shown[] = page.items.flatMap((c, at) => {
    const doc = docs.get(c.id);
    if (doc === undefined) return [];
    const checked = at < checkN;
    // A candidate the hydrate kept is confirmed public; only its history is read.
    return [{ c, doc, at, checked, ...(checked && { publicId: ctx.confirmPublic("doc", doc.id) }), verdict: { kind: "unchecked" } as Verdict }];
  });
  if (kept.length < page.items.length) svc.log.debug("first_use candidates dropped by the hydrate", { dropped: page.items.length - kept.length });
  const named = new Map<string, { r: Rejected; doc: Doc }>();
  for (const r of earlier) {
    const doc = docs.get(r.id);
    // An anonymous hit (or one by a deleted account) is counted, never named: one ruled out for the phrase most likely matched
    // on its author's name.
    if (doc !== undefined && !doc.authorHidden) named.set(r.id, { r, doc });
  }

  const checkedParts = await checkHistories(kept, ask, ctx, svc);
  // A search stopped before its next page, or history checks stopped: either way the page says so, and its cursor repeats it.
  const stopped = s.stopped ?? checkedParts.stopped;
  const partials = [...(s.failure === undefined ? [] : [partialLine(PARTIAL.search, s.failure)]), ...checkedParts.partials];
  const notesFor = (shown: readonly Shown[]): string[] => [
    CAVEAT["C-SEARCH"],
    ...(shown.some((y) => y.verdict.kind === "snapshot") ? [CAVEAT["C-PRE2019"]] : []),
    ...(page.driftNote === undefined ? [] : [page.driftNote]),
  ];
  // A cursor stores the search pages that its state's place and fingerprint cover: the pages this call read for a state after
  // one of its candidates, the incoming cursor's for this page's own start (a stop repeats the page as it began).
  const cursorAt = (at: ListState, pages: number): string => mint(svc, "first_use", x.args, x.effective, { streams: [at], current: 0, data: { pages } });
  // A later search page may still add candidates: the list goes on past its end, so its length is no bound yet.
  const searchGoesOn = s.more && s.pages < SEARCH_PAGES;
  /** The footer after `resume` of the page's candidates: the next ones, the end of the list, or the end of what the search reads. */
  const footerAfter = (resume: number): Footer => {
    if (resume >= page.items.length && page.ended && !searchGoesOn) return s.more ? { kind: "reachable", reason: pagesRead(ask) } : { kind: "end" };
    const from = shown0 + resume + 1;
    const to = searchGoesOn ? from + ask.limit - 1 : Math.min(from + ask.limit - 1, s.candidates.length);
    const cursor = resume === 0 ? cursorAt(first, x.pages) : cursorAt(page.after[resume - 1] as ListState, s.pages);
    return { kind: "more", tool: "first_use", cursor, next: nextText("candidates", from, Math.max(from, to)) };
  };

  // Nothing kept on this page: the empty result on a first page that ends the list, else the scan line of a list that goes on.
  if (kept.length === 0) {
    const goesOn = !page.ended || searchGoesOn;
    // The search found candidates, none of them publicly visible: each empty line then speaks of the publicly visible hits only.
    const hidden = page.items.length > 0;
    const head = [
      ...partials,
      ...(goesOn && page.items.length > 0 ? [emptyText({ kind: "scan", checked: page.items.length })] : []),
      ...(!goesOn && shown0 === 0 ? [s.more ? noneRead(ask.forms, hidden, s) : quotedOnlyLine(ask, s, hidden) ?? emptyLine(ask, hidden)] : []),
      ...undatedLine(s),
      ...asideLines(ask, s),
    ];
    return reply(
      { tool: "first_use", subject: subjectOf(ask.forms), request: requestEcho(x), notes: notesFor([]), head, items: [] },
      maxTokens, svc, () => (stopped !== undefined ? { kind: "stopped", why: stopped, tool: "first_use", cursor: cursorAt(first, x.pages) } : footerAfter(page.items.length)),
    );
  }

  /** The page with the first `k` kept candidates (in candidate order), re-ranked by effective date, and the lines after them. */
  const specFor = (k: number): { spec: PageSpec; footer: () => Footer } => {
    const shown = kept.slice(0, k).sort(byEffective);
    const ev = shown.find((y) => verified(y.verdict));
    const checkedCount = shown.filter((y) => !NOT_CHECKED.has(y.verdict.kind)).length;
    // A continuation's candidates are later search hits (page by page): its earliest verified use is that page's only. On a
    // first page whose list goes on (candidates past it, or ones on it left unchecked), a later check can still find an earlier
    // use, so the line says "so far"; so does a page that stopped early, whose cursor runs its checks again.
    const goesOn = stopped !== undefined || k < kept.length || !page.ended || searchGoesOn || kept.some((y) => !y.checked);
    const earliest = shown0 > 0 ? "Earliest verified on this page" : goesOn ? "Earliest verified so far" : "Earliest verified";
    const head = [
      ...partials,
      // A page stopped before its checks names no earliest use.
      ...(ev !== undefined ? [`${earliest}: ${lineOf(ev)}`, ...unreadLine(s, effectiveMs(ev))] : shown.every((y) => y.verdict.kind === "unchecked") ? [] : [NONE_VERIFIED]),
      ...undatedLine(s),
      `Candidates (by effective date; ${fmtInt(checkedCount)} checked):`,
    ];
    const items: PageItem[] = [
      ...shown.map((y, i) => ({ text: `  ${i + 1}. ${lineOf(y)}` })),
      ...afterLines(ask, s, shown, named, ev).map((text) => ({ text })),
    ];
    // The list items this page accounts for: through its last candidate shown, the dropped ones after it included at the end.
    const through = k < kept.length ? kept[k - 1]!.at + 1 : page.items.length;
    // The cursor resumes at the first candidate not shown or not checked, so `not checked yet` ones are checked next.
    const firstUnchecked = kept.find((y) => !y.checked)?.at ?? page.items.length;
    const resume = Math.min(k < kept.length ? kept[k]!.at : page.items.length, firstUnchecked);
    const footer = (): Footer => (stopped !== undefined ? { kind: "stopped", why: stopped, tool: "first_use", cursor: cursorAt(first, x.pages) } : footerAfter(resume));
    const spec: PageSpec = {
      tool: "first_use", subject: subjectOf(ask.forms), request: requestEcho(x), position: positionText("candidates", shown0 + 1, shown0 + through),
      oneItem: shown0 === 0 && s.candidates.length === 1 && k === 1, notes: notesFor(shown), head, items,
    };
    return { spec, footer };
  };

  // As many candidates as fit whole with the lines after them; the first always goes on the page.
  let k = kept.length;
  while (k > 1 && !fitsWhole(specFor(k).spec, maxTokens)) k -= 1;
  const { spec, footer } = specFor(k);
  return reply(spec, maxTokens, svc, footer);
}

// first page and continuation

/** The effective values a cursor compares: the forms as classified (each once), the flags and the limit. */
function firstUseEffective(forms: readonly ClassifiedPhrase[] | undefined, p: FirstUseParams): Record<string, unknown> {
  return { forms: forms?.map((f) => f.given), include_comments: p.include_comments, af_only: p.af_only, limit: p.limit };
}

async function firstPage(p: FirstUseParams, ctx: CallContext, svc: Services): Promise<ToolOutput> {
  if (p.forms === undefined) throw internalError("first_use", "no forms");
  const forms = formsOf(p.forms);
  const args = givenArgs(p, ctx);
  const ask: Ask = { forms, includeComments: p.include_comments, afOnly: p.af_only, limit: p.limit };
  return pageOf({ ask, pages: 1, echo: ctx, args, effective: firstUseEffective(forms, p) }, p.max_tokens, ctx, svc);
}

async function continuation(entry: CursorEntry, p: FirstUseParams, ctx: CallContext, svc: Services): Promise<ToolOutput> {
  // Forms given again are classified first, then compared as the cursor stored them.
  checkContinuation(entry, firstUseEffective(ctx.given.has("forms") && p.forms !== undefined ? formsOf(p.forms) : undefined, p), ctx);
  const stored = entry.effective as { forms: string[]; include_comments: boolean; af_only: boolean; limit: number };
  const state = entry.state.streams[entry.state.current];
  if (state === undefined || state.kind !== "list") throw internalError("first_use", "a cursor without a list state");
  const pages = isRecord(entry.state.data) && typeof entry.state.data.pages === "number" ? entry.state.data.pages : 1;
  const ask: Ask = { forms: formsOf(stored.forms), includeComments: stored.include_comments, afOnly: stored.af_only, limit: stored.limit };
  return pageOf(
    {
      ask, state, pages,
      ...resumedFrom(entry, ctx),
    },
    p.max_tokens, ctx, svc,
  );
}

// the tool

const schema = z.strictObject({
  forms: P.forms().optional(),
  include_comments: P.flag("include_comments"),
  af_only: P.flag("af_only"),
  limit: P.limit(),
  cursor: P.cursor().optional(),
  max_tokens: P.maxTokens(),
});

export const tool: ToolDef<FirstUseParams> = {
  name: "first_use",
  title: TITLE,
  description: `${DESCRIPTION_QUOTE}\n\n${FORUM_TEXT}`,
  schema,
  required: ["forms"],
  run(p, ctx, svc) {
    const entry = openContinuation("first_use", p.cursor, svc);
    return entry === undefined ? firstPage(p, ctx, svc) : continuation(entry, p, ctx, svc);
  },
};

// Layer 2. The `list_comments` tool: comments across the site or by one person, newest or oldest first, best first, or
// quick takes. Before any request the dates and the window rule of site-wide `top` and quick takes are checked; `user` is then
// resolved (at most one request, which is also its visibility check). Four modes, the first that applies wins: quick takes
// (`topShortform` as a light set of at most 2,000 rows), a person's `top` (`allRecentComments` by `new` as a light set), site-wide
// `top` (`allRecentComments` by raw offset up to 2000, in the forum's order, never re-sorted) and the date lists `new`/`old`
// (`allRecentComments` by keyset on `postedAt`). A light set is read once, cached, filtered and ordered here and paged as a
// `list`; only the page shown is hydrated by id, refilled from the next rows when a hydrated row is dropped. With `af_only`, the offset and keyset lists are scanned as light rows (500
// per page, at most 3 pages) and only the kept ids are hydrated; a dropped hydrated row is not refilled, and the page counts the hidden ones. Every row the forum answers is re-checked here (trust but
// verify): visibility, deleted placeholders, debate turns, the anonymity rule and every requested filter; only the
// number dropped is debug-logged. No other list view is used. People print once per page (spec §4); under `user` the person's own
// comments print no author (spec §5), since the Request line names them with ids.
import { z } from "zod";
import { CONFIG } from "../config";
import { parentOf, placeOf, toCommentRecord } from "../domain/comments";
import { recheckComment, type CommentFilters } from "../domain/filters";
import { commentPublic } from "../domain/visibility";
import { CallStopped, internalError, isForumFailure } from "../errors";
import { allRecentCommentsOp, topShortformOp, type AllRecentTerms } from "../forum/templates/list_comments";
import { commentsByIdsOps } from "../forum/templates/shared";
import { parseRef } from "../ids/parse";
import { echoOf, resolve } from "../ids/resolve";
import {
  collect, compareLocal, lightScan, listPage, scanThenKeep, stateAfter, type Collected, type KeysetSource, type OffsetSource,
  type PagedSource, type RawPage,
} from "../paging/pager";
import { FORUM_TEXT, P } from "../params/vocabulary";
import { CAVEAT, DEPTH_HINT, emptyText, fmtInt, partialLine, SHORT_PAGE_NOTE } from "../render/messages";
import { renderPage } from "../render/layout";
import { namedItems } from "../render/names";
import { commentBlock, commentBlockNamed, personText, type CommentOpts } from "../render/records";
import { effectiveDate, isoMs, parseRange, requireWindow, toViewTerms } from "../text/dates";
import type {
  CallContext, Consumed, CursorEntry, PageSpec, CursorState, DateRange, Footer, GqlOp, PageItem, RawCommentLight, RawCommentList, Resolved,
  Services, StopReason, StreamState, ToolDef, ToolOutput,
} from "../types";
import {
  checkContinuation, dateEchoes, givenArgs, isRecord, mint, nextText, openContinuation, periodText, positionText, reply,
  requestNames, resumedFrom, rowsOf, setting, CUT_ITEM_CHANGED, cutTail, resumesCut,
} from "./common";
import { aliasData } from "./loaders";
import { inQuotes } from "../text/format";

export type ListCommentsParams = {
  user?: string; date_from?: string; date_to?: string; af_only: boolean; quick_takes_only: boolean; min_karma?: number;
  sort: "new" | "old" | "top"; limit: number; cursor?: string; max_tokens: number;
};

type Sort = ListCommentsParams["sort"];

const TITLE = "What has X been commenting on? What is being said lately?";
/** The tool description, verbatim. */
const DESCRIPTION_QUOTE = `List comments across the site or by one person: what someone has been commenting on, the latest comments site-wide, or quick takes. limit counts comments. Filters: user, date_from/date_to (posting date), af_only, quick_takes_only (top-level quick takes, i.e. shortform posts, only), min_karma. sort: new (default), old, top (karma). Without user, sort top and quick_takes_only each need both date_from and date_to, at most 31 days apart (e.g. date_from "2024-03-01", date_to "2024-03-31"). Dates are UTC; date_to includes the whole day, month or year it names. Quick takes, and a person's comments by top, are ranked over at most 2,000 matching comments, counted before af_only and min_karma (narrow the dates beyond that). Comments whose post hides their karma are left out of sort top and min_karma. Each comment shows where it is (its post with post_id and AF status, its wiki page, or "quick take" ("in a quick take" for a reply)), who it replies to (name and ids; no text), date, karma and votes, agreement, reactions, flags, AF karma or "LW only", its ids and its text (cut at about 1,500 tokens; get_comments comment=<comment_id> shows it whole in its thread). Not listed: comment placeholders and the turns of old-style debates. With af_only, a page can hold fewer comments than limit; it then says how many of the AF comments it read are hidden from logged-out visitors. For one post's discussion use get_comments. Paging: new and old go back without limit (site-wide lists filtered by nothing but af_only stop after 500 comments). For sort top, this server reads up to about the 2,000th result in this order, and rankings can shift between pages as votes arrive.`;

const LIST_TASK = "listing comments";
const SCAN_TASK = "scanning comments";
const HYDRATE_TASK = "reading the comments shown";
/** The aliases of a list page, of the `af_only` scan, of a person's light set, of the quick-take set and of the hydrate (`h1`, …). */
const ALIAS = { list: "l", siteTop: "t", scan: "af", person: "pl", quick: "q", hydrate: "h" } as const;
const UNIT = "items";
/** The one suggestion of a person's empty list with a date range. */
const SUGGEST_NO_DATES = "try without the date range";
/** `lightScan`'s `overCap` (`tooBroad(why, how)`): the two halves of the refusal, which `tooBroad` prints as `<why>. <how>.` */
const NARROW = "Narrow with date_from/date_to";
const OVER_CAP = {
  quick: { why: `${fmtInt(CONFIG.paging.lightScanCap)} or more quick takes match, counted before af_only and min_karma`, how: NARROW },
  person: { why: `More than ${fmtInt(CONFIG.paging.lightScanCap)} comments match, counted before af_only and min_karma`, how: NARROW },
} as const;

const postedMs = (r: { postedAt: string }): number => Date.parse(r.postedAt);
const idOf = (r: { _id: string }): string => r._id;

// what one call asks for, and the checks before any request

/** One list as asked: the call's parameters on a first page, the cursor's on a continuation. */
interface Ask {
  user?: string; dateFrom?: string; dateTo?: string;
  afOnly: boolean; quickTakesOnly: boolean; minKarma?: number; sort: Sort; limit: number;
}

const askOf = (p: ListCommentsParams): Ask => ({
  user: p.user, dateFrom: p.date_from, dateTo: p.date_to, afOnly: p.af_only, quickTakesOnly: p.quick_takes_only,
  minKarma: p.min_karma, sort: p.sort, limit: p.limit,
});

/**
 * The depth guard: true exactly for a `new`/`old` list with no person, no dates, no karma floor and not quick takes. `af_only`
 * does not narrow. A site-wide list in date order that nothing narrows ends after 500 comments.
 */
export function depthGuarded(
  p: Pick<ListCommentsParams, "user" | "date_from" | "date_to" | "min_karma" | "quick_takes_only" | "sort">,
): boolean {
  return (p.sort === "new" || p.sort === "old") && p.user === undefined && p.date_from === undefined && p.date_to === undefined
    && p.min_karma === undefined && !p.quick_takes_only;
}

/**
 * The effective values a cursor compares: defaults applied, `user` as the id it resolved to, dates as the identity of
 * the period they name (never clamped, so a repeated `date_to: "2026"` still matches after the clock moves). Absent values are
 * `undefined`. `get_user`'s hand-off stores the same keys.
 */
export function listCommentsEffective(p: ListCommentsParams, ids: { userId?: string }): Record<string, unknown> {
  return {
    user: ids.userId, date_from: effectiveDate(p.date_from, "from"), date_to: effectiveDate(p.date_to, "to"), af_only: p.af_only,
    quick_takes_only: p.quick_takes_only, min_karma: p.min_karma, sort: p.sort, limit: p.limit,
  };
}

/**
 * The period, and the date window rule before any request: site-wide `top` and quick takes (no `user`) need both dates, at most
 * 31 days apart. The tool phrase names the case, so the message does not say that every `list_comments` needs dates.
 */
function rangeOf(ask: Ask, now: number): DateRange {
  const range = parseRange(ask.dateFrom, ask.dateTo, now);
  if (ask.user === undefined && (ask.sort === "top" || ask.quickTakesOnly)) {
    const phrase = ask.quickTakesOnly ? "list_comments with quick_takes_only and no user" : "list_comments with sort top and no user";
    requireWindow(range, CONFIG.paging.windowDaysMax, phrase);
  }
  return range;
}

async function userOf(user: string | undefined, ctx: CallContext, svc: Services): Promise<Resolved | undefined> {
  return user === undefined ? undefined : resolve(parseRef("user", user, ["user"]), "user", ctx, svc);
}

// the plan: mode, filters and the re-checks

/** How the list is read, chosen by `modeOf`: the first case that applies wins. */
type Mode = "quick" | "personTop" | "siteTop" | "dated";

interface Plan {
  ask: Ask;
  range: DateRange;
  user?: Resolved;
  mode: Mode;
  /** `minimumKarma` is sent only from 1 up; a floor of 0 or below is checked here alone. */
  minimumKarma?: number;
  /** A person's comments (or quick takes, with `user`): a bounded selector, whose first raw page carries `enableTotal`. */
  bounded: boolean;
  /** The depth guard of a site-wide `new`/`old` list. */
  depthGuard: boolean;
  /** Under `top` or `min_karma`: a comment whose karma is hidden is left out (C-HIDDEN-KARMA-ORDER). */
  karmaOrder: boolean;
  check: CommentFilters;
}

function modeOf(ask: Ask): Mode {
  if (ask.quickTakesOnly) return "quick";
  if (ask.sort === "top") return ask.user === undefined ? "siteTop" : "personTop";
  return "dated";
}

function planOf(ask: Ask, range: DateRange, user: Resolved | undefined): Plan {
  const { minKarma } = ask;
  return {
    ask, range, ...(user !== undefined && { user }), mode: modeOf(ask),
    ...(minKarma !== undefined && minKarma >= 1 && { minimumKarma: minKarma }),
    bounded: user !== undefined,
    depthGuard: depthGuarded({
      user: ask.user, date_from: ask.dateFrom, date_to: ask.dateTo, min_karma: minKarma, quick_takes_only: ask.quickTakesOnly, sort: ask.sort,
    }),
    karmaOrder: ask.sort === "top" || minKarma !== undefined,
    check: { af: ask.afOnly, range, minKarma, authorId: user?.id, topLevel: ask.quickTakesOnly },
  };
}

/** A light row passes the filters that can be told from its fields (`af_only`, the period, `min_karma`, the person). */
function lightKeeps(plan: Plan, row: RawCommentLight): boolean {
  if (plan.karmaOrder && (row.hideKarma || row.baseScore === null)) return false;
  return recheckComment(row, plan.check);
}

/**
 * A full row passes the rules and every requested filter. Dropped in this order: not public, deleted
 * (placeholders are not listed), a debate turn, the anonymity rule, hidden karma where karma orders or filters, the
 * re-check of what the forum was asked.
 */
function shows(plan: Plan, row: RawCommentList): boolean {
  if (!commentPublic(row)) return false;
  if (row.deleted || row.debateResponse === true) return false;
  if (plan.user !== undefined && row.hideAuthor) return false;
  if (plan.karmaOrder && (row.hideKarma || row.baseScore === null)) return false;
  return recheckComment(row, plan.check);
}

// one page of the list, however it is read

/** What every mode yields for the page: its printable rows, and the states that continue the list. */
interface Listing {
  rows: RawCommentList[];
  /** The state this page started from. */
  first: StreamState;
  /** The state right after the first `n` rows, for `n` below `rows.length`. */
  stateAt(n: number): StreamState;
  /** The state after every row; undefined once the list has ended. */
  resume?: StreamState;
  /** The `End of reachable results` reason when a limit ended the list (C-DEPTH, the depth guard). */
  endLine?: string;
  stopped?: StopReason;
  /** Offset streams and karma-ordered light sets can shift between pages as votes arrive (C-DRIFT). */
  drift: boolean;
  checked: number;
  /** A head line about this page of the list: the short-page note, or a light set's drift note. */
  note?: string;
  /**
   * The `af_only` scan's comments that logged-out visitors cannot see: `hidden[i]` and `at[k]` are indexes in the rows it read
   * (`at[k]` is the kth row printed).
   */
  hidden?: { hidden: number[]; at: number[] };
  /** A refill the forum failed (a light set's hydrate, a stream's or the `af_only` scan's raw page): the `Partial:` line, printed only when the page shows every row it read. */
  partial?: string;
  /**
   * A light set's rows left from `state` (one of this page's states) on, in the set as read now: the `next:` range ends there
   * (it still starts after the comments shown when rows ahead of them have left the set). Undefined for the streamed modes.
   */
  leftFrom?: (state: StreamState) => number;
}

/** `state` counting `shown` comments shown: a hydrated row can be dropped after the list counted it. */
const withShown = (state: StreamState, shown: number): StreamState => ({ ...state, shown });

/** The documents of `ids` in one by-id request (an explicit limit), by id; none for no ids. */
async function hydrate(ids: readonly string[], ctx: CallContext, svc: Services): Promise<Map<string, RawCommentList>> {
  const docs = new Map<string, RawCommentList>();
  const ops = commentsByIdsOps(ALIAS.hydrate, ids, "...COMMENT_LIST");
  if (ops.length === 0) return docs;
  const results = await svc.gql(ops, ctx, HYDRATE_TASK);
  for (const o of ops) {
    for (const doc of rowsOf<RawCommentList>(aliasData(results, o.alias, HYDRATE_TASK, ctx))) {
      if (typeof doc._id === "string") docs.set(doc._id, doc);
    }
  }
  return docs;
}

/** Hydrates `ids` and keeps, in their order, the rows that pass `shows`; `at[k]` is the index in `ids` of the kth row kept. */
async function shownRows(
  plan: Plan, ids: readonly string[], ctx: CallContext, svc: Services,
): Promise<{ rows: RawCommentList[]; at: number[]; hidden: number[] }> {
  const docs = await hydrate(ids, ctx, svc);
  const rows: RawCommentList[] = [];
  const at: number[] = [];
  /** The indexes in `ids` of the comments logged-out visitors can't see (an anonymous one under `user` is not one: it would say who wrote it). */
  const hidden: number[] = [];
  ids.forEach((id, j) => {
    const doc = docs.get(id);
    if (doc !== undefined && shows(plan, doc)) {
      rows.push(doc);
      at.push(j);
    } else if (doc === undefined || (!(plan.user !== undefined && doc.hideAuthor) && !commentPublic(doc))) {
      hidden.push(j);
    }
  });
  if (rows.length < ids.length) svc.log.debug("list_comments rows dropped by the re-checks", { dropped: ids.length - rows.length });
  return { rows, at, hidden };
}

// ----- the date lists and site-wide top: raw pages, by keyset or by offset

/** The terms of one raw page: the plan's, with the window (or the whole period) as `after`/`before`. */
function termsOf(plan: Plan, bounds: { after?: number; before?: number }): AllRecentTerms {
  return {
    ...(plan.user !== undefined && { userId: plan.user.id }), sortBy: plan.ask.sort,
    ...(bounds.after !== undefined && { after: isoMs(bounds.after) }), ...(bounds.before !== undefined && { before: isoMs(bounds.before) }),
    ...(plan.minimumKarma !== undefined && { minimumKarma: plan.minimumKarma }),
  };
}

/**
 * The paged source of `plan` over full rows or, for the `af_only` scan, light rows. A raw page is `size` rows: `rawCount` is
 * the limit sent, never the rows returned, and `totalCount` comes only from a page sent with `enableTotal`, which a bounded
 * selector's first raw page carries.
 */
function sourceOf<T extends { _id: string; postedAt: string }>(plan: Plan, fields: "list" | "light", svc: Services): PagedSource<T> {
  const alias = fields === "light" ? ALIAS.scan : plan.mode === "siteTop" ? ALIAS.siteTop : ALIAS.list;
  const task = fields === "light" ? SCAN_TASK : LIST_TASK;
  const read = async (terms: AllRecentTerms, offset: number, size: number, first: boolean, ctx: CallContext): Promise<RawPage<T>> => {
    const total = plan.bounded && first;
    const page = { limit: size, ...(offset > 0 && { offset }), ...(total && { enableTotal: true as const }) };
    const data = aliasData(await svc.gql([allRecentCommentsOp(alias, terms, page, fields)], ctx, task), alias, task, ctx);
    const totalCount = total && isRecord(data) && typeof data.totalCount === "number" ? data.totalCount : undefined;
    return { rows: rowsOf<T>(data), rawCount: size, ...(totalCount !== undefined && { totalCount }) };
  };
  // Every list_comments call accepts date_from/date_to and sort new/old, so the C-DEPTH hint may name them (in date order, the dates alone).
  if (plan.mode === "siteTop") {
    const source: OffsetSource<T> = {
      kind: "offset", bounded: false, idOf, endHint: DEPTH_HINT.dates,
      fetch: (offset, size, first, ctx) => read(termsOf(plan, { after: plan.range.start, before: plan.range.endExclusive }), offset, size, first, ctx),
    };
    return source;
  }
  const source: KeysetSource<T> = {
    kind: "keyset", dir: plan.ask.sort === "old" ? "old" : "new", bounded: plan.bounded, range: plan.range, depthGuard: plan.depthGuard,
    endHint: DEPTH_HINT.datesOnly, idOf, timeOf: postedMs,
    fetch: (window, offset, size, first, ctx) => read(termsOf(plan, window), offset, size, first, ctx),
  };
  return source;
}

/** What a `Collected` run says about the page, over the rows that were printed. */
function listingOf<T>(c: Collected<T>, rows: RawCommentList[], at: readonly number[]): Listing {
  const shown0 = c.first.shown;
  // The pager counts the items it kept; a hydrated row can be dropped after that, so the states count the rows printed.
  const stateAt = (n: number): StreamState => (n === 0 ? c.first : withShown(stateAfter(c, at[n - 1]! + 1)!, shown0 + n));
  const resume = c.ended ? undefined : stateAfter(c, c.items.length);
  return {
    rows, first: c.first, stateAt, ...(resume !== undefined && { resume: withShown(resume, shown0 + rows.length) }),
    ...(c.endLine !== undefined && { endLine: c.endLine }), ...(c.stopped !== undefined && { stopped: c.stopped }), drift: c.drift,
    // A stopped page's footer says why it is short, so the neutral note is left out; the filter's kept-count note stays.
    checked: c.checked, ...(c.note !== undefined && !c.ended && rows.length > 0 && !(c.stopped !== undefined && c.note === SHORT_PAGE_NOTE) && { note: c.note }),
    // A refill the forum failed ends the page with the rows already read (the pager gives it no note); the cursor reads that raw page again.
    ...(c.failed !== undefined && { partial: partialLine(`comments after ${fmtInt(shown0 + rows.length)}`, c.failed) }),
  };
}

/** A page of a list the forum orders, read as full rows: keyset or offset, refilled within the request cap. */
async function streamListing(plan: Plan, start: StreamState | undefined, ctx: CallContext, svc: Services): Promise<Listing> {
  const col = await collect(sourceOf<RawCommentList>(plan, "list", svc), start, plan.ask.limit, (row) => shows(plan, row), ctx, { keepOn: isForumFailure });
  const dropped = col.checked - col.kept;
  if (dropped > 0) svc.log.debug("list_comments rows dropped by the re-checks", { dropped });
  return listingOf(col, col.items, col.items.map((_, i) => i));
}

/** Scan, then hydrate: light rows in raw pages of 500, at most 3, keep `af`; only the kept ids are fetched in full. */
async function scanListing(plan: Plan, start: StreamState | undefined, ctx: CallContext, svc: Services): Promise<Listing> {
  const col = await scanThenKeep(sourceOf<RawCommentLight>(plan, "light", svc), start, plan.ask.limit, (row) => lightKeeps(plan, row), ctx, {
    filterName: "af_only", unit: "comments", keepOn: isForumFailure,
  });
  const dropped = col.checked - col.kept;
  if (dropped > 0) svc.log.debug("list_comments rows dropped by the re-checks", { dropped });
  const { rows, at, hidden } = await shownRows(plan, col.items.map(idOf), ctx, svc);
  // Sean's decision: the scan is not refilled; the page says instead how many of the comments it read are hidden. A page cut
  // after its nth row resumes after that row, so it counts only the hidden comments before it: the next page reads the rest.
  // Under `user`, the count of comments checked would include the person's anonymous comments (the light rows drop them only
  // after they are counted): say only that the page is short.
  const said = plan.user !== undefined && col.note !== undefined ? { ...col, note: SHORT_PAGE_NOTE } : col;
  return { ...listingOf(said, rows, at), ...(hidden.length > 0 && { hidden: { hidden, at } }) };
}

// ----- the light sets: quick takes and a person's top

/**
 * The op of the whole set as light rows (one raw page of at most 2,000): quick takes by `topShortform`, a person's comments by
 * `allRecentComments` in date order (ranked here). Dates are `bounds`; `min_karma` is checked here, so the set is the same for
 * every filter and order over these terms.
 */
function lightSetOp(plan: Plan, bounds: { after?: string; before?: string }, offset?: number): GqlOp {
  const page = {
    limit: CONFIG.paging.lightScanCap, ...(offset !== undefined && offset > 0 && { offset }),
    ...(plan.user !== undefined && { enableTotal: true as const }),
  };
  const userId = plan.user?.id;
  if (plan.mode === "quick") return topShortformOp(ALIAS.quick, { ...(userId !== undefined && { userId }), ...bounds }, page);
  return allRecentCommentsOp(ALIAS.person, { userId, sortBy: "new", ...bounds }, page, "light");
}

/**
 * The light set (the `scan` cache, key `<template>:<text of the first raw page>`), or one request of at most 2,000 rows: a full
 * raw page is `too_broad`. A `date_to` clamped to now is keyed by the end of its period, not the clamped instant that
 * moves with the clock: the key names the period asked for, as the cursor's effective values do, so a continuation reads the set
 * fetched once. The cached rows are as the forum sent them; filters and order are applied on every call.
 */
async function loadLightSet(plan: Plan, ctx: CallContext, svc: Services): Promise<RawCommentLight[]> {
  const sent = toViewTerms(plan.range);
  const keyed = plan.range.clampedTo === undefined
    ? sent
    : { ...sent, before: isoMs(Date.parse(effectiveDate(plan.ask.dateTo, "to")!) + 1) };
  const keyOp = lightSetOp(plan, keyed);
  const key = `${keyOp.template}:${keyOp.text}`;
  const cached = svc.caches.get<RawCommentLight[]>("scan", key);
  if (cached !== undefined) return cached;
  const { rows } = await lightScan<RawCommentLight>(
    async (offset) => {
      const o = lightSetOp(plan, sent, offset);
      const data = aliasData(await svc.gql([o], ctx, SCAN_TASK), o.alias, SCAN_TASK, ctx);
      const totalCount = plan.bounded && isRecord(data) && typeof data.totalCount === "number" ? data.totalCount : undefined;
      return { rows: rowsOf<RawCommentLight>(data), rawCount: CONFIG.paging.lightScanCap, ...(totalCount !== undefined && { totalCount }) };
    },
    { overCap: plan.mode === "quick" ? OVER_CAP.quick : OVER_CAP.person },
  );
  svc.caches.set("scan", key, rows);
  return rows;
}

/** `new` by `postedAt` descending, `old` ascending, `top` by `baseScore` descending; ties newer first, then `_id` descending. */
function setOrder(sort: Sort): (a: RawCommentLight, b: RawCommentLight) => number {
  switch (sort) {
    case "top": return compareLocal<RawCommentLight>((r) => r.baseScore, postedMs, idOf);
    case "old": return compareLocal<RawCommentLight>(postedMs, postedMs, idOf, "asc");
    default: return compareLocal<RawCommentLight>(postedMs, postedMs, idOf);
  }
}

/**
 * A page of a light set: a `list` over the filtered, ordered rows; only the rows shown are fetched in full. The light rows
 * cannot tell every hidden comment (one on a hidden post, a placeholder), so a hydrated row can still be dropped: the page is
 * then refilled from the next rows of the set, within the request cap, so that a gap never marks where a hidden comment ranks.
 */
async function setListing(plan: Plan, start: StreamState | undefined, ctx: CallContext, svc: Services): Promise<Listing> {
  if (start !== undefined && start.kind !== "list") throw internalError("list_comments", `a ${start.kind} state for a light set`);
  const rows0 = await loadLightSet(plan, ctx, svc);
  const set = rows0.filter((row) => lightKeeps(plan, row)).sort(setOrder(plan.ask.sort));
  if (rows0.length > set.length) svc.log.debug("list_comments rows dropped by the re-checks", { dropped: rows0.length - set.length });
  const first: StreamState = start ?? { kind: "list", shown: 0, index: 0 };
  const rows: RawCommentList[] = [];
  /** `after[k]`: the state right after the kth row printed. */
  const after: StreamState[] = [];
  let state: Extract<StreamState, { kind: "list" }> | undefined = start;
  let last: StreamState = first;
  let checked = 0;
  let ended = false;
  let note: string | undefined;
  let stopped: StopReason | undefined;
  let partial: string | undefined;
  let startAt = set.length;   // the index in `set` this page starts at
  for (let round = 0; ; round += 1) {
    const page = listPage(set, state, plan.ask.limit - rows.length, idOf, postedMs);
    if (round === 0) {
      note = page.driftNote;
      if (page.after.length > 0) startAt = (page.after[0] as { index: number }).index - 1;
    }
    let shown: Awaited<ReturnType<typeof shownRows>>;
    try {
      shown = await shownRows(plan, page.items.map(idOf), ctx, svc);
    } catch (e) {
      // A refill is optional: stopped at the time mark or the request cap, the page ends with the rows already read. One the
      // forum fails ends it the same way, with a Partial line, and the cursor reads the refill's rows again.
      if (round > 0 && e instanceof CallStopped) {
        stopped = e.reason;
        break;
      }
      if (round > 0 && isForumFailure(e)) {
        partial = partialLine(`comments after ${fmtInt(first.shown + rows.length)}`, e);
        break;
      }
      throw e;
    }
    checked += page.items.length;
    shown.rows.forEach((row, k) => {
      rows.push(row);
      after.push(withShown(page.after[shown.at[k]!]!, first.shown + rows.length));
    });
    // The state after the last row read, counting the comments printed.
    if (page.items.length > 0) last = withShown(page.after[page.items.length - 1]!, first.shown + rows.length);
    ended = page.ended;
    if (ended || rows.length >= plan.ask.limit) break;
    if (!ctx.mayStartRequest()) {
      stopped = ctx.stopped;
      break;
    }
    state = last as Extract<StreamState, { kind: "list" }>;
  }
  return {
    rows, first, stateAt: (n) => (n === 0 ? first : after[n - 1]!), ...(!ended && { resume: last }),
    leftFrom: (s) => Math.max(0, set.length - (s === first ? startAt : (s as { index: number }).index)),
    // A karma order can shift between pages once the set is read again (C-DRIFT); a date order cannot.
    drift: plan.ask.sort === "top", checked, ...(note !== undefined && { note }), ...(stopped !== undefined && { stopped }), ...(partial !== undefined && { partial }),
  };
}

/** The page of `plan` from `start`, by its mode. */
function listingFor(plan: Plan, start: StreamState | undefined, ctx: CallContext, svc: Services): Promise<Listing> {
  switch (plan.mode) {
    case "quick":
    case "personTop":
      return setListing(plan, start, ctx, svc);
    default:
      return plan.ask.afOnly ? scanListing(plan, start, ctx, svc) : streamListing(plan, start, ctx, svc);
  }
}

// the page

interface PageInput {
  plan: Plan;
  /** The cursor's state; undefined on page 1. */
  state?: CursorState;
  from?: number;
  tail?: string;                    // the cut comment's text just before `from` (`cutTail`)
  echo: CallContext;                // its `given` decides the request echo's `(default)` marks
  args: Record<string, unknown>;
  effective: Record<string, unknown>;
}

/** The request echo, in a fixed order. */
function requestEcho(input: PageInput): string[] {
  const { plan, echo } = input;
  const { ask, user } = plan;
  const out: string[] = [];
  if (user !== undefined) out.push(echoOf("user", user));
  out.push(...dateEchoes(plan.range));
  if (ask.afOnly) out.push(setting(echo, "af_only", true));
  if (ask.quickTakesOnly) out.push(setting(echo, "quick_takes_only", true));
  if (ask.minKarma !== undefined) out.push(setting(echo, "min_karma", ask.minKarma));
  out.push(setting(echo, "sort", ask.sort), setting(echo, "limit", ask.limit));
  return out;
}

/**
 * The filtered-list template. A person's list with a date range says so and suggests dropping the range; any other
 * restates the filters, the person included, and suggests nothing.
 */
function emptyLine(plan: Plan): string {
  const { ask, user } = plan;
  const period = periodText(plan.range);
  const others = [
    ...(period === undefined ? [] : [period]),
    ...(ask.afOnly ? ["AF only"] : []),
    ...(ask.quickTakesOnly ? ["quick takes only"] : []),
    ...(ask.minKarma === undefined ? [] : [`karma at least ${fmtInt(ask.minKarma)}`]),
  ];
  if (user !== undefined && period !== undefined) {
    return emptyText({
      kind: "filtered", items: `publicly visible comments by ${inQuotes(user.name)}`, filters: others.join(", "), suggestions: [SUGGEST_NO_DATES],
    });
  }
  const by = user === undefined ? [] : [`by ${personText({ kind: "user", id: user.id, slug: user.slug ?? null, name: user.name })}`];
  const filters = [...by, ...others];
  return emptyText({ kind: "filtered", items: "comments", filters: filters.length === 0 ? "no filters" : filters.join(", ") });
}

function subjectOf(plan: Plan): string {
  const what = plan.ask.quickTakesOnly ? "quick takes" : "comments";
  return plan.user === undefined ? `${what} site-wide` : `${what} by ${inQuotes(plan.user.name)}`;
}

/** The nonce of a trial render, whose text is never sent. */
const TRIAL_NONCE = "000000";

/** One page: the listing, its rows in list form, and the footer that continues it. */
async function pageOf(input: PageInput, maxTokens: number, ctx: CallContext, svc: Services): Promise<ToolOutput> {
  const { plan, state } = input;
  const { ask } = plan;
  const main = await listingFor(plan, state?.streams[0], ctx, svc);
  const shown0 = main.first.shown;
  // The place and the parent are read through the masked joins; a row without a join reads as hidden.
  const records = main.rows.map((row) => ({ ...toCommentRecord(row), place: placeOf(row), parent: parentOf(row) }));
  const goesOn = main.resume !== undefined;

  const notes = plan.karmaOrder ? [CAVEAT["C-HIDDEN-KARMA-ORDER"]] : [];
  const head: string[] = [];
  if (main.note !== undefined) head.push(main.note);
  const noteAt = head.length;
  if (records.length === 0) {
    if (goesOn) {
      // Under `user`, no count: rows checked include the person's anonymous comments, which a count would reveal.
      if (main.checked > 0) head.push(emptyText(plan.user !== undefined ? { kind: "scan" } : { kind: "scan", checked: main.checked }));
    } else if (shown0 === 0 && main.endLine === undefined) {
      head.push(emptyLine(plan));
    }
  }

  /** The head with the hidden-comments line for `hidden` comments. */
  const headWith = (hidden: number): string[] => hidden === 0 ? head
    : [...head.slice(0, noteAt), `${fmtInt(hidden)} AF comment${hidden === 1 ? "" : "s"} read for this page ${hidden === 1 ? "is" : "are"} hidden from logged-out visitors and not shown.`, ...head.slice(noteAt)];

  // Under `user` the person's own comments print no author (spec §5): the Request line names them with ids.
  const opts: CommentOpts = { form: "list", bodyCapTokens: CONFIG.render.listCommentCapTokens, ...(plan.user !== undefined && { filterUserId: plan.user.id }) };
  // The cut comment resumes only when this page's first row is still the one that was cut (`resumesCut`); else it is shown whole.
  // The first row prints every name in full on every page (spec §4), so its text is the one the cursor's offset was taken in.
  const first = records[0] === undefined ? undefined : commentBlock(records[0], opts);
  const resumes = input.from !== undefined && first !== undefined && resumesCut(first, input.from, input.tail);
  if (input.from !== undefined && first !== undefined && !resumes) head.push(CUT_ITEM_CHANGED);
  // People print once per page (spec §4): later rows name them by name once an earlier whole row, or the Request line, has.
  const texts = namedItems(records, (rec, names) => commentBlockNamed(rec, opts, names), { firstFull: true, resumed: resumes, seed: requestNames(plan.user) })
    .map((it) => it.text);
  const items: PageItem[] = texts.map((text, j) => ({ text, ...(j === 0 && resumes && { from: input.from }) }));
  const position = records.length === 0 ? undefined : (c: Consumed): string => {
    const touched = Math.max(1, Math.min(c.items, records.length) + (c.sliceTo === undefined ? 0 : 1));
    return positionText(UNIT, shown0 + 1, shown0 + touched);
  };

  /** `cut`: the page holds only the rows a trial render found room for, so it continues after its last row even when it shows them all. */
  const footerWith = (cut: boolean) => (c: Consumed): Footer => {
    const n = Math.min(c.items, records.length);
    const cursorAt = (at: StreamState, from?: number): string =>
      mint(svc, "list_comments", input.args, input.effective,
        { streams: [at], current: 0, ...(from !== undefined && { data: { from, tail: cutTail(texts[Math.min(c.items, records.length)]!, from) } }) });
    const drift = main.drift ? { drift: true as const } : {};
    const more = (cursor: string, shown: number, at: StreamState): Footer => {
      const left = main.leftFrom?.(at) ?? Infinity;
      return { kind: "more", tool: "list_comments", cursor, next: nextText(UNIT, shown0 + shown + 1, shown0 + shown + Math.max(1, Math.min(ask.limit, left))), ...drift };
    };
    // The page ends inside the list (the budget cut it): the cursor continues after the rows shown whole, or inside the sliced one.
    if (n < records.length || cut) return more(cursorAt(main.stateAt(n), c.sliceTo), n, main.stateAt(n));
    if (main.resume !== undefined) {
      const cursor = cursorAt(main.resume);
      if (main.stopped !== undefined) return { kind: "stopped", why: main.stopped, tool: "list_comments", cursor, ...drift };
      return more(cursor, records.length, main.resume);
    }
    return main.endLine !== undefined ? { kind: "reachable", reason: main.endLine } : { kind: "end" };
  };
  const footerFor = footerWith(false);

  /** `partial`: the head ends with the Partial line of a refill the forum failed. */
  const specWith = (hidden: number, list: readonly PageItem[] = items, cut = false, partial?: string): PageSpec => ({
    tool: "list_comments", subject: subjectOf(plan), request: requestEcho(input), ...(position !== undefined && { position }),
    oneItem: shown0 === 0 && records.length === 1 && !goesOn && !cut, notes,
    head: partial === undefined ? headWith(hidden) : [...headWith(hidden), partial], items: list,
  });
  // The hidden comments a page counts are those it read before the last row it shows (all of them when it shows every row
  // whole), less those before its first row when it resumes inside that row: the page before counted them. Where max_tokens
  // cuts depends on the head, so a trial render with every hidden comment counted finds the rows that fit; when it cuts, the
  // page keeps those rows and counts for them, and the shorter head can only make them fit better. The page is then cut, so
  // a kept-count note gives way to the short-page note, and it continues after its last row even when, with the shorter head,
  // that row fits whole: the next page reads, and counts, the hidden comments after it.
  // A refill the forum failed: its Partial line is printed only when the page shows every row it read (the last one may be
  // cut: left out, the row could fit whole and the page would stop on the failure without saying so; the page then continues
  // inside or after that row, as a cut page, and counts the hidden comments before it). A page max_tokens cuts before that
  // point continues after its last row, as any cut page, and leaves the line out.
  const hidden = main.hidden ?? { hidden: [], at: [] };
  const skip = input.from !== undefined ? hidden.at[0] ?? 0 : 0;
  const before = (row: number): number => hidden.hidden.filter((j) => j >= skip && j < hidden.at[row]!).length;
  const all = hidden.hidden.filter((j) => j >= skip).length;
  if (main.partial === undefined && main.hidden === undefined) return reply(specWith(0), maxTokens, svc, footerFor);
  const trial = renderPage(specWith(all, items, false, main.partial), maxTokens, TRIAL_NONCE, () => ({ kind: "end" })).consumed;
  const whole = Math.min(trial.items, records.length);
  const touched = whole + (trial.sliceTo !== undefined && whole < records.length ? 1 : 0);
  if (whole === records.length) return reply(specWith(all, items, false, main.partial), maxTokens, svc, footerFor);
  if (touched === 0) return reply(specWith(all), maxTokens, svc, footerFor);
  // The last row read is on the page, cut: the Partial line stays. With no hidden count the page continues as any page does.
  if (main.partial !== undefined && touched === records.length) {
    if (all === 0) return reply(specWith(0, items, false, main.partial), maxTokens, svc, footerFor);
    return reply(specWith(before(touched - 1), items, true, main.partial), maxTokens, svc, footerWith(true), true);
  }
  return reply(specWith(before(touched - 1), items.slice(0, touched), true), maxTokens, svc, footerWith(true), true);
}

// first page and continuation

async function firstPage(p: ListCommentsParams, ctx: CallContext, svc: Services): Promise<ToolOutput> {
  const ask = askOf(p);
  const range = rangeOf(ask, ctx.now());
  const user = await userOf(ask.user, ctx, svc);
  const args = givenArgs(p, ctx);
  return pageOf({ plan: planOf(ask, range, user), echo: ctx, args, effective: listCommentsEffective(p, { userId: user?.id }) }, p.max_tokens, ctx, svc);
}

/** The list a cursor continues: its stored values, with `user` and the dates as first given (to resolve and parse again). */
function storedAsk(entry: CursorEntry): Ask {
  const e = entry.effective as { user?: string; af_only?: boolean; quick_takes_only?: boolean; min_karma?: number; sort: Sort; limit: number };
  const a = entry.args as Partial<ListCommentsParams>;
  return {
    user: a.user ?? e.user, dateFrom: a.date_from, dateTo: a.date_to, afOnly: e.af_only === true, quickTakesOnly: e.quick_takes_only === true,
    minKarma: e.min_karma, sort: e.sort, limit: e.limit,
  };
}

async function continuation(entry: CursorEntry, p: ListCommentsParams, ctx: CallContext, svc: Services): Promise<ToolOutput> {
  // `user` given again is resolved first, so a slug equals the id it resolves to; dates are compared by the period they name.
  const given = ctx.given.has("user") ? await userOf(p.user, ctx, svc) : undefined;
  checkContinuation(entry, listCommentsEffective(p, { userId: given?.id }), ctx);
  const ask = storedAsk(entry);
  // The period is computed again with the current time (the clamp may move); windows already shown are not affected.
  const range = rangeOf(ask, ctx.now());
  // On every continuation: the person is resolved again (from the cache, or with one request).
  const user = await userOf(ask.user, ctx, svc);
  const data = entry.state.data;
  const from = isRecord(data) && typeof data.from === "number" ? data.from : undefined;
  const tail = isRecord(data) && typeof data.tail === "string" ? data.tail : undefined;
  return pageOf(
    {
      plan: planOf(ask, range, user), state: entry.state, ...(from !== undefined && { from }), ...(tail !== undefined && { tail }),
      ...resumedFrom(entry, ctx),
    },
    p.max_tokens, ctx, svc,
  );
}

// the tool

const schema = z.strictObject({
  user: P.user().optional(),
  date_from: P.dateFrom().optional(),
  date_to: P.dateTo().optional(),
  af_only: P.flag("af_only"),
  quick_takes_only: P.flag("quick_takes_only"),
  min_karma: P.minKarma().optional(),
  sort: P.sort("list_comments"),
  limit: P.limit(),
  cursor: P.cursor().optional(),
  max_tokens: P.maxTokens(),
});

export const tool: ToolDef<ListCommentsParams> = {
  name: "list_comments",
  title: TITLE,
  description: `${DESCRIPTION_QUOTE}\n\n${FORUM_TEXT}`,
  schema,
  run(p, ctx, svc) {
    const entry = openContinuation("list_comments", p.cursor, svc);
    return entry === undefined ? firstPage(p, ctx, svc) : continuation(entry, p, ctx, svc);
  },
};

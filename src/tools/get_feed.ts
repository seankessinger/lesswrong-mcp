// Layer 2. The `get_feed` tool: the site-level feeds and status lists. This file holds the parts every feed shares (the
// description and the parameters, the refusals, the request echo with each feed's one-line definition, the page, the footers and
// the cursor) and the nine feeds. Two the forum pages by raw offset: `frontpage` (the logged-out home page's `magic` list, an
// approximation: with `af_only` the same query with no `af` term is filtered here, in raw pages of 100, at most 2 per call) and
// `quick_takes` (the `shortformFrontpage` comments). Two it pages by cutoff: `recent_discussion` and `wiki_activity`. Four it
// answers whole in one request, kept here and paged as a `list`: `popular_comments`, `this_week`, `dialogues` and `best_of`.
// And `spotlight` is one item, paged as a `slice` of its text. The offset feeds keep the forum's own order, which is never
// re-sorted; a page of either can come back short (events and rows the visibility rules hide are dropped here), so the
// pager advances by the raw page size and a short page says so, and the offsets end at 2,000 with C-DEPTH. The cutoff feeds
// keep their order too: the cursor names the raw page that holds the next item and the position among that page's shown items, and
// the feed ends when the forum answers `cutoff: null`, which is never sent back. A whole-list feed that came back with
// exactly the most this server asks for says more may exist; only `best_of` is sorted here (by review year and rank).
// Every row the forum answers is checked again (trust but verify): only the number dropped is debug-logged.
// A post in a list feed prints as a compact record, its names once per page (spec §4), never shortened beside a namesake that
// another item prints in full; the spotlight's one post keeps the full record. A recent_discussion comment under its own post's
// line prints no place line (spec §5); a page that resumes inside such an item opens with a header naming the post.
import { z } from "zod";
import { CONFIG } from "../config";
import { toCommentRecord } from "../domain/comments";
import { toPostRecord } from "../domain/posts";
import { toSequenceRecord } from "../domain/sequences";
import { toTagRecord } from "../domain/tags";
import { authorOf, commentPublic, maskPostRef, maskTagRef, postListable, postPublic, sequencePublic, tagPublic, tagSurfaced, wikiEditPage } from "../domain/visibility";
import { badInput, CallStopped, internalError, isForumFailure, type ToolError } from "../errors";
import { FEED_LIMITS, feedOp, frontpageAfter } from "../forum/templates/get_feed";
import {
  collect, feedEnded, listPage, scanThenKeep, sliceAfter, slicePosition, stateAfter, type Collected, type OffsetSource,
} from "../paging/pager";
import { FORUM_TEXT, P } from "../params/vocabulary";
import {
  CAVEAT, emptyText, endMostReturned, filterKeptNote, FLAG, fmtInt, partialLine, postLinksLine, SHORT_PAGE_NOTE, staleCacheCaveat,
} from "../render/messages";
import { NameRegistry, namedItems, seenAll, type Named } from "../render/names";
import { renderPage } from "../render/layout";
import {
  afWord, commentBlock, commentNames, compactPostLine, personNames, personText, postLine, postRefText, sequenceLine, tagCard, tagNames, tagRefText, type CompactOpts,
} from "../render/records";
import { day, effectiveDate, instant, parseRange } from "../text/dates";
import { oneLine } from "../text/sanitize";
import type {
  CallContext, Consumed, CursorEntry, CursorState, DateRange, FeedName, Footer, PageItem, PageSpec, PostRecord, RawCommentList, RawPostCard, RawPostRef, RawSeqCard,
  RawTagCard, RawTagRef, RawUserRef, Services, StopReason, StreamState, ToolDef, ToolOutput,
} from "../types";
import {
  checkContinuation, dateEchoes, givenArgs, isRecord, mint, nextText, openContinuation, periodText, positionText, reply,
  resumedFrom, rowsOf, setting, CUT_ITEM_CHANGED, cutTail, resumesCut,
} from "./common";
import { aliasData } from "./loaders";
import { inQuotes, SEP } from "../text/format";

type GetFeedParams = {
  feed?: FeedName; af_only: boolean; date_from?: string; date_to?: string; sort: "new" | "old"; limit: number; cursor?: string; max_tokens: number;
};

const TITLE = "What is on the front page, active, or Best of?";
/** The tool description, verbatim: the quote block, one line per entry. */
const DESCRIPTION_QUOTE = [
  "Site-level feeds. limit counts items per page (not accepted for spotlight); every feed pages with its cursor, and each except best_of keeps the forum's own order. feed:",
  "- frontpage — an approximation of the post list a logged-out visitor sees on the home page: the site's \"hot\" ranking with its default settings; pinned posts first; posts over about 90 days old and event posts excluded;",
  "- recent_discussion — posts, quick takes and wiki pages ordered by the forum's date of their latest comment or edit, each with its latest comments (the forum includes only positive-karma comments posted since 18 hours before its stored latest-comment date; a quick take with none is dropped, a post too unless never commented on). The forum leaves out posts with zero or negative karma and posts moderators removed from recent discussion;",
  "- popular_comments — for each frontpage post, at most its single top comment from the last 7 days, if it has karma 15 or more; quick takes and retracted comments are excluded; ordered by the forum's mix of karma and age; up to about 7 minutes old;",
  "- quick_takes — the home page's Quick Takes: frontpage quick takes from the last 5 days, with karma at least 1 once older than 2 hours, ranked by the site's hotness score (updated by a background task, so it can lag);",
  "- this_week — posts curated in the last 7 days, plus posts frontpaged in the last 7 days that were never curated (by curation or frontpage date, not posting date), in the forum's order; events, group posts and posts moderators excluded from recommendations are left out;",
  "- wiki_activity — new tags, wiki edits and wiki discussion comments, newest first (extra tabs and summaries not included);",
  "- dialogues — the 100 newest dialogues by posting or dialogue message, up to about 12 minutes old;",
  "- best_of — Best of LessWrong (Annual Review) winners, from 2018 on, filtered with date_from/date_to on the posting date (a winner's review year can differ); dates are UTC and date_to includes the whole day, month or year it names; sort new (default: newest review year first, then rank) or old;",
  "- spotlight — the home page's current featured item (it changes about daily).",
  "",
  "For frontpage and quick_takes, this server reads up to about the 2,000th result in this order; for these and popular_comments, rankings can shift between pages as votes arrive. When the forum returns the most items this server asks for (this_week 300, popular_comments and dialogues 100), the last page says more may exist. af_only keeps AF items in the same order (frontpage: the LessWrong pinned posts that are on AF stay first; pages can be short); recent_discussion keeps wiki items, which have no AF status; not available for wiki_activity. For the latest or curated posts use list_posts (sort=new, curated_only=true); for the latest comments use list_comments.",
].join("\n");

/** Each feed's one-line definition (the last part of the request echo) and its window (the empty-feed template). */
export const FEED_TEXT = {
  frontpage: { definition: "an approximation of the logged-out home page's post list: the site's \"hot\" ranking with its default settings, pinned posts first, posts over about 90 days old and event posts excluded", window: "the home page's post list" },
  recent_discussion: { definition: "posts, quick takes and wiki pages ordered by the forum's date of their latest comment or edit, each with its latest comments", window: "recently commented posts, quick takes and wiki pages" },
  popular_comments: { definition: "for each frontpage post, at most its single top comment of 15+ karma from the last 7 days", window: "comments of 15+ karma on frontpage posts in the last 7 days" },
  quick_takes: { definition: "the home page's Quick Takes: frontpage quick takes from the last 5 days, ranked by the site's hotness score", window: "frontpage quick takes from the last 5 days" },
  this_week: { definition: "posts curated in the last 7 days, plus posts frontpaged in the last 7 days that were never curated", window: "posts curated or frontpaged in the last 7 days" },
  wiki_activity: { definition: "new tags, wiki edits and wiki discussion comments, newest first", window: "recent new tags, wiki edits and wiki discussion comments" },
  dialogues: { definition: "the 100 newest dialogues by posting or dialogue message", window: "the 100 newest dialogues" },
  best_of: { definition: "Best of LessWrong (Annual Review) winners from 2018 on", window: "Annual Review winners from 2018 on" },
  spotlight: { definition: "the home page's current featured item (it changes about daily)", window: "the home page's current featured item" },
} as const satisfies Readonly<Record<FeedName, { definition: string; window: string }>>;

/** With `af_only`, `frontpage` reads raw pages of 100 rows, at most 2 per call (the second is optional). */
const AF_SCAN = { rows: 100, pages: 2 } as const;
const UNIT = "items";
/** A comment in the list form, with its place and parent, as every comment feed prints it. */
const LIST_COMMENT = { form: "list", bodyCapTokens: CONFIG.render.listCommentCapTokens } as const;
const ONLY_BEST_OF = "Only best_of takes date_from, date_to and sort.";
/** `popular_comments` with `af_only` is filtered here; the AF site's own list is a different window. */
const POPULAR_AF_WINDOW = "af_only: the AF site's own list uses a 30-day window.";
/** The spotlight's two refusals. Neither names the item, its title or its subtitle. */
const SPOTLIGHT_HIDDEN = "There is no spotlight item to show.";
const SPOTLIGHT_NOT_AF = "The current spotlight is not on the Alignment Forum.";
/** A sliced spotlight whose item changed before the next page is read again from its start. */
const SPOTLIGHT_CHANGED = "The spotlight changed since the previous page; starting again at the beginning of the new item.";
/** The `End of reachable results` reason of a cutoff feed whose forum answered a raw page with the cutoff and offset it was asked for. */
const REPEATED_PAGE = "the forum repeated a page of this feed, so it can't be read further";
/** The same, for a raw page whose next-page date the forum sent in a form that can't be sent back. */
const UNSENDABLE_CUTOFF = "the forum sent an unreadable date for the next page of this feed, so it can't be read further";

// what one call asks for, and the checks before any request

/** One feed as asked: the call's parameters on a first page, the cursor's on a continuation. */
interface Plan {
  feed: FeedName;
  afOnly: boolean;
  sort: "new" | "old";
  /** Items per page; unused by `spotlight`. */
  limit: number;
  /** `best_of`'s posting-date range; empty for every other feed. */
  range: DateRange;
  /** `frontpage`'s date bound, fixed on page 1 and kept by the cursor, as one visit to the site keeps one. */
  after?: string;
}

/** A feed that is not the spotlight, which has a page of its own. */
type ListingFeed = Exclude<FeedName, "spotlight">;

/**
 * Before any request and in this order: `date_from`, `date_to` and `sort` belong to `best_of` alone, `spotlight` is one
 * item with no `limit`, and `wiki_activity` items have no AF status. The checks read `given`, so a default is never refused.
 */
function refuse(feed: FeedName, afOnly: boolean, ctx: CallContext): void {
  if (feed !== "best_of") {
    for (const param of ["date_from", "date_to", "sort"] as const) {
      if (ctx.given.has(param)) throw badInput(param, `feed ${feed} takes no ${param}`, ONLY_BEST_OF);
    }
  }
  if (feed === "spotlight" && ctx.given.has("limit")) throw badInput("limit", "feed spotlight takes no limit", "The spotlight is one item.");
  if (feed === "wiki_activity" && afOnly) throw badInput("af_only", "wiki items have no AF status", "Remove af_only for wiki_activity.");
}

/**
 * The effective values a cursor compares: defaults applied, dates as the identity of the period they name (never clamped,
 * so a repeated `date_to: "2026"` still matches after the clock moves). Absent values are `undefined`; `spotlight` has no limit.
 */
export function getFeedEffective(p: GetFeedParams, feed: FeedName): Record<string, unknown> {
  return {
    feed, af_only: p.af_only, date_from: effectiveDate(p.date_from, "from"), date_to: effectiveDate(p.date_to, "to"), sort: p.sort,
    limit: feed === "spotlight" ? undefined : p.limit,
  };
}

/** `best_of`'s range of posting dates; every other feed has none (the dates were refused before). */
function rangeOf(feed: FeedName, dateFrom: string | undefined, dateTo: string | undefined, now: number): DateRange {
  return feed === "best_of" ? parseRange(dateFrom, dateTo, now) : {};
}

// one page of a feed

/** What every feed yields for the page: its rendered items, and the states that continue the feed. */
interface Listing {
  /** The rendered items, in the forum's order. */
  /** The items, each rendered with the names its page has printed in full so far (`namedItems`). */
  items: Render[];
  /** Per item, the line a page that resumes inside it opens with (`PageItem.header`), where the item has one. */
  headers?: readonly (string | undefined)[];
  /** Whether an item holds a compact post record (the page then prints the links line). */
  posts: boolean;
  /** The names the items print in full outside compact records (spec §4): seen, so no compact record shortens a namesake. */
  seen?: readonly Named[];
  /** The state this page started from. */
  first: StreamState;
  /** The state right after the first `n` items, for `n` below `items.length`. */
  stateAt(n: number): StreamState;
  /** The state after every item; undefined once the feed has ended. */
  resume?: StreamState;
  /** The `End of reachable results` reason when a limit ended the feed (C-DEPTH). */
  endLine?: string;
  stopped?: StopReason;
  /** Offset feeds can shift between pages as votes arrive (C-DRIFT). */
  drift: boolean;
  /** Rows checked: the `None found among the N checked on this page` count. */
  checked: number;
  /**
   * A whole-list feed's public rows (in its date range) that af_only left out: with none listed and none left out, the page uses
   * the window's wording. Undefined for the paged feeds, whose end page can follow earlier pages' reads: there af_only's wording.
   */
  afLeftOut?: number;
  /**
   * A whole-list feed's rows left after the first `n` of this page, in the list as read now (the visible set read whole): the
   * `next:` range ends there, and still starts after the items shown when rows ahead of them have left the list. Undefined for
   * the paged feeds.
   */
  leftAfter?: (n: number) => number;
  /** The notes this page's items call for and its own, after the feed's caveats: the short-page note (or the note of the filter that shortened it). */
  notes: readonly string[];
  /** A later raw page that failed: the `Partial:` line, after the notes, printed only when the page shows every item it read. */
  partial?: string;
}

/** An item as printed, given the names its page has printed in full before it; it returns them with its own added. */
type Render = (names: NameRegistry) => { text: string; names: NameRegistry };
/** An item that names no one once: the same text whatever came before. */
const fixed = (text: string): Render => (names) => ({ text, names });
/** A post as a compact record. */
const compact = (r: PostRecord, opts: CompactOpts = {}): Render => (names) => compactPostLine(r, names, opts);

/**
 * A page of the pager's `Collected` items, each rendered as `render` says. A later raw page that failed (a forum failure, as for
 * the cutoff feeds) ends the page with the items already read and a `Partial:` line; the cursor reads that raw page again.
 */
function listingOf<T>(feed: "frontpage" | "quick_takes", c: Collected<T>, render: (row: T) => Render): Listing {
  const resume = c.ended ? undefined : stateAfter(c, c.items.length);
  return {
    items: c.items.map(render), posts: feed === "frontpage" && c.items.length > 0, first: c.first, stateAt: (n) => stateAfter(c, n)!, ...(resume !== undefined && { resume }),
    ...(c.endLine !== undefined && { endLine: c.endLine }), ...(c.stopped !== undefined && { stopped: c.stopped }), drift: c.drift,
    checked: c.checked, notes: c.note === undefined ? [] : [c.note],
    ...(c.failed !== undefined && { partial: partialLine(`${feed} items after ${fmtInt(c.first.shown + c.items.length)}`, c.failed) }),
  };
}

/**
 * The raw offset pages of `frontpage` or `quick_takes`, unbounded: `rawCount` is the limit sent, never the rows returned, and no
 * total is asked for, so the end is decided by the empty-page rule.
 */
function offsetSource<T extends { _id: string }>(feed: "frontpage" | "quick_takes", svc: Services, after?: string): OffsetSource<T> {
  const task = `reading the ${feed} feed`;
  return {
    kind: "offset", bounded: false, idOf: (row) => row._id,
    async fetch(offset, size, _first, ctx) {
      const o = feedOp(feed, { limit: size, offset, ...(after !== undefined && { after }) });
      return { rows: rowsOf<T>(aliasData(await svc.gql([o], ctx, task), o.alias, task, ctx)), rawCount: size };
    },
  };
}

/** A visible row passes `visible`, then the `af_only` filter (`afOf` says whether the row is on AF); the number dropped by the first is debug-logged. */
function keeper<T>(
  plan: Plan, visible: (row: T) => boolean, afOf: (row: T) => boolean, svc: Services,
): { keep: (row: T) => boolean; log: () => void; afLeftOut: () => number } {
  let dropped = 0;
  let afLeftOut = 0;   // visible rows af_only left out
  const keep = (row: T): boolean => {
    if (!visible(row)) {
      dropped++;
      return false;
    }
    if (!plan.afOnly || afOf(row)) return true;
    afLeftOut++;
    return false;
  };
  return { keep, log: () => { if (dropped > 0) svc.log.debug("get_feed rows dropped by the re-checks", { dropped }); }, afLeftOut: () => afLeftOut };
}

/** `frontpage`: listable posts that are not events, kept in the forum's order, pinned posts first. */
async function frontpageListing(plan: Plan, start: StreamState | undefined, ctx: CallContext, svc: Services): Promise<Listing> {
  const source = offsetSource<RawPostCard>("frontpage", svc, plan.after ?? frontpageAfter(svc.now()));
  const { keep, log } = keeper<RawPostCard>(plan, (row) => postListable(row) && !row.isEvent, (row) => row.af, svc);
  const col = plan.afOnly
    ? await scanThenKeep(source, start, plan.limit, keep, ctx, { ...AF_SCAN, filterName: "af_only", unit: "posts", keepOn: isForumFailure })
    : await collect(source, start, plan.limit, keep, ctx, { keepOn: isForumFailure });
  log();
  return listingOf("frontpage", col, (row) => compact(toPostRecord(row)));
}

/** `quick_takes`: the logged-out set in the forum's hotness order; the comments pass the visibility rules. */
async function quickTakesListing(plan: Plan, start: StreamState | undefined, ctx: CallContext, svc: Services): Promise<Listing> {
  const source = offsetSource<RawCommentList>("quick_takes", svc);
  const { keep, log } = keeper<RawCommentList>(plan, (row) => commentPublic(row), (row) => row.af, svc);
  const col = await collect(source, start, plan.limit, keep, ctx, { ...(plan.afOnly && { filterName: "af_only", unit: "quick takes" }), keepOn: isForumFailure });
  log();
  return listingOf("quick_takes", col, (row) => fixed(commentBlock(toCommentRecord(row), LIST_COMMENT)));
}

// the cutoff feeds: recent_discussion and wiki_activity

type CutoffFeed = Extract<FeedName, "recent_discussion" | "wiki_activity">;
type FeedState = Extract<StreamState, { kind: "feed" }>;

/** A post of recent discussion with its latest comments. */
type RawDiscussed = RawPostCard & { recentComments: RawCommentList[] | null };
/** A quick-takes container of recent discussion: its reference fields, its comment counter, its owner and its latest comments (its stored date is not asked for). */
type RawTakes = RawPostRef & { commentCount: number; user: RawUserRef | null; recentComments: RawCommentList[] | null };
/** A wiki edit of either feed. Its `documentId` is selected and never read; only `wiki_activity` selects the editor. */
interface RawWikiEdit {
  _id: string;
  editedAt: string;
  changeMetrics: { added?: number; removed?: number } | null;
  user?: RawUserRef | null;
  tag: RawTagRef | null;
}
/** One item of a cutoff feed: its `type`, and the one field that type fills. */
interface RawFeedItem {
  type: string;
  postCommented?: RawDiscussed | null;
  shortformCommented?: RawTakes | null;
  tagDiscussed?: RawTagRef | null;
  tagRevised?: RawWikiEdit | null;
  tagCreated?: (RawTagRef & { createdAt?: string }) | null;
  tagRevision?: RawWikiEdit | null;
  tagDiscussionComment?: RawCommentList | null;
}
/** One raw page of a cutoff feed; its `cutoff` is `null` once the feed has ended. */
interface RawFeedPage { cutoff: string | null; endOffset: number; results: RawFeedItem[]; unsendable?: true }
/** Where a raw page starts: the `cutoff` and `endOffset` the page before it answered (`null` and 0 for the first page, which is sent with neither). */
interface PageAt { cutoff: string | null; endOffset: number }
/**
 * An item as it is shown; `edit` marks a wiki edit (C-CHANGEMETRICS), `post` an item that opens with a compact post record,
 * `seen` the names it prints in full outside a compact record, `header` the line a page that resumes inside it opens with.
 */
interface Shown { render: Render; edit: boolean; post?: true; seen: Named[]; header?: string }
/** What the items of one call lost: rows the visibility rules or the type list removed (only their number is logged), and rows `af_only` removed. */
interface Losses { dropped: number; filtered: number }

/** The line of an item whose latest comments the forum did not provide. */
const noRecentComments = (postId: string): string => `  latest comments not provided by the forum; get_comments {post: ${JSON.stringify(postId)}}`;

/**
 * The forum's own feeds show no discussion item whose comments are all hidden: the old Recent Discussion component skips a post or
 * quick-takes item with none listed unless it was probably never commented on (its stored date under 30 s after posting:
 * useRecentDiscussionThread, "these are usually spam"), and the newer home feed builds items only from visible comments
 * (getViewableCommentsSelector). A list the forum did not send is no sign of either, as there.
 */
const NEVER_COMMENTED_MS = 30_000;

/** A post whose stored latest-comment date never left its posting (or that has none): probably never commented on. */
function neverCommented(raw: { postedAt: string; lastCommentedAt: string | null }): boolean {
  return raw.lastCommentedAt == null || Date.parse(raw.lastCommentedAt) - Date.parse(raw.postedAt) < NEVER_COMMENTED_MS;
}

/**
 * The latest comments of an item that are public, each in the list form, and the date of the newest. Under a post's own line
 * (`underPostId`) a comment on that post prints no place line (spec §5): the post line above names it.
 */
function recentCommentsOf(rows: readonly RawCommentList[] | null | undefined, loss: Losses, underPostId?: string): { blocks: string[]; seen: Named[]; newest?: string } {
  const blocks: string[] = [];
  const seen: Named[] = [];
  let newest: string | undefined;
  for (const row of rows ?? []) {
    if (!commentPublic(row)) {
      loss.dropped++;
      continue;
    }
    const rec = toCommentRecord(row);
    blocks.push(commentBlock(rec, underPostId === undefined ? LIST_COMMENT : { ...LIST_COMMENT, underPostId }));
    seen.push(...commentNames(rec));
    // The newest readable date: an unreadable one says nothing about the others.
    if (Number.isFinite(Date.parse(row.postedAt)) && (newest === undefined || Date.parse(row.postedAt) > Date.parse(newest))) newest = row.postedAt;
  }
  return { blocks, seen, ...(newest !== undefined && { newest }) };
}

/**
 * A `postCommented` item: the post line with the date of the newest comment listed (`no comments yet` when the counter is at zero
 * and none is listed), then its latest comments or the way to read them. The forum lists only comments of karma above 0, none by
 * the review bot, posted since 18 hours before the item's stored date (Posts.recentComments), so a newer comment can exist: the label
 * says "listed". The stored `lastCommentedAt`, which orders the feed, is never printed: every new comment moves it, a draft's too,
 * publishing a draft does not, and no page prints it (commentsNewOperations, handleDraftState).
 */
function discussedPost(raw: RawDiscussed | null | undefined, afOnly: boolean, loss: Losses): Shown | undefined {
  if (raw == null || !postListable(raw)) {
    loss.dropped++;
    return undefined;
  }
  if (afOnly && !raw.af) {
    loss.filtered++;
    return undefined;
  }
  const post = toPostRecord(raw);
  // `lastCommentedAt` starts at `postedAt`, so a post nobody has commented on still arrives as an item.
  const { blocks: comments, seen, newest } = recentCommentsOf(raw.recentComments, loss, post.id);
  // Its stored date moved, yet none of its comments is shown: what moved it is hidden, and the forum's feeds leave it out.
  if (comments.length === 0 && raw.recentComments != null && !neverCommented(raw)) {
    loss.dropped++;
    return undefined;
  }
  // A listed comment outranks a counter at zero.
  const none = raw.commentCount === 0 && comments.length === 0;
  const rest = comments.length > 0 ? comments : none ? [] : [noRecentComments(post.id)];
  const last = newest !== undefined ? { newestListed: newest } : none ? { newestListed: null } : {};
  const render: Render = (names) => {
    const line = compactPostLine(post, names, last);
    return { text: [line.text, ...rest].join("\n"), names: line.names };
  };
  // A page that resumes inside the item has no post line above its slice: the header names the post, as the place lines would.
  return { render, edit: false, post: true, seen, header: `• ${postRefText(maskPostRef(raw))}, continued` };
}

/** A `shortformCommented` item: one person's quick takes (the container is public), then their latest comments or the way to read them. */
function discussedTakes(raw: RawTakes | null | undefined, afOnly: boolean, loss: Losses): Shown | undefined {
  if (!postPublic(raw) || raw.unlisted) {
    loss.dropped++;
    return undefined;
  }
  if (afOnly && !raw.af) {
    loss.filtered++;
    return undefined;
  }
  const person = authorOf(raw.user ?? null, { hideAuthor: raw.hideAuthor });
  const owner = personText(person);
  // As for a post, only a quick take listed here dates the item: the container's stored date is set by every quick take, a draft's
  // too, and publishing the draft does not move it (commentsNewOperations, handleDraftState). A container whose list the forum didn't
  // send, at a zero counter (commentIncludedInCounts), has none yet.
  const { blocks: comments, seen, newest } = recentCommentsOf(raw.recentComments, loss);
  // A container exists only because of a quick take: with none shown, every quick take that dated it is hidden. The newer home feed
  // shows no such item; the Recent Discussion list can still show it as an empty card (when its one quick take came as the
  // container was made, under its 30 s rule). It is left out here.
  if (comments.length === 0 && raw.recentComments != null) {
    loss.dropped++;
    return undefined;
  }
  const none = raw.commentCount === 0 && comments.length === 0;
  const rest = comments.length > 0 ? comments : none ? [] : [noRecentComments(raw._id)];
  const when = newest !== undefined ? ` · ${FLAG.newestListed(day(newest))}` : none ? ` · ${FLAG.NO_COMMENTS_YET}` : "";
  const head = `• quick takes by ${owner} · ${afWord(raw.af)}${when}`;
  return { render: fixed([head, ...rest].join("\n")), edit: false, seen: [...personNames(person), ...seen] };
}

/** A `tagDiscussed` item: a wiki page with new discussion comments; the site's feed holds no admin-only page. */
function discussedPage(raw: RawTagRef | null | undefined, loss: Losses): Shown | undefined {
  const tag = maskTagRef(tagSurfaced(raw) ? raw : null);
  if (tag.hidden) {
    loss.dropped++;
    return undefined;
  }
  return { render: fixed(`• wiki page ${tagRefText(tag)} has new discussion comments — get_comments {tag: ${JSON.stringify(tag.slug)}}`), edit: false, seen: tagNames(tag) };
}

/** A `tagCreated` item, with the page's creation time; the site's feed holds no admin-only page (its query keeps the default view). */
function createdTag(raw: (RawTagRef & { createdAt?: string }) | null | undefined, loss: Losses): Shown | undefined {
  const tag = maskTagRef(tagSurfaced(raw) ? raw : null);
  if (tag.hidden) {
    loss.dropped++;
    return undefined;
  }
  const created = raw?.createdAt === undefined ? "" : ` · ${instant(raw.createdAt)}`;
  return { render: fixed(`• new tag ${tagRefText(tag)}${tag.wikiOnly ? " · wiki-only page" : ""}${created}`), edit: false, seen: tagNames(tag) };
}

/**
 * A `tagRevised` or `tagRevision` item: an edit of a wiki page's own text.
 * `wiki_activity` names the editor; the forum's change count is printed when it gave numbers (C-CHANGEMETRICS). Recent discussion
 * leaves out an edit of an admin-only page, as the site's item does; the site's wiki activity feed shows one.
 */
function wikiEdit(raw: RawWikiEdit | null | undefined, feed: CutoffFeed, loss: Losses): Shown | undefined {
  const withEditor = feed === "wiki_activity";
  const shown = raw != null && (withEditor || tagSurfaced(raw.tag));
  const edited = raw == null || !shown ? undefined : wikiEditPage({ collectionName: "Tags", tag: raw.tag });
  if (raw == null || edited === undefined) {
    loss.dropped++;
    return undefined;
  }
  const facts = ["wiki edit", tagRefText(edited.page), `revision_id ${raw._id}`, instant(raw.editedAt)];
  const seen = tagNames(edited.page);
  if (withEditor) {
    const editor = authorOf(raw.user ?? null, { hideAuthor: false });
    facts.push(`by ${personText(editor)}`);
    seen.push(...personNames(editor));
  }
  const { added, removed } = raw.changeMetrics ?? {};
  if (typeof added === "number" || typeof removed === "number") {
    facts.push(`forum change count +${fmtInt(added ?? 0)}/−${fmtInt(removed ?? 0)} chars`);
  }
  return { render: fixed(`• ${facts.join(SEP)}`), edit: true, seen };
}

/** A `tagDiscussionComment` item: a comment on a wiki page that is public, on a page that is public. */
function wikiComment(raw: RawCommentList | null | undefined, loss: Losses): Shown | undefined {
  if (raw == null || !commentPublic(raw) || !tagPublic(raw.tag)) {
    loss.dropped++;
    return undefined;
  }
  const rec = toCommentRecord(raw);
  return { render: fixed(commentBlock(rec, LIST_COMMENT)), edit: false, seen: commentNames(rec) };
}

/** The item as shown, or `undefined` when it is dropped (a type that is not rendered, or a row the visibility rules hide) or `af_only` filters it out. */
function shownItem(feed: CutoffFeed, item: RawFeedItem, afOnly: boolean, loss: Losses): Shown | undefined {
  if (feed === "recent_discussion") {
    switch (item.type) {
      case "postCommented": return discussedPost(item.postCommented, afOnly, loss);
      case "shortformCommented": return discussedTakes(item.shortformCommented, afOnly, loss);
      case "tagDiscussed": return discussedPage(item.tagDiscussed, loss);
      case "tagRevised": return wikiEdit(item.tagRevised, feed, loss);
    }
  } else {
    switch (item.type) {
      case "tagCreated": return createdTag(item.tagCreated, loss);
      case "tagRevision": return wikiEdit(item.tagRevision, feed, loss);
      case "tagDiscussionComment": return wikiComment(item.tagDiscussionComment, loss);
    }
  }
  // `subscribeReminder`, `meetupsPoke` and any type the forum adds later are not rendered.
  loss.dropped++;
  return undefined;
}

/**
 * One raw page. `recent_discussion` asks for at most 20 items (the forum's own page cap); the first page is sent with neither
 * `cutoff` nor `offset`, a later one with the `cutoff` and `endOffset` the page before answered, never with `cutoff: null`.
 */
async function readPage(feed: CutoffFeed, limit: number, at: PageAt, ctx: CallContext, svc: Services): Promise<RawFeedPage> {
  const task = `reading the ${feed} feed`;
  // The forum pins items at fixed positions of recent_discussion (a subscribe reminder at 6) and takes a page's cutoff from its last
  // other item (feedUtil.ts mergeFeedQueries): a page of 1 holding only a pinned one comes back with cutoff null, which reads as
  // the end. Pinned items are never adjacent, so a page of 2 always holds another; only `limit` of them are shown.
  const size = feed === "recent_discussion" ? Math.max(2, Math.min(limit, FEED_LIMITS.recent_discussion)) : limit;
  const o = feedOp(feed, at.cutoff === null ? { limit: size } : { limit: size, cutoff: at.cutoff, offset: at.endOffset });
  const data = aliasData(await svc.gql([o], ctx, task), o.alias, task, ctx);
  const page = isRecord(data) ? data : {};
  // A cutoff the forum sent that can't be used (forum/dates.ts) can't be sent back: the feed can be read no further, which is not its end.
  const unsendable = page.cutoff != null && !(typeof page.cutoff === "string" && Number.isFinite(Date.parse(page.cutoff)));
  const cutoff = unsendable ? null : (page.cutoff as string | null | undefined) ?? null;
  return { cutoff, endOffset: typeof page.endOffset === "number" ? page.endOffset : 0, results: rowsOf<RawFeedItem>(page), ...(unsendable && { unsendable: true as const }) };
}

/**
 * `recent_discussion` and `wiki_activity`, in the forum's order. The `feed` state names the raw page that holds the next item
 * (its `cutoff` and `endOffset`, as the page before answered them) and the position of that item among the page's shown items; a
 * page used up goes on at the next raw page, and the feed has ended when the forum answers `cutoff: null`. Every raw page after the
 * first is optional: it is read only while the call may start a request, else the page ends `stopped`; a later page that fails
 * with a forum failure is a `Partial:` line and the cursor goes on at that page.
 */
async function cutoffFeedListing(feed: CutoffFeed, plan: Plan, start: StreamState | undefined, ctx: CallContext, svc: Services): Promise<Listing> {
  const first: StreamState = start ?? { kind: "feed", shown: 0, cutoff: null, endOffset: 0, index: 0 };
  if (first.kind !== "feed") throw internalError("get_feed", `start state of kind ${first.kind} for the ${feed} feed`);
  const s0 = first.shown;
  const loss: Losses = { dropped: 0, filtered: 0 };
  const shown: Shown[] = [];
  /** `after[i]` continues right after `shown[i]`; there is none after the last item of a feed that has ended. */
  const after: (FeedState | undefined)[] = [];
  const stateOf = (at: PageAt, index: number): FeedState => ({ kind: "feed", shown: s0 + shown.length, ...at, index });

  let at: PageAt = { cutoff: first.cutoff, endOffset: first.endOffset };
  let index = first.index;
  let resume: FeedState | undefined;
  let ended = false;
  let endLine: string | undefined;
  let stopped: StopReason | undefined;
  let failure: ToolError | undefined;
  let checked = 0;

  paging: for (let pages = 0; ; pages++) {
    if (pages > 0 && !ctx.mayStartRequest()) {
      stopped = ctx.stopped;
      resume = stateOf(at, 0);
      break;
    }
    let page: RawFeedPage;
    try {
      page = await readPage(feed, plan.limit, at, ctx, svc);
    } catch (e) {
      // The call's first page is its subject: its failure is the call's. A later page that cannot start (the 40 s mark passed while
      // it waited for the transport, or before its transport retry) ends the page as `stopped`; any other failure of a later page,
      // a transient failure after its retry included (a retry is not charged to the cap), is a `Partial:` line when it is a forum
      // failure (as in find, search, list_comments, list_posts and get_links); a bad request or a bug stays the call's error.
      if (pages === 0) throw e;
      if (e instanceof CallStopped) stopped = e.reason;
      else if (isForumFailure(e)) failure = e;
      else throw e;
      resume = stateOf(at, 0);
      break;
    }
    // The rows up to the previous page's last item, on a page resumed inside this raw page, were checked by that page: what they
    // lost is not this page's (af_only's note counts only its own share).
    const items: Shown[] = [];
    const earlier: Losses = { dropped: 0, filtered: 0 };
    for (const item of page.results) {
      const shownNow = shownItem(feed, item, plan.afOnly, items.length < index ? earlier : loss);
      if (shownNow != null) items.push(shownNow);
    }
    checked += page.results.length - Math.min(index, items.length);
    const next: PageAt = { cutoff: page.cutoff, endOffset: page.endOffset };
    // A page answered with the cutoff and endOffset it was asked for would be asked for again, and again (from the raw-response
    // cache, which costs no request, so the cap never ends it): the feed can be read no further (the documented forum never does
    // this; trust but verify). Only an anchored page (sent with a cutoff) can repeat.
    const repeated = at.cutoff !== null && next.cutoff === at.cutoff && next.endOffset === at.endOffset;
    const over = feedEnded(page.cutoff) || repeated;
    for (let j = index; j < items.length; j++) {
      shown.push(items[j]!);
      const last = j === items.length - 1;
      const state = last ? (over ? undefined : stateOf(next, 0)) : stateOf(at, j + 1);
      after.push(state);
      if (shown.length === plan.limit && !last) {
        resume = state;
        break paging;
      }
    }
    if (over) {
      ended = true;
      resume = undefined;
      if (page.unsendable) endLine = UNSENDABLE_CUTOFF;
      if (repeated) {
        endLine = REPEATED_PAGE;
        svc.log.debug("get_feed a raw page repeated by the forum", { items: page.results.length });
      }
      break;
    }
    // The page is used up: the feed goes on at the next raw page, which is read now only while the page wants more items.
    resume = stateOf(next, 0);
    if (shown.length >= plan.limit) break;
    at = next;
    index = 0;
  }

  if (loss.dropped > 0) svc.log.debug("get_feed rows dropped by the re-checks", { dropped: loss.dropped });
  const notes: string[] = [];
  if (shown.some((s) => s.edit)) notes.push(CAVEAT["C-CHANGEMETRICS"]);
  // A page a failed later page ended is short because of the failure, which its Partial line says: no note says why else.
  if (!ended && shown.length > 0 && shown.length < plan.limit && failure === undefined) {
    // af_only's own share: the items it kept and removed, not the ones left out before it (visibility, no comment listed).
    notes.push(loss.filtered > 0 ? filterKeptNote("af_only", shown.length, shown.length + loss.filtered, "items") : SHORT_PAGE_NOTE);
  }
  return {
    items: shown.map((s) => s.render), headers: shown.map((s) => s.header), posts: shown.some((s) => s.post === true), seen: shown.flatMap((s) => s.seen), first, stateAt: (n) => (n === 0 ? first : after[n - 1]!),
    ...(resume !== undefined && { resume }), ...(endLine !== undefined && { endLine }), ...(stopped !== undefined && { stopped }),
    drift: false, checked, notes, ...(failure !== undefined && { partial: partialLine(`${feed} items after ${fmtInt(s0 + shown.length)}`, failure) }),
  };
}

// the whole-list feeds: popular_comments, this_week, dialogues and best_of

type SetFeed = Extract<FeedName, "popular_comments" | "this_week" | "dialogues" | "best_of">;

/** One Annual Review winner as the forum lists it; `post` is `null` when the forum's access check refuses it. */
interface RawWinner {
  postId: string;
  reviewYear: number;
  reviewRanking: number;
  post: RawPostCard | null;
}

/** The one request of a whole-list feed, which the transport keeps for the feed's TTL (2 minutes, an hour for `best_of`): the rows as the forum answered them. */
async function readSet<T>(feed: SetFeed, ctx: CallContext, svc: Services): Promise<T[]> {
  const task = `reading the ${feed} feed`;
  const o = feedOp(feed, {});
  return rowsOf<T>(aliasData(await svc.gql([o], ctx, task), o.alias, task, ctx));
}

/**
 * One page of a whole-list feed: `kept` is the visible set in the order the feed shows it, paged as a `list`. `fetched` is
 * the number of rows the forum answered: exactly the most this server asks for means the feed may go on past them, so the last
 * page ends `more may exist` and not `End of results`.
 */
function setListing<T>(
  feed: SetFeed, fetched: number, kept: readonly T[], afLeftOut: number, start: StreamState | undefined, plan: Plan,
  item: { idOf: (row: T) => string; timeOf: (row: T) => number; render: (row: T) => Render; posts: boolean },
): Listing {
  if (start !== undefined && start.kind !== "list") throw internalError("get_feed", `a ${start.kind} state for the ${feed} feed`);
  const page = listPage(kept, start, plan.limit, item.idOf, item.timeOf);
  const first: StreamState = start ?? { kind: "list", shown: 0, index: 0 };
  const resume = page.ended ? undefined : page.after.at(-1);
  const startAt = page.after.length === 0 ? kept.length : (page.after[0] as { index: number }).index - 1;
  const most = FEED_LIMITS[feed];
  return {
    items: page.items.map(item.render), posts: item.posts && page.items.length > 0, first, stateAt: (n) => (n === 0 ? first : page.after[n - 1]!),
    ...(resume !== undefined && { resume }), ...(page.ended && fetched === most && { endLine: endMostReturned(most) }),
    drift: feed === "popular_comments", checked: page.items.length, afLeftOut, leftAfter: (n) => Math.max(0, kept.length - startAt - n), notes: page.driftNote === undefined ? [] : [page.driftNote],
  };
}

/** `popular_comments`: the comments that are public, in the forum's mix of karma and age, in the list form. */
async function popularCommentsListing(plan: Plan, start: StreamState | undefined, ctx: CallContext, svc: Services): Promise<Listing> {
  const rows = await readSet<RawCommentList>("popular_comments", ctx, svc);
  const { keep, log, afLeftOut } = keeper<RawCommentList>(plan, (row) => commentPublic(row), (row) => row.af, svc);
  const kept = rows.filter(keep);
  log();
  return setListing("popular_comments", rows.length, kept, afLeftOut(), start, plan, {
    idOf: (row) => row._id, timeOf: (row) => Date.parse(row.postedAt), render: (row) => fixed(commentBlock(toCommentRecord(row), LIST_COMMENT)), posts: false,
  });
}

/**
 * `this_week` and `dialogues`: the posts `visible` says are public, in the forum's order; every row is checked
 * here.
 */
async function postSetListing(
  feed: "this_week" | "dialogues", visible: (row: RawPostCard) => boolean, plan: Plan, start: StreamState | undefined, ctx: CallContext, svc: Services,
): Promise<Listing> {
  const rows = await readSet<RawPostCard>(feed, ctx, svc);
  const { keep, log, afLeftOut } = keeper<RawPostCard>(plan, visible, (row) => row.af, svc);
  const kept = rows.filter(keep);
  log();
  return setListing(feed, rows.length, kept, afLeftOut(), start, plan, {
    idOf: (row) => row._id, timeOf: (row) => Date.parse(row.postedAt), render: (row) => compact(toPostRecord(row)), posts: true,
  });
}

/**
 * `best_of`: the winners whose post is public, by review year (`new`: the latest first, `old`: the earliest first),
 * then by rank, in the forum's order for equal ones (the forum sorts by the time of its batch, and `sort` is stable). The
 * dates filter the post's `postedAt`. Only winners whose post is public are listed.
 */
async function bestOfListing(plan: Plan, start: StreamState | undefined, ctx: CallContext, svc: Services): Promise<Listing> {
  const rows = await readSet<RawWinner>("best_of", ctx, svc);
  const { keep, log, afLeftOut } = keeper<RawWinner>(plan, (w) => postListable(w.post), (w) => w.post?.af === true, svc);
  const { start: from, endExclusive } = plan.range;
  const inRange = (postedAt: string): boolean => {
    const ms = Date.parse(postedAt);
    return (from === undefined || ms >= from) && (endExclusive === undefined || ms < endExclusive);
  };
  const dir = plan.sort === "old" ? 1 : -1;
  // The date range first, so `afLeftOut` counts only the winners in range.
  const kept = rows
    .filter((w) => w.post === null || inRange(w.post.postedAt))
    .filter(keep)
    .flatMap((w) => (w.post === null ? [] : [{ year: w.reviewYear, rank: w.reviewRanking, post: w.post }]))
    .sort((a, b) => dir * (a.year - b.year) || a.rank - b.rank);
  log();
  return setListing("best_of", rows.length, kept, afLeftOut(), start, plan, {
    idOf: (w) => w.post._id, timeOf: (w) => Date.parse(w.post.postedAt), render: (w) => compact(toPostRecord(w.post)), posts: true,
  });
}

/** The page of `feed` from `start`. */
function listingFor(feed: ListingFeed, plan: Plan, start: StreamState | undefined, ctx: CallContext, svc: Services): Promise<Listing> {
  switch (feed) {
    case "frontpage": return frontpageListing(plan, start, ctx, svc);
    case "quick_takes": return quickTakesListing(plan, start, ctx, svc);
    case "recent_discussion":
    case "wiki_activity": return cutoffFeedListing(feed, plan, start, ctx, svc);
    case "popular_comments": return popularCommentsListing(plan, start, ctx, svc);
    case "this_week": return postSetListing(feed, (row) => postListable(row) && !row.isEvent, plan, start, ctx, svc);
    case "dialogues": return postSetListing(feed, (row) => postListable(row), plan, start, ctx, svc);
    case "best_of": return bestOfListing(plan, start, ctx, svc);
  }
}

/** The caveats a feed's page always carries; a listing adds the ones its items call for. */
function caveatsOf(feed: ListingFeed, afOnly: boolean): string[] {
  switch (feed) {
    case "frontpage": return [CAVEAT["C-FRONTPAGE-APPROX"], CAVEAT["C-COUNTER"]];
    case "quick_takes": return [];
    case "recent_discussion": return [CAVEAT["C-COUNTER"]];
    case "wiki_activity": return [];
    case "popular_comments": return [staleCacheCaveat(5), ...(afOnly ? [POPULAR_AF_WINDOW] : [])];
    case "this_week":
    case "best_of": return [CAVEAT["C-COUNTER"]];
    case "dialogues": return [staleCacheCaveat(10), CAVEAT["C-COUNTER"]];
  }
}

// the page

interface PageInput {
  plan: Plan;
  /** The cursor's state; undefined on page 1. */
  state?: CursorState;
  from?: number;                    // a first item sliced on the previous page resumes at this offset
  tail?: string;                    // the item's text just before that offset (`cutTail`)
  echo: CallContext;                // its `given` decides the request echo's `(default)` marks
  args: Record<string, unknown>;
  effective: Record<string, unknown>;
}

/** The feed-window template: the feed's window, and for `best_of` the posting dates asked for. */
function emptyFeed(plan: Plan): string {
  const period = plan.feed === "best_of" ? periodText(plan.range) : undefined;
  const { window } = FEED_TEXT[plan.feed];
  return emptyText({ kind: "feed", feed: plan.feed, window: period === undefined ? window : `${window}, ${period}` });
}

/** The request echo: the feed, `best_of`'s order and range, `af_only` (and `extra`, what the page found about it), the limit, and last the feed's definition. */
function requestEcho(input: PageInput, extra: readonly string[] = []): string[] {
  const { plan, echo } = input;
  const out = [`feed ${plan.feed}`];
  if (plan.feed === "best_of") {
    out.push(setting(echo, "sort", plan.sort), ...dateEchoes(plan.range));
  }
  if (plan.afOnly) out.push(setting(echo, "af_only", true));
  // Wiki items have no AF status, so `af_only` keeps every one of them and the echo says so.
  if (plan.afOnly && plan.feed === "recent_discussion") out.push("af_only does not apply to wiki pages");
  out.push(...extra);
  if (plan.feed !== "spotlight") out.push(setting(echo, "limit", plan.limit));
  out.push(FEED_TEXT[plan.feed].definition);
  return out;
}

/** One page: the listing, its items, and the footer that continues it. */
async function pageOf(input: PageInput, maxTokens: number, ctx: CallContext, svc: Services): Promise<ToolOutput> {
  const { plan, state } = input;
  const feed = plan.feed;
  if (feed === "spotlight") return spotlightPage(input, maxTokens, ctx, svc);
  const main = await listingFor(feed, plan, state?.streams[0], ctx, svc);
  const shown0 = main.first.shown;
  const count = main.items.length;
  const goesOn = main.resume !== undefined;

  const head: string[] = main.posts ? [postLinksLine()] : [];
  if (count === 0) {
    // A page with no items that still has a cursor never uses empty-result wording.
    if (goesOn) {
      if (main.checked > 0) head.push(emptyText({ kind: "scan", checked: main.checked }));
    } else if (shown0 === 0 && plan.afOnly && (main.afLeftOut === undefined || main.afLeftOut > 0)) {
      // af_only listed nothing: the filter's wording (before any end line), not the empty-window one.
      head.push(emptyText({ kind: "filtered", items: "items", filters: "af_only" }));
    } else if (shown0 === 0 && main.endLine === undefined) {
      head.push(emptyFeed(plan));
    }
  }

  // The cut item resumes only when this page's first item is still the one that was cut (`resumesCut`). Item 0 prints every name
  // in full, so its text is the same on every page; the feed's Request line names no one. The names the items print in full
  // outside compact records (comment headers, quick-take owners, wiki pages and editors) are seen, wherever they stand on the page.
  const first = main.items[0]?.(NameRegistry.empty()).text;
  const resumes = input.from !== undefined && first !== undefined && resumesCut(first, input.from, input.tail);
  if (input.from !== undefined && first !== undefined && !resumes) head.push(CUT_ITEM_CHANGED);
  const items: PageItem[] = namedItems(main.items, (render, names) => render(names), { firstFull: true, resumed: resumes && input.from! > 0, seed: seenAll(NameRegistry.empty(), main.seen ?? []) })
    .map((item, j) => {
      const header = j === 0 && resumes ? main.headers?.[j] : undefined;
      return { ...item, ...(j === 0 && resumes && { from: input.from }), ...(header !== undefined && { header }) };
    });
  const position = count === 0 ? undefined : (c: Consumed): string => {
    const touched = Math.max(1, Math.min(c.items, count) + (c.sliceTo === undefined ? 0 : 1));
    return positionText(UNIT, shown0 + 1, shown0 + touched);
  };

  const footerFor = (c: Consumed): Footer => {
    const n = Math.min(c.items, count);
    const cursorAt = (at: StreamState, from?: number, tail?: string): string => {
      const data = { ...(from !== undefined && { from }), ...(tail !== undefined && { tail }), ...(plan.after !== undefined && { after: plan.after }) };
      return mint(svc, "get_feed", input.args, input.effective, { streams: [at], current: 0, ...(Object.keys(data).length > 0 && { data }) });
    };
    const drift = main.drift ? { drift: true as const } : {};
    const more = (cursor: string, shown: number): Footer =>
      ({ kind: "more", tool: "get_feed", cursor, next: nextText(UNIT, shown0 + shown + 1, shown0 + shown + Math.max(1, Math.min(plan.limit, main.leftAfter?.(shown) ?? Infinity))), ...drift });
    // The page ends inside the feed (the budget cut it): the cursor continues after the items shown whole, or inside the sliced one.
    if (n < count) {
      const from = c.sliceTo;
      const tail = from === undefined ? undefined : cutTail(items[n]!.text, from);
      return more(cursorAt(main.stateAt(n), from, tail), n);
    }
    if (main.resume !== undefined) {
      const cursor = cursorAt(main.resume);
      if (main.stopped !== undefined) return { kind: "stopped", why: main.stopped, tool: "get_feed", cursor, ...drift };
      return more(cursor, count);
    }
    return main.endLine !== undefined ? { kind: "reachable", reason: main.endLine } : { kind: "end" };
  };

  const specOf = (list: readonly PageItem[], partial?: string): PageSpec => ({
    tool: "get_feed", subject: feed, request: requestEcho(input), ...(position !== undefined && { position }),
    oneItem: shown0 === 0 && count === 1 && !goesOn, notes: [...caveatsOf(feed, plan.afOnly), ...main.notes, ...(partial === undefined ? [] : [partial])], head,
    items: list,
  });
  if (main.partial === undefined) return reply(specOf(items), maxTokens, svc, footerFor);
  // A later raw page that failed: its Partial line is printed only when the page shows every item it read (the last one may be
  // cut: left out, the item could fit whole and the page would stop on the failure without saying so). A page max_tokens cuts
  // before that point keeps the items that fit with the line, continues after its last one, as any cut page, and leaves it out.
  const trial = renderPage(specOf(items, main.partial), maxTokens, TRIAL_NONCE, () => ({ kind: "end" })).consumed;
  const whole = Math.min(trial.items, count);
  const touched = whole + (trial.sliceTo !== undefined && whole < count ? 1 : 0);
  if (touched === count) return reply(specOf(items, main.partial), maxTokens, svc, footerFor);
  if (touched === 0) return reply(specOf(items), maxTokens, svc, footerFor);
  return reply(specOf(items.slice(0, touched)), maxTokens, svc, footerFor, true);
}

/** The nonce of a trial render, whose text is never sent. */
const TRIAL_NONCE = "000000";

// the spotlight

/** The home page's current featured item as the forum answers it: the one of `post`, `sequence` and `tag` that `documentType` names is filled. */
interface RawSpotlight {
  documentType: string;
  customTitle: string | null;
  customSubtitle: string | null;
  lastPromotedAt: string;
  post: RawPostCard | null;
  sequence: RawSeqCard | null;
  tag: RawTagCard | null;
}

/**
 * What the spotlight page shows: the lines before its record, the record (none when the page says why), the notes and what it adds
 * to the request echo. `version` is the record's version for the `slice` state, given with the record only.
 */
interface Featured {
  head: string[];
  text?: string;
  notes: string[];
  echo: string[];
  version?: string;
}

/**
 * The featured document as its record with its AF status, which a wiki page does not have; `undefined` when the
 * visibility rules mask it, its join came back `null`, or its type is not one of the three. An unlisted post and a hidden
 * sequence are public: their records carry the flag.
 */
function featuredRecord(s: RawSpotlight): { text: string; af?: boolean } | undefined {
  switch (s.documentType) {
    case "Post": return postPublic(s.post) ? { text: postLine(toPostRecord(s.post)), af: s.post.af } : undefined;
    case "Sequence": return sequencePublic(s.sequence) ? { text: sequenceLine(toSequenceRecord(s.sequence)), af: s.sequence.af } : undefined;
    case "Tag": return tagPublic(s.tag) ? { text: tagCard(toTagRecord(s.tag), { excerpt: true }) } : undefined;
    default: return undefined;
  }
}

/** `Spotlight "<title>" · "<subtitle>" · promoted <day>`; the title and subtitle are single-line forum text, and a missing one is left out. */
function spotlightLine(s: RawSpotlight): string {
  const title = oneLine(s.customTitle, CONFIG.render.caps.title);
  const subtitle = oneLine(s.customSubtitle, CONFIG.render.caps.title);
  return [`Spotlight${title === "" ? "" : ` ${inQuotes(title)}`}`, ...(subtitle === "" ? [] : [inQuotes(subtitle)]), `promoted ${day(s.lastPromotedAt)}`].join(SEP);
}

/** The spotlight as `data` answered it (`null`: there is none): the empty-feed template, a refusal that names nothing, or its title line and record. */
function featuredPage(data: unknown, plan: Plan, svc: Services): Featured {
  if (!isRecord(data)) return { head: [emptyFeed(plan)], notes: [], echo: [] };
  const s = data as unknown as RawSpotlight;
  const record = featuredRecord(s);
  if (record === undefined) {
    svc.log.debug("get_feed rows dropped by the re-checks", { dropped: 1 });
    return { head: [SPOTLIGHT_HIDDEN], notes: [], echo: [] };
  }
  if (plan.afOnly && record.af === false) return { head: [SPOTLIGHT_NOT_AF], notes: [], echo: [] };
  // A wiki page has no AF status, so `af_only` keeps it and the echo says so.
  const echo = plan.afOnly && record.af === undefined ? ["af_only does not apply to wiki pages"] : [];
  // The record's version is its kind of document and the time it was last promoted: another item, or the same one promoted again, is another text.
  return { head: [spotlightLine(s)], text: record.text, notes: [CAVEAT["C-COUNTER"]], echo, version: `${s.documentType}@${s.lastPromotedAt}` };
}

/**
 * `spotlight`: one item, paged as a `slice` of its text in case it does not fit; the page repeats the title
 * line. This server keeps the forum's answer for 30 minutes, so a continuation normally reads the same item. When the spotlight
 * changed in between (the cursor lives longer), the stored character offset belongs to another text: the slice stores the item's
 * version, and a different one starts the new item again from its beginning, with a note.
 */
async function spotlightPage(input: PageInput, maxTokens: number, ctx: CallContext, svc: Services): Promise<ToolOutput> {
  const { plan, state } = input;
  const stored = state?.streams[0];
  if (stored !== undefined && stored.kind !== "slice") throw internalError("get_feed", `a ${stored.kind} state for the spotlight`);
  const task = "reading the spotlight";
  const o = feedOp("spotlight", {});
  const page = featuredPage(aliasData(await svc.gql([o], ctx, task), o.alias, task, ctx), plan, svc);
  const changed = stored?.version !== undefined && page.version !== undefined && stored.version !== page.version;
  const start = changed ? undefined : stored;
  const all: PageItem[] = page.text === undefined ? [] : [{ text: page.text }];
  const slice = slicePosition(all, start);
  const footerFor = (c: Consumed): Footer => {
    const next = sliceAfter(c, slice.start, all.length, page.version);
    if (next === undefined) return { kind: "end" };
    const cursor = mint(svc, "get_feed", input.args, input.effective, { streams: [next], current: 0 });
    return { kind: "more", tool: "get_feed", cursor, next: slice.next(c) };
  };
  return reply(
    {
      tool: "get_feed", subject: "spotlight", request: requestEcho(input, page.echo), ...(slice.position !== undefined && { position: slice.position }),
      notes: page.notes, head: [...page.head, ...(changed ? [SPOTLIGHT_CHANGED] : [])], items: slice.items,
    },
    maxTokens, svc, footerFor,
  );
}

// first page and continuation

async function firstPage(p: GetFeedParams, ctx: CallContext, svc: Services): Promise<ToolOutput> {
  const feed = p.feed;
  if (feed === undefined) throw internalError("get_feed", "no feed");
  refuse(feed, p.af_only, ctx);
  const range = rangeOf(feed, p.date_from, p.date_to, svc.now());
  const args = givenArgs(p, ctx);
  const plan: Plan = { feed, afOnly: p.af_only, sort: p.sort, limit: p.limit, range, ...(feed === "frontpage" && { after: frontpageAfter(svc.now()) }) };
  return pageOf({ plan, echo: ctx, args, effective: getFeedEffective(p, feed) }, p.max_tokens, ctx, svc);
}

async function continuation(entry: CursorEntry, p: GetFeedParams, ctx: CallContext, svc: Services): Promise<ToolOutput> {
  const stored = entry.effective as { feed: FeedName; af_only: boolean; sort: "new" | "old"; limit?: number };
  const first = entry.args as Partial<GetFeedParams>;
  refuse(stored.feed, p.af_only, ctx);
  checkContinuation(entry, getFeedEffective(p, p.feed ?? stored.feed), ctx);
  // The period is computed again with the current time (the clamp may move); pages already shown are not affected.
  const range = rangeOf(stored.feed, first.date_from, first.date_to, svc.now());
  const data = entry.state.data;
  const from = isRecord(data) && typeof data.from === "number" ? data.from : undefined;
  const tail = isRecord(data) && typeof data.tail === "string" ? data.tail : undefined;
  const after = isRecord(data) && typeof data.after === "string" ? data.after : undefined;
  const plan: Plan = { feed: stored.feed, afOnly: stored.af_only, sort: stored.sort, limit: stored.limit ?? p.limit, range, ...(after !== undefined && { after }) };
  return pageOf(
    {
      plan, state: entry.state, ...(from !== undefined && { from }), ...(tail !== undefined && { tail }),
      ...resumedFrom(entry, ctx),
    },
    p.max_tokens, ctx, svc,
  );
}

// the tool

const schema = z.strictObject({
  feed: P.feed().optional(),
  af_only: P.flag("af_only"),
  date_from: P.dateFrom().optional(),
  date_to: P.dateTo().optional(),
  sort: P.sort("get_feed"),
  limit: P.limit(),
  cursor: P.cursor().optional(),
  max_tokens: P.maxTokens(),
});

export const tool: ToolDef<GetFeedParams> = {
  name: "get_feed",
  title: TITLE,
  description: `${DESCRIPTION_QUOTE}\n\n${FORUM_TEXT}`,
  schema,
  required: ["feed"],
  run(p, ctx, svc) {
    const entry = openContinuation("get_feed", p.cursor, svc);
    return entry === undefined ? firstPage(p, ctx, svc) : continuation(entry, p, ctx, svc);
  },
};

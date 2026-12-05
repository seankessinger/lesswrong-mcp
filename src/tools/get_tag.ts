// Layer 2. The `get_tag` tool: a wiki page and its top posts in one call. Request 1 reads the page with TAG_FULL through
// the resolution aliases (a slug: `tagBySlug` and `TagPreview`; an id: `tag` and `multiDocument`), which is also its
// visibility check: `ids/resolve` reads it, so its outcomes, error wording, eviction and negative cache are
// resolve's, and the alias that answers `app.missing_document` is the expected miss. A lens slug or id opens that lens; a
// summary id opens what it summarizes (the page, or a lens's own summary its lens), with the page joined in the same request.
// Request 2, for the confirmed page: its tagged posts (re-checked), its discussion count, its Arbital relations (one
// `tag(_id)` each) and, for a core tag whose grouping is not cached, the grouping. Once the page is confirmed, a part
// that fails is a `Partial:` line; a deadline stop shows request 1's page and continues as page 1 again.
// Page 1 reserves the header, the posts and the grouping preview first (the posts always appear on page 1) and gives the
// summaries and the text the rest (posts' excerpts dropped for room are said once, with the list_posts call that prints
// them); the text continues with a `slice` cursor that re-reads the page by request 1 alone. The posts continue through a
// minted `list_posts` cursor (an `offset` state for `top`/`tag_relevance`, a `keyset` state for `new`/`old`), the grouping
// through a minted `list_tags` cursor (a `list` state at index 10).
import { z } from "zod";
import { CONFIG } from "../config";
import { recheck } from "../domain/filters";
import { matchInText, processBody, sliceSection, type ProcessedBody } from "../domain/markdown";
import { toPostRecord } from "../domain/posts";
import { likersOf } from "../domain/reactions";
import { pageType } from "../domain/tags";
import { absoluteLinks, tagUrl } from "../domain/urls";
import { maskTagRef, pageOf, postPublic, tagPublic, visibleChildren } from "../domain/visibility";
import { badInput, internalError, isToolError, notFound } from "../errors";
import { DISCUSSION_LIMIT, getTagRequest1Ops, getTagRequest2Ops, POSTS_SPARE, type TagPostsOrder } from "../forum/templates/get_tag";
import { isEntityId, parseRef } from "../ids/parse";
import { echoOf, readResolution, rememberResolution, resolvedFrom, throwRemembered } from "../ids/resolve";
import { boundaryAfter, fingerprint, sliceAfter, slicePosition } from "../paging/pager";
import { FORUM_TEXT, P } from "../params/vocabulary";
import { estimateTokens } from "../render/budget";
import { fitsWhole } from "../render/layout";
import { CAVEAT, emptyText, FLAG, fmtInt, matchLine, partialLine, postLinksLine } from "../render/messages";
import { seenAll, type NameRegistry, type Named } from "../render/names";
import { compactPostLine, counted, matchHitItem, postExcerptText, quote, tagNames, tagRefText, textOutlineLine } from "../render/records";
import { day } from "../text/dates";
import { blockText, oneLine } from "../text/sanitize";
import type {
  AliasResults, ArbitalRelation, CallContext, Consumed, CursorEntry, CursorState, Footer, PageItem, PageSpec, ParsedRef, PublicTagId,
  RawLensRef, RawMdocRef, RawPostCard, RawTagFull, RawTagRef, Resolved, Services, StopReason, StreamState, ToolDef, ToolOutput,
  VisibleTagRef,
} from "../types";
import {
  callText, checkContinuation, givenArgs, handOffCall, isRecord, mint, openContinuation, reply, requestNames, resumedFrom, rowsOf, setting,
} from "./common";
import { listPostsEffective, tool as listPostsTool, type ListPostsParams } from "./list_posts";
import { listTagsEffective, tool as listTagsTool, type ListTagsParams } from "./list_tags";
import { aliasPart, loadCoreGrouping, partOf, send, type TagSet } from "./loaders";
import { inQuotes, SEP } from "../text/format";

type GetTagParams = {
  tag?: string; section?: number; match?: string; sort: "top" | "tag_relevance" | "new" | "old"; limit: number; af_only: boolean;
  cursor?: string; max_tokens: number;
};

type Sort = GetTagParams["sort"];
type SliceState = Extract<StreamState, { kind: "slice" }>;
type ListState = Extract<StreamState, { kind: "list" }>;
/** A text as request 1 selects it (`contents { markdown version editedAt }`, or a page's `description`). */
type TextField = { markdown: string | null; version: string; editedAt: string };
type Summary = RawTagFull["summaries"][number];
/** The parent lens of a lens's own summary, as request 1 selects it. */
type ParentLens = RawLensRef & { contents?: TextField | null; textLastUpdatedAt?: string | null; summaries?: Summary[] | null; parentTag: RawTagFull | null };
/** A lens or summary as request 1 selects it (`m`, or `TagPreview`'s `lens`): MDOC_REF with its text, summaries and page. */
type MdocDoc = Omit<RawMdocRef, "parentTag" | "parentLens"> & {
  contents?: TextField | null; textLastUpdatedAt?: string | null; summaries?: Summary[] | null; parentTag: RawTagFull | null; parentLens: ParentLens | null;
};

const TITLE = "What does the wiki say, and what are the top posts?";
/** The tool description, verbatim. */
const DESCRIPTION_QUOTE =
  "A tag or wiki page: its text and top posts in one call. tag = id, URL (Arbital's too) or exact slug; earlier slugs, Arbital ids and lens slugs work; a lens slug opens that lens (an extra tab of the page), a summary_id the page or lens it summarizes. limit counts posts. Returns the page type (tag, core tag, wiki-only page, which the site doesn't offer as a tag, though it can hold posts, or placeholder page), its discussion count (read it with get_comments tag=...), the wiki text as Markdown (long pages: an outline and section=<number>; match=<text> keeps only the paragraphs containing it as whole words, case and accents ignored, punctuation read as a space), and limit tagged posts by sort: top (karma), tag_relevance (strength of tagging), new, old (the site's own order is not known). When there are at least limit + 5 tagged posts, the header gives the forum's count. af_only applies to the posts.";

const PAGE_TASK = "reading the wiki page";
/** The share of page 1 its head must leave free; posts past it go to the list_posts hand-off (see `tagPage`). */
const HEAD_RESERVE = 0.1;
const PARTS_TASK = "reading the wiki page's posts, discussion and related pages";
/** The `Partial:` section of each part of request 2. */
const SECTION = {
  posts: "tagged posts",
  discussion: "discussion count",
  grouping: "tags grouped under this core tag",
  arbital: "related Arbital pages",
} as const;

const NAME_CAP = CONFIG.render.caps.name;
const VERSION_CAP = CONFIG.render.caps.version;
/** The grouping preview shows this many tags; `list_tags` continues at this index. */
const PREVIEW_TAGS = 10;
/** The `sortedBy` each sort sends. */
const SORTED_BY: Readonly<Record<Sort, TagPostsOrder>> = { top: "top", tag_relevance: "relevance", new: "new", old: "old" };
/** The heading of the posts block for each sort. */
const POSTS_HEADING: Readonly<Record<Sort, string>> = {
  top: "Top tagged posts (by karma):",
  tag_relevance: "Top tagged posts (by tag relevance):",
  new: "Tagged posts (newest first):",
  old: "Tagged posts (oldest first):",
};
/** The Arbital relations in the order of `arbitalLinkedPages`, each with its label. */
const RELATIONS: readonly (readonly [ArbitalRelation, string])[] = [
  ["parents", "parent"], ["children", "child"], ["requirements", "requires"], ["teaches", "teaches"], ["faster", "faster"],
  ["slower", "slower"], ["moreTechnical", "more technical"], ["lessTechnical", "less technical"],
];

const quoted = (s: string | null | undefined): string => inQuotes(oneLine(s, NAME_CAP));
/** A public tag reference, or undefined for a hidden one. */
function visibleRef(t: RawTagRef | null | undefined): VisibleTagRef | undefined {
  const ref = maskTagRef(t);
  return ref.hidden ? undefined : ref;
}

// what was asked

/** The parameters that shape a page, stored in its cursor. */
interface Ask { section?: number; match?: string; sort: Sort; limit: number; afOnly: boolean }

const askOf = (p: GetTagParams): Ask => ({ section: p.section, match: p.match, sort: p.sort, limit: p.limit, afOnly: p.af_only });

/** The effective values a cursor compares, `tag` as the id of the document opened; every parameter but `cursor` and `max_tokens`. */
function effectiveOf(openedId: string, ask: Ask): Record<string, unknown> {
  return { tag: openedId, section: ask.section, match: ask.match, sort: ask.sort, limit: ask.limit, af_only: ask.afOnly };
}

/**
 * The request echo: the tag as resolved (the lens exception: a lens, or a lens's summary, opens the lens and the echo says so),
 * `section`/`match`/`af_only` when given, `sort` and `limit` always.
 */
function requestEcho(r: Resolved, ask: Ask, echo: CallContext): string[] {
  const out = [echoOf("tag", r, { opens: "lens" })];
  if (ask.section !== undefined) out.push(`section ${ask.section}`);
  if (ask.match !== undefined) out.push(`match ${inQuotes(oneLine(ask.match, 200))}`);
  if (ask.afOnly) out.push("af_only true");
  out.push(setting(echo, "sort", ask.sort), setting(echo, "limit", ask.limit));
  return out;
}

// request 1: the page, or the lens opened instead of its text

/** A lens opened in place of the page's own text. */
interface OpenedLens { id: string; slug: string; title: string }

/** What request 1 opened: the page, and the text and summaries shown (the page's, or an opened lens's own). */
interface Opened {
  /** How the caller's string resolved (the echo). */
  resolved: Resolved;
  page: RawTagFull;
  pageId: PublicTagId;
  lens?: OpenedLens;
  text: TextField | null;
  /** The site's "last updated" date of the text shown (`textLastUpdatedAt`): a save that changed nothing does not move it. */
  updatedAt?: string | null;
  summaries: readonly Summary[];
}

/** The id of the document whose text is shown: the cursor's `tag`. */
const openedId = (o: Opened): string => o.lens?.id ?? o.page._id;

function lensOf(l: { _id: string; slug: string; title: string | null; tabTitle: string }): OpenedLens {
  return { id: l._id, slug: l.slug, title: l.title ?? l.tabTitle };
}

/**
 * What the resolved document opens. A page opens itself; a lens (by its slug through `TagPreview`, or by its id)
 * opens its own text and summaries; a lens's own summary opens that lens; a page's summary opens the page. The page always
 * comes from request 1 with TAG_FULL: `TagPreview`'s `tag`, or the `multiDocument`'s joined page (`pageOf`).
 */
function openedFrom(resolved: Resolved, results: AliasResults): Omit<Opened, "pageId"> {
  if (resolved.kind === "tag") {
    const page = resolved.doc as RawTagFull;
    return { resolved, page, text: page.description, updatedAt: page.textLastUpdatedAt, summaries: page.summaries ?? [] };
  }
  const m = resolved.doc as MdocDoc;
  const preview = results.get("b");
  const viaPreview = preview !== undefined && !("error" in preview) && isRecord(preview.data) && preview.data.lens === resolved.doc;
  const page = (viaPreview ? (preview.data as { tag?: unknown }).tag : pageOf(m as unknown as RawMdocRef)) as RawTagFull | null | undefined;
  // `ids/resolve` checked the lens or summary and its page (mdocPublic); TagPreview's page is the lens's own.
  if (!tagPublic(page)) throw internalError("get_tag", "a public lens or summary without its page");
  if (viaPreview) {
    const summaries = (preview.data as { summaries?: Summary[] | null }).summaries ?? [];
    return { resolved, page, lens: lensOf(m), text: m.contents ?? null, updatedAt: m.textLastUpdatedAt, summaries };
  }
  if (m.fieldName === "summary") {
    const parent = m.parentLens;
    if (parent != null) return { resolved, page, lens: lensOf(parent), text: parent.contents ?? null, updatedAt: parent.textLastUpdatedAt, summaries: parent.summaries ?? [] };
    return { resolved, page, text: page.description, updatedAt: page.textLastUpdatedAt, summaries: page.summaries ?? [] };
  }
  return { resolved, page, lens: lensOf(m), text: m.contents ?? null, updatedAt: m.textLastUpdatedAt, summaries: m.summaries ?? [] };
}

/**
 * Request 1: the page through the resolution aliases with the selections `get_tag` needs; a remembered `not_found` or
 * `not_public` costs no request. The resolution is cached under the caller's string by `ids/resolve`; a lens or summary also
 * remembers its page under the page's id, as a tag (the hand-off continuations re-check the page by that id).
 */
async function readTag(ref: ParsedRef, ctx: CallContext, svc: Services): Promise<Opened> {
  throwRemembered(ref, svc);
  const results = await svc.gql(getTagRequest1Ops(ref), ctx, PAGE_TASK);
  const resolved = readResolution(ref, "tag", "", results, ctx, svc);
  const opened = openedFrom(resolved, results);
  if (resolved.kind !== "tag") rememberResolution("tag", opened.page._id, resolvedFrom("tag", opened.page), svc);
  return { ...opened, pageId: ctx.confirmPublic("tag", opened.page._id) };
}

// request 2

/** The distinct Arbital page ids of `arbitalLinkedPages`, in relation order (only ids a template can carry). */
function arbitalIdsOf(page: RawTagFull): string[] {
  const links = page.arbitalLinkedPages;
  if (links == null) return [];
  const ids = RELATIONS.flatMap(([key]) => (links[key] ?? []).map((p) => (isRecord(p) ? p._id : undefined)));
  return [...new Set(ids.filter((id): id is string => typeof id === "string" && isEntityId(id)))];
}

/**
 * `<relation> "<name>" (tag_slug …)` for each relation whose `tag(_id)` lookup came back public. A lookup the forum refused as
 * missing or not public drops its relation; any other failure also adds one `Partial:` line, since the line is then incomplete.
 */
function arbitalLine(page: RawTagFull, ids: readonly string[], results: AliasResults, partials: string[]): { line?: string; dropped: number; refs: VisibleTagRef[] } {
  const found = new Map<string, VisibleTagRef>();
  let failed = false;
  ids.forEach((id, i) => {
    const alias = `ar${i + 1}`;
    const part = aliasPart(results, alias, SECTION.arbital);
    if (!failed && !part.ok && part.partial !== undefined) {
      failed = true;
      partials.push(part.partial);
    }
    const r = results.get(alias);
    const doc = r !== undefined && !("error" in r) && isRecord(r.data) ? r.data.result : undefined;
    const ref = visibleRef(isRecord(doc) ? (doc as unknown as RawTagRef) : undefined);
    if (ref !== undefined) found.set(id, ref);
  });
  const links = page.arbitalLinkedPages;
  const parts: string[] = [];
  const refs: VisibleTagRef[] = [];
  let dropped = 0;
  for (const [key, label] of RELATIONS) {
    for (const linked of links?.[key] ?? []) {
      const ref = isRecord(linked) ? found.get(linked._id) : undefined;
      if (ref === undefined) dropped++;
      else {
        parts.push(`${label} ${tagRefText(ref)}`);
        refs.push(ref);
      }
    }
  }
  return { ...(parts.length > 0 && { line: `Related Arbital pages: ${parts.join(SEP)}` }), dropped, refs };
}

// the posts and their hand-off

interface PostsBlock {
  /**
   * The lines with each post's excerpt, and without (the summaries and the text keep at least 40 % of the budget, see `tagPage`);
   * `cap` shows only the first `cap` posts, the hand-off then starting after the last one shown. `dry` lines are for measuring
   * only: their hand-off carries a placeholder of a cursor's length, so trying lengths mints no cursor.
   */
  lines: (excerpts: boolean, cap?: number, dry?: boolean) => string[];
  shown: number;
  dropped: number;
  /** The list is empty and the page says the forum lists no posts tagged with it (a wiki-only page): nothing is "tagged" to explain. */
  noForumPosts: boolean;
  /** The forum's count of the listed set, from a full raw page. */
  forumCount?: number;
}

/** A stand-in of a real cursor's length (`c_` and 22 characters), for measuring a hand-off line without minting one. */
const DRY_CURSOR = `c_${"A".repeat(22)}`;

interface HandOffInput { page: RawTagFull; ask: Ask; callerTag: string; limitGiven: boolean }

/** The `list_posts` arguments that list this page's posts as get_tag lists them: the hand-off's, and the excerpts line's. */
function postsArgs(x: HandOffInput): Record<string, unknown> {
  const { ask } = x;
  return { tag: x.callerTag, sort: ask.sort, ...(ask.afOnly && { af_only: true }), ...(x.limitGiven && { limit: ask.limit }) };
}

/**
 * The `list_posts` hand-off, whose cursor starts right after the last post shown: an `offset` state at the
 * raw offset of the next row for `top`/`tag_relevance`, a `keyset` state at the last post's `postedAt` (with the ids shown at
 * that instant) for `new`/`old`. With no post shown, it starts after the raw page that was read (`fromStart`: at the start of the list, for posts read but left off the page). A row's index among the rows
 * returned is never past its raw offset (a raw page can return fewer rows than it covers), so the offset can only fall
 * short, and `list_posts` then skips the rows up to `lastId`.
 */
function postsHandOff(
  x: HandOffInput, shown: readonly { row: RawPostCard; index: number }[], rawCount: number, svc: Services, fromStart = false, dry = false,
): string {
  const { ask } = x;
  const args = postsArgs(x);
  const last = shown.at(-1);
  let state: StreamState;
  if (ask.sort === "new" || ask.sort === "old") {
    const { boundaryMs, idsAtBoundary } = boundaryAfter(shown, (s) => Date.parse(s.row.postedAt), (s) => s.row._id);
    state = { kind: "keyset", shown: shown.length, dir: ask.sort, boundaryMs, idsAtBoundary, windowOffset: last === undefined && !fromStart ? rawCount : 0 };
  } else {
    state = last === undefined
      ? { kind: "offset", shown: 0, offset: fromStart ? 0 : rawCount }
      : { kind: "offset", shown: shown.length, offset: last.index + 1, lastId: last.row._id };
  }
  const effective = listPostsEffective(listPostsTool.schema.parse(args) as ListPostsParams, { tagId: x.page._id });
  return `More posts: ${handOffCall("list_posts", args, dry ? DRY_CURSOR : mint(svc, "list_posts", args, effective, { streams: [state], current: 0 }))}`;
}

/** The posts that pass the visibility rules and the re-checks, the first `limit` of them, and the hand-off. */
function postsBlock(x: HandOffInput, data: unknown, svc: Services, seed: NameRegistry): PostsBlock {
  const { ask, page } = x;
  const raw = rowsOf<RawPostCard>(data);
  const totalCount = isRecord(data) && typeof data.totalCount === "number" ? data.totalCount : undefined;
  const rawCount = ask.limit + POSTS_SPARE;
  const passing = raw
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => postPublic(row) && recheck(row, { tagId: page._id, af: ask.afOnly || undefined }));
  const shown = passing.slice(0, ask.limit);
  // Fullness: a full raw page may be followed by more rows; its totalCount is then the forum's count of the set.
  const full = raw.length >= rawCount || (totalCount ?? 0) >= rawCount;
  const more = passing.length > ask.limit || full;
  // A page's hand-off, minted once per length printed (a dry one, for measuring, mints none).
  const cut = new Map<number, string>();
  const handOffAt = (n: number, dry: boolean): string | undefined => {
    if (!more && n >= shown.length) return undefined;
    const at = Math.min(n, shown.length);
    // With none shown, the posts read but not shown start the list again (not after the raw page, as when every row was filtered).
    const make = (): string => postsHandOff(x, shown.slice(0, at), rawCount, svc, at === 0 && at < shown.length, dry);
    if (dry) return make();
    if (!cut.has(at)) cut.set(at, make());
    return cut.get(at);
  };
  // A wiki-only page the forum lists no post for, with no filter narrowing the list (a site counter can still claim posts here).
  const noForumPosts = isRecord(data) && shown.length === 0 && page.wikiOnly === true && totalCount === 0 && !ask.afOnly;
  const lines = (excerpts: boolean, cap = shown.length, dry = false): string[] => {
    if (!isRecord(data)) return [];   // a refused read says nothing of the posts
    if (shown.length === 0) {
      if (noForumPosts) return ["Wiki-only page: the forum lists no posts tagged with it."];
      const filters = `tagged ${quoted(page.name)}${ask.afOnly ? ", AF only" : ""}`;
      const handOff = handOffAt(0, dry);
      const empty = handOff === undefined ? emptyText({ kind: "filtered", items: "posts", filters }) : emptyText({ kind: "scan", checked: raw.length });
      return [empty, ...(handOff === undefined ? [] : [handOff])];
    }
    // Compact records in the head, which every page 1 prints whole: tag names once from the Request line's tag on, people always in full (spec §4), the
    // page's own tag with its relevance.
    let names = seed;
    const listed = shown.slice(0, cap);
    const posts = listed.map(({ row }) => {
      const line = compactPostLine(toPostRecord(row, { excerpt: excerpts }), names, { excerpt: excerpts, filterTagSlug: page.slug });
      names = line.names;
      return line.text;
    });
    // Excerpts dropped for room (the 40 % rule or the cap) are said once, with the call that prints them; none dropped, no line. Only an excerpt
    // that would have printed counts: the same test as the `> ` line's (`postExcerptText`), so one that prints empty never claims a drop.
    const leftOut = !excerpts && listed.some(({ row }) => postExcerptText(toPostRecord(row, { excerpt: true })) !== "")
      ? [`Excerpts left out for room: a larger max_tokens, or ${callText("list_posts", postsArgs(x))}, prints them.`] : [];
    const handOff = handOffAt(cap, dry);
    return [...(posts.length > 0 ? [postLinksLine()] : []), POSTS_HEADING[ask.sort], ...posts, ...leftOut, ...(handOff === undefined ? [] : [handOff])];
  };
  return {
    lines, shown: shown.length, dropped: raw.length - passing.length,
    noForumPosts,
    ...(totalCount !== undefined && totalCount >= rawCount && { forumCount: totalCount }),
  };
}

// the core grouping preview

/** A grouped tag as the preview names it; a wiki-only page is labelled. */
function groupedText(t: VisibleTagRef): string {
  return t.wikiOnly ? `${tagRefText(t)} (wiki-only page)` : tagRefText(t);
}

/**
 * The first 10 grouped tags in the forum's order and, when there are more, the `list_tags` hand-off: a `list`
 * state at index 10 over the same listable rows, with the fingerprint `list_tags` computes for them.
 */
function groupingLines(set: TagSet, x: { page: RawTagFull; callerTag: string }, svc: Services): { lines: string[]; refs: VisibleTagRef[] } {
  const refs = set.rows.flatMap((row) => visibleRef(row) ?? []).slice(0, PREVIEW_TAGS);
  if (refs.length === 0) return { lines: ["Tags grouped under this core tag: none."], refs };
  const preview = refs.map(groupedText).join(SEP);
  if (set.rows.length <= PREVIEW_TAGS) return { lines: [`Tags grouped under this core tag: ${preview}`], refs };
  const args = { tag: x.callerTag };
  const effective = listTagsEffective(listTagsTool.schema.parse(args) as ListTagsParams, { tagId: x.page._id });
  const state: ListState = {
    kind: "list", shown: PREVIEW_TAGS, index: PREVIEW_TAGS, lastId: set.rows[PREVIEW_TAGS - 1]!._id, fingerprint: fingerprint(set.rows, () => 0),
  };
  const cursor = mint(svc, "list_tags", args, effective, { streams: [state], current: 0 });
  return {
    lines: [
      `Tags grouped under this core tag (first ${PREVIEW_TAGS} of the forum's list): ${preview}`,
      `More tags under ${quoted(x.page.name)}: ${handOffCall("list_tags", args, cursor)}`,
    ],
    refs,
  };
}

// the text and the header lines

/**
 * A placeholder page, as the site shows it: "This wiki page has not been created yet", with none of the text it may store
 * (RedlinkTagPage); its history page still shows each version (TagHistoryPage), so stored text is shown here, said to be so.
 */
function placeholderLine(o: Opened): string {
  const stored = (o.text?.markdown ?? "").trim() !== "";
  return `This wiki page is a placeholder: the site shows it as not yet created${stored ? ", and its stored text (below) only in its history" : ""}.`;
}

/** The edit day of a text, when its `editedAt` parses. */
function editedDay(t: TextField): string | undefined {
  return Number.isFinite(Date.parse(t.editedAt)) ? day(t.editedAt) : undefined;
}

/** The fence label of the text shown: `wiki, v1.6.0, edited 2025-03-01`, or `lens "Guide", v1.2.0, edited …` for a lens. */
function textLabel(o: Opened): string {
  const t = o.text;
  const parts = [o.lens === undefined ? "wiki" : `lens ${quoted(o.lens.title)}`];
  if (t !== null) {
    parts.push(`v${oneLine(t.version, VERSION_CAP)}`);
    const edited = editedDay(t);
    if (edited !== undefined) parts.push(`edited ${edited}`);
  }
  return parts.join(", ");
}

/** The summaries shown, each `- summary_id <id> ("<tabTitle>"):` and its text quoted. */
function summaryItems(o: Opened): PageItem[] {
  return visibleChildren(o.summaries).map((s) => {
    const head = `- summary_id ${s._id} (${quoted(s.tabTitle)}):`;
    const md = s.contents?.markdown;
    return { text: md == null || md.trim() === "" ? head : `${head}\n${quote(absoluteLinks(md))}` };
  });
}

/** The slice stream's items (the summaries, then the text as `section` or `match` select it) and the head lines the text needs. */
interface TextPart { items: PageItem[]; head: string[]; body?: ProcessedBody }

/**
 * The text with the clean-up, whole, as one section, or as the paragraphs that match (as in `get_post`). A
 * page that never had a text (`description` null) reads as one whose text is empty, so `section` and `match` answer alike.
 */
function textPart(o: Opened, ask: Ask): TextPart {
  const items = summaryItems(o);
  const t = o.text;
  const body = t === null ? undefined : processBody({ markdown: blockText(t.markdown), version: t.version });
  const md = body?.md ?? "";
  const label = textLabel(o);
  const part = (head: string[]): TextPart => ({ items, head, ...(body !== undefined && { body }) });
  if (ask.section !== undefined) {
    items.push({ text: sliceSection(md, ask.section, "page"), fence: `${label}, section ${ask.section}` });
    return part([]);
  }
  if (ask.match !== undefined) {
    const { total, hits } = matchInText(md, ask.match);
    items.push(...hits.map(matchHitItem));
    return part([matchLine(hits.length, total, "paragraphs", ask.match)]);
  }
  if (md.trim() !== "") items.push({ text: md, fence: label });
  return part([]);
}

/** The first header line: the page, or the lens opened and its page, with ids and URL. */
function titleLine(o: Opened): string {
  const { page, lens } = o;
  if (lens === undefined) return [`Wiki page ${quoted(page.name)}`, `tag_slug ${page.slug}`, `tag_id ${page._id}`, tagUrl(page.slug)].join(SEP);
  const of = `of ${quoted(page.name)} (tag_slug ${page.slug}, tag_id ${page._id})`;
  return [`Lens ${quoted(lens.title)}`, `lens_slug ${oneLine(lens.slug, NAME_CAP)} ${of}`, tagUrl(lens.slug)].join(SEP);
}

/** Request 2's parts of the second header line; absent on a page whose request 2 did not run. */
interface Counts { forumCount?: number; discussion?: number }

/**
 * The second header line: page type (and admin-only), parent and subtags, likes on the page itself, the forum's count of the
 * listed set, the discussion count, and the site's "last updated" date with the shown text's current version
 * (`textLastUpdatedAt`, which a save that changed nothing does not move, but an edit to another field of the page does; the newest
 * save's date, as a save, when it is missing); the site's postCount never.
 */
function factsLine(o: Opened, counts: Counts, afOnly: boolean): { line: string; droppedSubtags: number } {
  const { page } = o;
  const facts = [`Page type: ${pageType(page)}`];
  if (page.adminOnly) facts.push(FLAG.ADMIN_ONLY_PAGE);   // The site opens it, but leaves it off posts and out of search
  const { parent, subtags, droppedSubtags } = familyOf(page);
  if (parent !== undefined) facts.push(`parent: ${tagRefText(parent)}`);
  if (subtags.length > 0) facts.push(`subtags: ${subtags.map(tagRefText).join(", ")}`);
  // The page's likes: an opened lens's own are not read, so under a lens header they are named as the page's.
  facts.push(`${o.lens === undefined ? "likes" : "page likes"} ${fmtInt(likersOf(page.extendedScore).length)}`);
  if (counts.forumCount !== undefined) facts.push(FLAG.forumCount(counts.forumCount, afOnly ? "AF posts" : "posts"));
  if (counts.discussion !== undefined) {
    const n = counts.discussion;
    const count = n >= DISCUSSION_LIMIT ? `${fmtInt(DISCUSSION_LIMIT)}+ discussion comments` : counted(n, "discussion comment");
    facts.push(n > 0 ? `${count} (get_comments {tag: ${JSON.stringify(page.slug)}})` : count);
  }
  const which = o.lens === undefined ? "wiki" : "lens";
  const updated = typeof o.updatedAt === "string" && Number.isFinite(Date.parse(o.updatedAt)) ? day(o.updatedAt) : undefined;
  const edited = o.text === null ? undefined : editedDay(o.text);
  // The site's date counts an edit to any of the page's fields (textLastUpdatedAt filters by document, not field), and the page
  // shows it only beside the contributors it can name, so it is the site's "last updated", not the text's and not always shown;
  // without it, the newest save is only a save.
  if (o.text !== null) {
    if (updated !== undefined && !page.isPlaceholderPage) {
      facts.push(`last updated ${updated}, as the site dates it (${which} text now v${oneLine(o.text.version, VERSION_CAP)})`);
    } else if (edited !== undefined) {
      // A placeholder's page shows no date (RedlinkTagPage), so its text's newest save is given, as when the site has no date.
      facts.push(`${which} text last saved ${edited} (v${oneLine(o.text.version, VERSION_CAP)})`);
    }
  }
  return { line: facts.join(SEP), droppedSubtags };
}

/** The page's visible parent and subtags, as the second header line names them, and how many subtags are hidden. */
function familyOf(page: RawTagFull): { parent?: VisibleTagRef; subtags: VisibleTagRef[]; droppedSubtags: number } {
  const parent = visibleRef(page.parentTag);
  const subTags = page.subTags ?? [];
  const subtags = subTags.flatMap((t) => visibleRef(t) ?? []);
  return { ...(parent !== undefined && { parent }), subtags, droppedSubtags: subTags.length - subtags.length };
}

/** The page's visible lenses, each with `lens_slug`, title and word count. */
function lensesLine(page: RawTagFull): { line: string; dropped: number } {
  const all = page.lenses ?? [];
  const lenses = visibleChildren(all);
  if (lenses.length === 0) return { line: "Lenses: none", dropped: all.length };
  const named = lenses.map((l) => {
    const words = l.contents?.wordCount;
    return `lens_slug ${oneLine(l.slug, NAME_CAP)} ${quoted(l.title ?? l.tabTitle)}${typeof words === "number" ? ` (${counted(words, "word")})` : ""}`;
  });
  return { line: `Lenses (${fmtInt(lenses.length)}): ${named.join(SEP)}`, dropped: all.length - lenses.length };
}

/**
 * Paging: the text changed between pages (`edited`: its version; `shrank`: the items no longer reach the cursor's position,
 * which a summary, or text with no version, can do). The cursor's character position is kept, unless the items no longer reach
 * it: then the page goes on with the next item when one `follows`, else nothing more is shown.
 */
function editedNote(o: Opened, edited: boolean, shrank: boolean, follows: boolean): string {
  const what = o.lens === undefined ? "wiki text" : "lens text";
  const lead = edited ? `The ${what} was edited since the previous page (now v${oneLine(o.text?.version, VERSION_CAP)})` : "The tag page's text changed since the previous page";
  const how = !shrank ? "continuing at the same position"
    : follows ? "the part the previous page stopped in now ends before that position, so this page goes on with the next part"
    : "the text now ends before the previous page's position, so nothing more of it is shown";
  return `${lead}; ${how}.`;
}

// one page

interface PageInput {
  opened: Opened;
  ask: Ask;
  /** The caller's `tag` string, which the hand-offs repeat. */
  callerTag: string;
  /** Whether the caller gave `limit` (the `list_posts` hand-off repeats only what was given). */
  limitGiven: boolean;
  /** A continuation's slice state; undefined on page 1. */
  start?: SliceState;
  /** Its `given` decides the request echo's `(default)` marks. */
  echo: CallContext;
  args: Record<string, unknown>;
  effective: Record<string, unknown>;
}

/** What request 2 added to page 1: the counts of the second header line, its head lines (the posts with or without excerpts), its notes. */
interface Request2Parts {
  counts: Counts; arbital: string[]; partials: string[]; posts: (excerpts: boolean, cap?: number, dry?: boolean) => string[]; postCount: number; grouping: string[]; notes: string[];
}

/** Request 2 for page 1, read part by part, or the reason it was stopped. */
async function request2(input: PageInput, ctx: CallContext, svc: Services): Promise<Request2Parts | { stopped: StopReason }> {
  const { opened, ask } = input;
  const { page } = opened;
  const arbitalIds = arbitalIdsOf(page);
  // A grouping already cached is used as read here; `g` is sent only without it, and only then read from the answer.
  const cachedGrouping = page.core ? svc.caches.get<TagSet>("coregroup", page._id) : undefined;
  const sendGrouping = page.core && cachedGrouping === undefined;
  const ops = getTagRequest2Ops({
    tagId: opened.pageId, sortedBy: SORTED_BY[ask.sort], af: ask.afOnly, limit: ask.limit, core: sendGrouping, arbitalIds,
  });
  const sent = await send(ops, PARTS_TASK, ctx, svc);
  if (sent.kind === "stopped") return { stopped: sent.why };

  const partials: string[] = [];
  const notes: string[] = [];
  const counts: Counts = {};
  const p = partOf(sent, ops, "p", SECTION.posts, partials);
  const dc = partOf(sent, ops, "dc", SECTION.discussion, partials);
  if (dc.ok) counts.discussion = rowsOf<{ _id: unknown }>(dc.data).length;

  let grouping: string[] = [];
  // The tags the head names in full besides the posts (spec §4): another tag of the same name is never shortened in a post.
  const headTags: VisibleTagRef[] = [];
  const preview = (g: { lines: string[]; refs: VisibleTagRef[] }): string[] => {
    headTags.push(...g.refs);
    return g.lines;
  };
  if (cachedGrouping !== undefined) {
    grouping = preview(groupingLines(cachedGrouping, { page, callerTag: input.callerTag }, svc));
  } else if (sendGrouping) {
    if (sent.kind === "failed") {
      partials.push(partialLine(SECTION.grouping, sent.error));
    } else if (sent.kind === "ok") {
      try {
        grouping = preview(groupingLines(await loadCoreGrouping(page._id, ctx, svc, sent.results), { page, callerTag: input.callerTag }, svc));
      } catch (e) {
        if (!isToolError(e)) throw e;
        partials.push(partialLine(SECTION.grouping, e));
      }
    }
  }

  let arbital: string[] = [];
  let arbitalDropped = 0;
  if (arbitalIds.length > 0) {
    if (sent.kind === "failed") {
      partials.push(partialLine(SECTION.arbital, sent.error));
    } else if (sent.kind === "ok") {
      const a = arbitalLine(page, arbitalIds, sent.results, partials);
      arbital = a.line === undefined ? [] : [a.line];
      arbitalDropped = a.dropped;
      headTags.push(...a.refs);
    }
  }

  // The posts, compact records named once from the Request line's tag on; every tag the head names in full is seen.
  let posts: PostsBlock | undefined;
  if (p.ok) {
    const { parent, subtags } = familyOf(page);
    const printed: Named[] = [{ id: page._id, name: page.name }, ...(parent === undefined ? [] : [parent]), ...subtags, ...headTags].flatMap(tagNames);
    const seed = seenAll(requestNames(opened.resolved), printed);
    posts = postsBlock({ page, ask, callerTag: input.callerTag, limitGiven: input.limitGiven }, p.data, svc, seed);
    if (posts.forumCount !== undefined) counts.forumCount = posts.forumCount;
    notes.push(...(posts.noForumPosts ? [] : [CAVEAT["C-TAGGED"]]), CAVEAT["C-EVENTS"]);
  }
  const postsLines = (excerpts: boolean, cap?: number, dry?: boolean): string[] => posts?.lines(excerpts, cap, dry) ?? [];
  const dropped = (posts?.dropped ?? 0) + arbitalDropped;
  if (dropped > 0) svc.log.debug("get_tag rows dropped by the visibility rules and re-checks", { posts: posts?.dropped ?? 0, arbital: arbitalDropped });
  return { counts, arbital, partials, posts: postsLines, postCount: posts?.shown ?? 0, grouping, notes };
}

async function tagPage(input: PageInput, maxTokens: number, ctx: CallContext, svc: Services): Promise<ToolOutput> {
  const { opened, ask, start } = input;
  const { page, lens } = opened;
  const first = start === undefined;
  const subject = lens === undefined ? quoted(page.name) : `lens ${quoted(lens.title)} of ${quoted(page.name)}`;
  const request = requestEcho(opened.resolved, ask, input.echo);
  const version = opened.text?.version;
  // The items first: a `section` out of range is bad_input before request 2 is sent.
  const text = textPart(opened, ask);
  const parts = first ? await request2(input, ctx, svc) : undefined;
  const stopped = parts !== undefined && "stopped" in parts ? parts.stopped : undefined;
  const r2 = parts !== undefined && !("stopped" in parts) ? parts : undefined;

  const notes = [...(r2?.notes ?? [])];
  const facts = factsLine(opened, r2?.counts ?? {}, ask.afOnly);
  const lenses = lensesLine(page);
  // The hidden subtags and the deleted lenses and summaries are counted in a debug line only.
  const dropped = { subtags: facts.droppedSubtags, lenses: lenses.dropped, summaries: opened.summaries.length - visibleChildren(opened.summaries).length };
  if (first && dropped.subtags + dropped.lenses + dropped.summaries > 0) svc.log.debug("get_tag children dropped as hidden", dropped);

  // The slice stream: the items from where this page starts, the first resumed inside its text, and its position in the text.
  // The summaries come before the text in the stream, and the position counts them too.
  const slice = slicePosition(text.items, start, visibleChildren(opened.summaries).length > 0 ? "summaries and text" : "text");
  // The head of page 1 is reserved first: the header, the posts and the grouping preview; a continuation repeats only
  // the title line of the document, says when its text changed, and keeps the match line on every page of the matches.
  const edited = start?.version !== undefined && version !== undefined && start.version !== version;
  // The lengths tried are measured `dry` (no cursor minted); only the head chosen mints its hand-off.
  const head = (excerpts: boolean, cap?: number, dry = false): string[] => first
    ? [
      titleLine(opened), facts.line, ...(page.isPlaceholderPage ? [placeholderLine(opened)] : []), lenses.line,
      ...(r2?.arbital ?? []), ...(r2?.partials ?? []), ...(r2?.posts(excerpts, cap, dry) ?? []), ...(r2?.grouping ?? []),
      ...text.head,
    ]
    : [titleLine(opened), ...(edited || slice.shrank ? [editedNote(opened, edited, slice.shrank, (slice.start?.block ?? 0) < text.items.length)] : []), ...(ask.match !== undefined ? text.head : [])];
  // The summaries and the text get at least 40 % of the budget; a head that leaves less drops the posts' excerpts (and says so once).
  const limitTokens = Math.floor(CONFIG.render.fill * maxTokens);
  const headRoom = (lines: readonly string[], share: number): boolean =>
    limitTokens - estimateTokens([...request, ...notes, ...lines].join("\n")) >= share * limitTokens;
  const excerpts = headRoom(head(true, undefined, true), CONFIG.render.getTagTextMinShare);
  let cap: number | undefined;
  // A head that, even without excerpts, would not leave a tenth of the page (for the position, the text and the footer) shows only
  // as many posts as leave it (the largest such number, found by halving); the list_posts hand-off starts after the last one shown.
  // The outline line, which can join the head below, is counted as if it did.
  const headings = text.body?.headings ?? [];
  const outlineRoom = first && headings.length > 0 ? [textOutlineLine(headings, maxTokens)] : [];
  const postCount = r2?.postCount ?? 0;
  if (first && postCount > 0 && !headRoom([...head(excerpts, undefined, true), ...outlineRoom], HEAD_RESERVE)) {
    let lo = 0;
    let hi = postCount;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (headRoom([...head(false, mid, true), ...outlineRoom], HEAD_RESERVE)) lo = mid;
      else hi = mid - 1;
    }
    cap = lo;
  }
  const headLines = cap === undefined ? head(excerpts) : head(false, cap);

  const spec = (outline: readonly string[]): PageSpec => ({
    tool: "get_tag", subject, request, ...(slice.position !== undefined && { position: slice.position }), oneItem: first, notes,
    head: [...headLines, ...outline], items: slice.items,
  });

  if (stopped !== undefined) {
    // Request 1's page and text without request 2's parts; the cursor answers page 1 again.
    const state: CursorState = { streams: [{ kind: "slice", shown: 0, block: 0, offset: 0 }], current: 0, data: { page1: true } };
    return reply(spec([]), maxTokens, svc, () => ({
      kind: "stopped", why: stopped, tool: "get_tag", cursor: mint(svc, "get_tag", input.args, input.effective, state),
    }));
  }

  // The outline is shown on page 1 when the text does not fit, has more than 3 headings, or with `section`.
  const outline = first && headings.length > 0 && (headings.length > 3 || ask.section !== undefined || !fitsWhole(spec([]), maxTokens));
  const footerFor = (c: Consumed): Footer => {
    const next = sliceAfter(c, slice.start, text.items.length, version);
    if (next === undefined) return { kind: "end" };
    const cursor = mint(svc, "get_tag", input.args, input.effective, { streams: [next], current: 0 });
    return { kind: "more", tool: "get_tag", cursor, next: slice.next(c) };
  };
  return reply(spec(outline ? [textOutlineLine(headings, maxTokens)] : []), maxTokens, svc, footerFor);
}

// first page and continuation

async function firstPage(p: GetTagParams, ctx: CallContext, svc: Services): Promise<ToolOutput> {
  const tag = p.tag!;
  const opened = await readTag(parseRef("tag", tag, ["tag"]), ctx, svc);
  const ask = askOf(p);
  const args = givenArgs(p, ctx);
  return tagPage(
    { opened, ask, callerTag: tag, limitGiven: ctx.given.has("limit"), echo: ctx, args, effective: effectiveOf(openedId(opened), ask) },
    p.max_tokens, ctx, svc,
  );
}

async function continuation(entry: CursorEntry, p: GetTagParams, ctx: CallContext, svc: Services): Promise<ToolOutput> {
  const stored = entry.effective as { tag: string; section?: number; match?: string; sort: Sort; limit: number; af_only: boolean };
  const firstTag = typeof entry.args.tag === "string" ? entry.args.tag : stored.tag;
  // Request 1 again, re-checking the page: with a `tag` given again (resolved, then compared by the id it opens), else
  // with the caller's first string, so that the request repeats page 1's (usually a raw-cache hit).
  const given = ctx.given.has("tag") && p.tag !== undefined;
  const opened = await readTag(parseRef("tag", given ? p.tag! : firstTag, ["tag"]), ctx, svc);
  checkContinuation(entry, effectiveOf(openedId(opened), askOf(p)), ctx);
  // The caller's string now opens another document: the one this cursor read is no longer found by it.
  if (openedId(opened) !== stored.tag) throw notFound("wiki page", "id", stored.tag);
  const state = entry.state.streams[entry.state.current];
  if (state === undefined || state.kind !== "slice") throw internalError("get_tag", "a cursor without a slice state");
  const page1 = isRecord(entry.state.data) && entry.state.data.page1 === true;
  return tagPage(
    {
      opened, ask: { section: stored.section, match: stored.match, sort: stored.sort, limit: stored.limit, afOnly: stored.af_only },
      callerTag: firstTag, limitGiven: Object.hasOwn(entry.args, "limit"), ...(!page1 && { start: state }),
      ...resumedFrom(entry, ctx),
    },
    p.max_tokens, ctx, svc,
  );
}

// the tool

const schema = z.strictObject({
  tag: P.tag().optional(),
  section: P.section().optional(),
  match: P.match().optional(),
  sort: P.sort("get_tag"),
  limit: P.limit(),
  af_only: P.flag("af_only"),
  cursor: P.cursor().optional(),
  max_tokens: P.maxTokens(),
});

export const tool: ToolDef<GetTagParams> = {
  name: "get_tag",
  title: TITLE,
  description: `${DESCRIPTION_QUOTE}\n\n${FORUM_TEXT}`,
  schema,
  required: ["tag"],
  run(p, ctx, svc) {
    if (p.section !== undefined && p.match !== undefined) throw badInput("match", "can't be combined with section", "Give section or match, not both.");
    const entry = openContinuation("get_tag", p.cursor, svc);
    return entry === undefined ? firstPage(p, ctx, svc) : continuation(entry, p, ctx, svc);
  },
};

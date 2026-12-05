// Layer 3. The shared wording of what the server says besides record data (footers and notes, the match line and cut
// markers, number format and approximation notations, flags, caveats, the error prefix, empty results and `Partial:`
// lines), kept here; the masked-person labels are also the Person type's values (domain/visibility.ts, domain/posts.ts).
// Tests assert these strings; a description sentence cut because one of these lines states it is listed in
// docs/superpowers/description-cuts.md. A tool's own lines live in its file. Free text
// that goes inside a message passes `oneLine` (forum content is quoted data); everything else is built from numbers, ids
// and the caller's own already-clean words. Pure: no I/O, never throws.
import { CONFIG } from "../config";
import type { ToolError } from "../errors";
import { VOCAB } from "../params/vocabulary";
import { oneLine } from "../text/sanitize";
import { inQuotes, SEP } from "../text/format";
import type { Drift, Footer, KindValue } from "../types";

const MINUS = "−";   // U+2212

/**
 * A whole number of 1,000 or more has a comma between each group of three digits; a fraction is kept as
 * `String(n)` writes it; a negative number starts with U+2212. Every count printed anywhere goes through this; ids,
 * versions and dates never do. A value `String` writes in exponent form, `NaN` and the infinities are printed as `String`
 * writes them (no count reaches them).
 */
export function fmtInt(n: number): string {
  const sign = n < 0 ? MINUS : "";
  const text = String(Math.abs(n));
  const parts = /^(\d+)(\.\d+)?$/.exec(text);
  if (parts === null) return sign + text;
  return sign + parts[1]!.replace(/\B(?=(?:\d{3})+$)/g, ",") + (parts[2] ?? "");
}

/** `s` without one trailing period, when it has one. */
const withoutFinalPeriod = (s: string): string => (s.endsWith(".") ? s.slice(0, -1) : s);

// ---------- errors

/** `Error (<category>): <message>`; the message is already worded and cut by `errors.ts`. */
export function errorText(e: ToolError): string {
  return `Error (${e.category}): ${e.message}`;
}

/** `Partial: <section> unavailable (<category>: <message without its final period>).` The rest of the answer is returned beside it. */
export function partialLine(section: string, e: ToolError): string {
  return `Partial: ${section} unavailable (${e.category}: ${withoutFinalPeriod(e.message)}).`;
}

// ---------- caveats

export type CaveatId =
  | "C-COUNTER" | "C-KARMA" | "C-FRONTPAGE" | "C-SEARCH" | "C-COAUTHOR-SEARCH" | "C-TAGGED"
  | "C-PRE2019" | "C-REACT-SNAPSHOT" | "C-FRONTPAGE-APPROX" | "C-DEPTH" | "C-DRIFT"
  | "C-STALE-CACHE" | "C-CHANGEMETRICS" | "C-LABELS" | "C-HIDDEN-KARMA-ORDER" | "C-EVENTS" | "C-NO-TEX";

/** The fixed caveat texts, verbatim. C-STALE-CACHE has two variants and is `staleCacheCaveat`. */
export const CAVEAT: Readonly<Record<Exclude<CaveatId, "C-STALE-CACHE">, string>> = Object.freeze({
  "C-COUNTER": "~ marks the site's own counters, which can differ from what is listed.",
  "C-KARMA": "karma is LessWrong's; AF karma is the Alignment Forum's.",
  "C-FRONTPAGE": "'not frontpaged': a personal post, or one not frontpaged yet (can take weeks).",
  "C-SEARCH": "Search sees only current text, dated by first posting, and omits negative-karma and unlisted posts, retracted comments and unapproved authors' comments.",
  "C-COAUTHOR-SEARCH": "Search knows only primary authors; coauthored posts are missed.",
  "C-TAGGED": "Tagged = relevance 1 or more, by readers or the site's tagging bot; untagged posts on the topic are not in the tagged list.",
  "C-PRE2019": "Texts before 13 Feb 2019 exist only as a Feb-2019 import snapshot dated to first posting; earlier wording and edits are lost.",
  "C-REACT-SNAPSHOT": "Reactor and liker names: as of the item's last vote.",
  "C-FRONTPAGE-APPROX": "Approximates a first-time logged-out visitor's home page: the site shows its welcome post and 2 curated posts (pinned first, then newest) above its list and leaves them out of it; this list can include those curated posts.",
  "C-DEPTH": "This server reads to about the 2,000th result in this order.",
  "C-DRIFT": "Order can shift between pages as votes arrive.",
  "C-CHANGEMETRICS": "Change counts: the forum's own.",
  "C-LABELS": "T3.1-style labels are positions in this reply; cite comment_id.",
  "C-HIDDEN-KARMA-ORDER": "Comments on posts that hide karma are not in karma-ordered or karma-filtered lists.",
  "C-EVENTS": "Events and meetups aren't listed here; they open by id and can appear in search.",
  "C-NO-TEX": "[equation]: an equation with no text on this version's page; comparisons can show it as changed.",
});

/**
 * C-SEARCH worded for the kind searched: what applies to it and nothing else. Posts: current text, first-posting dates, and the
 * posts the index omits. Tags: current text only. Comments keep the whole note (nobody has checked whether comments on
 * negative-karma or unlisted posts are left out too). Users and sequences: none (the omissions describe posts and comments).
 */
export function searchCaveat(kind: KindValue): string | undefined {
  switch (kind) {
    case "post": return "Search sees only current text, dated by first posting, and omits negative-karma and unlisted posts.";
    case "tag": return "Search sees only current text.";
    case "comment": return CAVEAT["C-SEARCH"];
    case "user": case "sequence": return undefined;
    default: {
      // Exhaustive: a new search kind fails to compile here until its note is decided.
      const unhandled: never = kind;
      return unhandled;
    }
  }
}

/**
 * C-STALE-CACHE: the age of the forum's copy, plus the 2 minutes this server keeps a feed. The forum serves its copy
 * only while it holds as many items as asked for (paginatedResolver), so a short list is computed afresh: "may".
 */
export function staleCacheCaveat(refreshMinutes: 5 | 10): string {
  return `The forum may serve a copy of this feed up to ${refreshMinutes} minutes old, and this server keeps it for up to 2 more, so it can be up to about ${refreshMinutes + 2} minutes old.`;
}

// ---------- flags

/**
 * The flag texts, verbatim. `MODERATOR` is the one place the moderator-comment label is spelled (if the site's own label
 * differs, it changes only there). The functions build the flags that carry a value.
 */
export const FLAG = Object.freeze({
  AF: "AF",
  LW_ONLY: "LW only",
  NOT_ON_AF: "not on AF",
  FRONTPAGE: "frontpage",
  NOT_FRONTPAGED: "not frontpaged",
  PINNED: "pinned on front page",
  QUESTION: "question",
  DIALOGUE: "dialogue",
  DEBATE: "debate",
  EVENT: "event",
  CONTAINER: "quick takes container",
  SUB_QUESTION: "sub-question (not in the site's main lists)",
  GROUP_POST: "group post",
  UNLISTED: "reachable by link only",
  HIDDEN_SEQUENCE: "not in the site's sequence lists",
  ADMIN_ONLY_PAGE: "admin-only (left off posts and out of search)",
  ANSWER: "answer",
  QUICK_TAKE: "quick take",
  IN_QUICK_TAKE: "in a quick take",
  DEBATE_TURN: "debate turn",
  MODERATOR: "moderator comment",
  RETRACTED: "retracted",
  EDITED: "edited",
  DELETED_ACCOUNT: "account not publicly visible",
  ANONYMOUS: "author not publicly visible",
  KARMA_HIDDEN: "karma hidden on this post",
  PLACEHOLDER_DATE: "date may be a placeholder",
  PARENT_HIDDEN: "parent comment not publicly visible",
  PARENT_UNREAD: "parent comment not shown",
  ON_HIDDEN_POST: "on a post that is not publicly visible",
  ON_HIDDEN_TAG: "on a wiki page that is not publicly visible",
  PINNED_ON_PROFILE: "pinned on profile",
  NO_COMMENTS_YET: "no comments yet",
  ONLY_WITH_POSSESSIVE: "matches only with a possessive",

  afKarma: (n: number): string => `AF karma ${fmtInt(n)}`,
  /** Compact post line under a `user` filter: the filtered person is a coauthor; `primary` is the primary author as already printed. */
  coauthorOf: (primary: string): string => `coauthor; primary ${primary}`,
  /** Compact post line under a `user` filter: the filtered person is the primary author; `coauthors` are the others as already printed. */
  primaryWith: (coauthors: string): string => `primary; coauthors ${coauthors}`,
  curated: (day: string): string => `curated ${day}`,
  /** `rank` is the 1-based rank (`reviewRanking + 1`, already added by `domain/status`), over the whole year's winners. */
  bestOf: (year: number, category: string, rank: number): string => `Best of LessWrong ${year} (${category}, #${rank} of the year)`,
  /** The URL is author-typed forum text: one line, at most the title cap. */
  linkpost: (url: string): string => `linkpost → ${oneLine(url, CONFIG.render.caps.title)}`,
  review: (year: string | number): string => `review (${year})`,
  /** The placeholder's reason is forum text: one line, at most the title cap. No reason, or an empty one, leaves the bare flag. */
  deletedPlaceholder: (reason: string | null): string => {
    const why = oneLine(reason, CONFIG.render.caps.title);
    return why === "" ? "comment placeholder" : `comment placeholder (reason: ${why})`;
  },
  /** `person` is the turn author's full form as `personText` prints it (`"Name" (user_slug …)`). */
  replyToDebateTurn: (person: string): string => `reply to a debate turn by ${person}`,
  /** A reply to a debate turn whose author is not named (a reason such as `account not publicly visible`, never quoted as a name). */
  replyToUnnamedDebateTurn: (why: string): string => `reply to a debate turn (${why})`,
  /** recent_discussion: the day of the newest comment listed under an item (the forum lists only those of karma above 0). */
  newestListed: (day: string): string => `newest listed comment ${day}`,
  withoutPossessive: (form: string): string => `matches without the possessive (${inQuotes(form)})`,
  /** The `totalCount` of a full first page of a tag post list; `posts` names what the forum counted (`AF posts`, `question posts`, …) when a filter went into the count. */
  forumCount: (n: number, posts = "posts"): string => `about ${fmtInt(n)} ${posts} (the forum's count)`,
  /** A search `nbHits`. */
  looseCount: (n: number): string => `about ${fmtInt(n)} ${n === 1 ? "match" : "matches"} (the forum's loose count)`,
} as const);

// ---------- the match line

/** `k of n <paragraphs|comments> contain "<needle>".` The needle is the caller's text, on one line, at most 200 characters. */
export function matchLine(k: number, n: number, unit: "paragraphs" | "comments", needle: string): string {
  return `${fmtInt(k)} of ${fmtInt(n)} ${unit} contain ${inQuotes(oneLine(needle, 200))}.`;
}

// ---------- empty results (five templates)

export type EmptyTemplate =
  | { kind: "filtered"; items: string; filters: string; suggestions?: readonly string[] }
  | { kind: "subject"; what: "comments on" | "posts in" | "versions of"; subject: string }
  | { kind: "match"; n: number; unit: "paragraphs" | "comments"; needle: string }
  | { kind: "feed"; feed: string; window: string }
  | { kind: "scan"; checked?: number };

/**
 * The first suggestion starts the sentence after the filters, so it gets a capital (for example: `Without af_only
 * there are posts …`), unless its first word is a parameter name (`af_only and date filters narrow a lot`, `user …`),
 * which is the caller's own word and is kept as written.
 */
function sentenceCase(s: string): string {
  const first = /^[a-z]+(?=\s|$)/.exec(s)?.[0];
  return first === undefined || Object.hasOwn(VOCAB, first) ? s : s[0]!.toUpperCase() + s.slice(1);
}

/**
 * The five empty-result texts. `filtered` restates the filters and then gives at most two suggestions (each without its
 * final period, the first in sentence case, joined by `; or `); `subject` and `filtered` take words their caller has
 * already made clean; a `match` is the match line with zero hits; `scan` is a page with no items that still has a
 * cursor, so the list has not ended and the wording must not say it has (without `checked` where the count must not be
 * printed).
 */
export function emptyText(t: EmptyTemplate): string {
  switch (t.kind) {
    case "filtered": {
      const head = `No ${t.items} match: ${t.filters}.`;
      const picked = (t.suggestions ?? []).map(withoutFinalPeriod).filter((s) => s !== "").slice(0, 2).map((s, i) => (i === 0 ? sentenceCase(s) : s));
      return picked.length === 0 ? head : `${head} ${picked.join("; or ")}.`;
    }
    case "subject":
      return `No publicly visible ${t.what} ${t.subject}.`;
    case "match":
      return matchLine(0, t.n, t.unit, t.needle);
    case "feed":
      return `${t.feed}: nothing in its window (${t.window}).`;
    case "scan":
      return t.checked === undefined
        ? "None found on this page; continue with the cursor."
        : `None found among the ${fmtInt(t.checked)} checked on this page; continue with the cursor.`;
  }
}

// ---------- footers and their end lines

/** The drift sentence of a list in latest-comment order (list_posts sort active), which shifts as comments arrive, not votes. */
const DRIFT_COMMENTS = "Order can shift between pages as comments arrive.";
const driftText = (drift: Drift): string => (drift === "comments" ? DRIFT_COMMENTS : CAVEAT["C-DRIFT"]);

/**
 * Exactly one of four forms. `drift` (only on the two cursor forms) appends the C-DRIFT sentence (or `DRIFT_COMMENTS`). `next` is cut to 60
 * characters and `reason` to 200 on one line; the cursor is printed as it is (it is a `c_…` token the server made).
 */
export function footerText(f: Footer): string {
  switch (f.kind) {
    case "end":
      return "End of results.";
    case "more": {
      const text = `More available: call ${f.tool} with cursor "${f.cursor}" (next: ${oneLine(f.next, 60)}).`;
      return f.drift !== undefined ? `${text} ${driftText(f.drift)}` : text;
    }
    case "reachable":
      return `End of reachable results: ${oneLine(f.reason, 200)}.`;
    case "stopped": {
      const text = `Stopped early (${f.why}); call ${f.tool} with cursor "${f.cursor}" to continue.`;
      return f.drift !== undefined ? `${text} ${driftText(f.drift)}` : text;
    }
  }
}

/**
 * The C-DEPTH end line's sentence: lists in other orders end where this server stops reading, near the 2,000th result.
 * The forum refuses only a page that starts past it (`maxAllowedApiSkip` 2,000) and serves pages of up to 5,000 rows on LessWrong
 * and the AF (`maxDocumentsPerRequest` in their shared settings; 10,000 by default), so it could list further; this server's
 * pages of at most 100 rows end there. The tool that prints it adds its hint with `endDepth`. Has no final period; `footerText` adds it.
 */
export const END_DEPTH = "this server reads to about the 2,000th result in this order";

/**
 * The hints a tool may add to the C-DEPTH end line, each naming only parameters that tool accepts with the
 * call's arguments and that really shorten the list. `dates`: `list_posts` and `list_comments` in a non-date order;
 * `datesOnly`: the same tools in date order (`new`/`old`, whose window had no visible row to re-anchor at); `afOnly`:
 * `get_links`' incoming posts without `af_only`. `get_feed`'s offset feeds take no dates or sort and add nothing.
 */
export const DEPTH_HINT = Object.freeze({
  dates: "narrow with date_from/date_to, or use sort new or old",
  datesOnly: "narrow with date_from/date_to",
  afOnly: "use af_only to shorten the list",
});

/** The C-DEPTH end line: the sentence alone, or the sentence and the printing tool's hint after `; `. */
export function endDepth(hint?: string): string {
  return hint === undefined ? END_DEPTH : `${END_DEPTH}; ${hint}`;
}

/** The depth guard's one wording: site-wide date-ordered lists stop after 500 items. */
export const END_DEPTH_GUARD =
  "this server stops site-wide lists in date order after 500 items unless a filter other than af_only narrows them; narrow with date_from/date_to";

/** The search depth limit: `page × hitsPerPage + hitsPerPage ≤ 10,000`. */
export const END_SEARCH_DEPTH = "the forum's search stops at 10,000 results; add filters or phrases";

/** A single-request set that came back exactly as long as this server asked for: the end is unknown, so it never says `End of results`. */
export function endMostReturned(n: number): string {
  return `the forum returned the most this server requests (${fmtInt(n)}); more may exist`;
}

// ---------- notes and cut markers (they count only what was checked or is visible)

export const SHORT_PAGE_NOTE = "This page has fewer than limit items; continue with the cursor.";

/** A short page caused by a filter the caller asked for (`af_only`, `min_karma`). */
export function filterKeptNote(filter: string, kept: number, checked: number, unit: string): string {
  return `${filter} kept ${fmtInt(kept)} of the ${fmtInt(checked)} ${unit} checked; continue with the cursor.`;
}

/**
 * A `list` cursor whose fingerprint changed. `net` is the change in the number of visible rows since the previous page
 * (rows that arrived minus rows that left), or undefined when it is not known; a net of 0 is not printed, since rows can
 * have both arrived and left.
 */
export function driftNote(net?: number): string {
  const counted = net === undefined || net === 0 ? ""
    : ` (${fmtInt(Math.abs(net))} ${Math.abs(net) === 1 ? "item" : "items"} ${net > 0 ? "more" : "fewer"} than before)`;
  return `The list changed since the previous page${counted}; positions may have shifted.`;
}

/** The end of a capped block that the cursor resumes before anything else. */
export const CONTINUED = "(continued with the cursor)";

/** The end of a sliced text: about `words` more words follow. */
export function cutMarker(words: number): string {
  return `[… continues: about ${fmtInt(words)} more words; use the cursor]`;
}

/**
 * The end of fixed parts cut by the guard for a page whose fixed parts alone overflow `max_tokens`: what is cut is not
 * resumed by any cursor, so the marker sends the reader to a larger max_tokens.
 */
export function guardCutMarker(words: number): string {
  return `[… cut: about ${fmtInt(words)} more words do not fit; a larger max_tokens shows them]`;
}

/** A block larger than the whole budget is cut at a line break, and this says the cut fell inside a code block. */
export const CUT_IN_CODE = "(cut inside a code block)";

/** The end of a comment body cut in a list (`list_comments`, `get_user`, `get_feed`). */
export function listCutMarker(commentId: string): string {
  return `[… cut; full text: get_comments {comment: "${commentId}"}]`;
}

/** The one line a reply with compact post records prints, once, so every listed post can be cited without another call. */
export function postLinksLine(): string {
  return `Post links: https://www.lesswrong.com/posts/<post_id> (www.alignmentforum.org for AF posts)${SEP}`
    + 'full record without the body: get_post {post: "<post_id>", include_body: false}';
}

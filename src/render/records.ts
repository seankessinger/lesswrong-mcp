// Layer 3. The standard record layouts for posts, comments, people, tags, sequences, revisions and search
// snippets, the one-line references to posts, comments, sequences and tags, the thread header and outline line of
// `get_comments`, and the outline line and match hits of a text (`get_post`, `get_tag`). Each field has exactly one format and the tests assert the strings; tools never vary them. Fields are
// joined with ` · `; a field that does not apply is left out. Every single-line forum string passes `oneLine` here even
// where the domain already cut it (idempotent on clean text): names at 60 characters (display names, tag, page
// and lens names), titles at 300 (posts, sequences), post and tag excerpts at 280 (a tag card's at its caller's cap: find's 100), sequence excerpts at 200, bios at 150,
// snippets at 300. Block text (a comment body) is only
// ever printed as a `> ` quote. Nothing here prints an id the caller did not hand in as a visible reference.
// Names once per page (spec §4): the compact post line, a comment's header (its author, a list-form parent's author), the
// outline line, and the `…Shown` forms of the tag card (its parent) and sequence line (its author) take a `NameRegistry`; a person or tag then prints in full (name and labelled id) once and by name after. Without one,
// every name prints in full. Masked people print their fixed wording and are never keyed.
// Pure: no I/O, never throws.
import { CONFIG } from "../config";
import { outlineText, type Heading, type MatchHit } from "../domain/markdown";
import { reactSummary, visibleReacts } from "../domain/reactions";
import { day, instant, minute } from "../text/dates";
import { blockText, oneLine } from "../text/sanitize";
import type {
  CommentRecord, PageItem, ParentRef, Person, Place, PostRecord, PostRef, RankedThread, RevisionRecord, SeqRef, SequenceRecord,
  StatusFlags, TagRecord, Thread, UserPerson, UserRecord, VisibleTagRef, WikiEditPage,
} from "../types";
import { estimateTokens, sliceText } from "./budget";
import { FLAG, fmtInt, listCutMarker } from "./messages";
import { NameRegistry, seenAll, shortable, type Named } from "./names";
import { inQuotes, SEP } from "../text/format";

const NEWLINE_CODE = 0x0a;
/** A post line lists at most this many tags, then `+N more`. */
const TAGS_SHOWN = 6;
/** The outline line quotes the opening 60 characters of a thread's root. */
const OPENING_CHARS = 60;

/** A user card says so for a member of the Alignment Forum group. */
const AF_MEMBER = "AF member";
/** C-COUNTER: a tag's or sequence's post counter is the site's own, marked `~` and named. */
const SITE_COUNTER = "(site counter)";

/** The forum's default highlight tags; searches ask for `**` marks already, so this only catches a snippet that came back with these. */
const HIGHLIGHT_TAGS = /<\/?em>/gi;

const HIDDEN_POST = "a post that is not publicly visible";
const HIDDEN_SEQUENCE = "a sequence that is not publicly visible";

type MaskedWhy = Extract<Person, { kind: "none" }>["why"];

/** How a reply names a parent whose author is masked. */
const MASKED_PARENT: Readonly<Record<MaskedWhy, string>> = {
  "author not publicly visible": "a comment whose author is not publicly visible",
  "account not publicly visible": "a comment whose author is not publicly visible",
  "comment placeholder": "a comment placeholder",
};

// ---------- small pieces

const nameText = (s: string): string => inQuotes(oneLine(s, CONFIG.render.caps.name));
const titleText = (s: string): string => inQuotes(oneLine(s, CONFIG.render.caps.title));
/** `AF` or `LW only`. */
export const afWord = (af: boolean): string => (af ? FLAG.AF : FLAG.LW_ONLY);

/** A post's visible tags by relevance with their number, at most 6, then `+N more` (hidden tags are already gone). */
export function tagsText(tags: readonly { tag: { name: string; slug: string }; relevance: number }[]): string {
  const shown = tags.slice(0, TAGS_SHOWN).map(({ tag, relevance }) => `${nameText(tag.name)} ${fmtInt(relevance)} (tag_slug ${tag.slug})`);
  const rest = tags.length - TAGS_SHOWN;
  if (rest > 0) shown.push(`+${fmtInt(rest)} more`);
  return shown.join(SEP);
}

/** A whole count with its noun, comma-grouped from 1,000: `1 vote`, `612 votes`, `7 people`. */
export function counted(n: number, one: string, many = `${one}s`): string {
  return `${fmtInt(n)} ${n === 1 ? one : many}`;
}

/** `user_slug <slug>`, or `user_id <id>` for an account that has no slug. */
const identOf = (p: UserPerson): string => (p.slug ? `user_slug ${p.slug}` : `user_id ${p.id}`);

/** Block text as a `> ` quote, line by line; CR, U+2028 and U+2029 are line breaks, an empty line is a bare `>`, trailing newlines go. */
export function quote(body: string): string {
  const text = blockText(body);
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === NEWLINE_CODE) end -= 1;
  return text.slice(0, end).split("\n").map((line) => (line === "" ? ">" : `> ${line}`)).join("\n");
}

// ---------- people and references

/** `"<Name>" (user_slug …)`, `"<Name>" (user_id …)` for an account without a slug, else the masked form's own words. */
export function personText(p: Person): string {
  return p.kind === "none" ? p.why : `${nameText(p.name)} (${identOf(p)})`;
}

/** `"<title>" (post_id …, AF | LW only[, event][, reachable by link only])`; a masked post exposes nothing. */
export function postRefText(r: PostRef): string {
  if (r.hidden) return HIDDEN_POST;
  const facts = [`post_id ${r.id}`, afWord(r.af)];
  if (r.event) facts.push(FLAG.EVENT);
  if (r.unlisted) facts.push(FLAG.UNLISTED);
  return `${titleText(r.title)} (${facts.join(", ")})`;
}

/** A comment named on one line carries its id and `AF | LW only`. */
export function commentRefText(r: { id: string; af: boolean }): string {
  return `comment_id ${r.id} (${afWord(r.af)})`;
}

/** `"<title>" (sequence_id …, AF | LW only[, not in the site's sequence lists])`. */
export function seqRefText(r: SeqRef): string {
  if (r.hidden) return HIDDEN_SEQUENCE;
  const facts = [`sequence_id ${r.id}`, afWord(r.af)];
  if (r.hiddenFromLists) facts.push(FLAG.HIDDEN_SEQUENCE);
  return `${titleText(r.title)} (${facts.join(", ")})`;
}

/** `"<name>" (tag_slug …[, admin-only (…)])`; a page's name is a name (60), as the request echo prints it. */
export function tagRefText(r: VisibleTagRef): string {
  return `${nameText(r.name)} (tag_slug ${r.slug}${r.adminOnly ? `, ${FLAG.ADMIN_ONLY_PAGE}` : ""})`;
}

/** Always `agreement ±N (k agreement votes)`; a zero score is `0`, a negative one starts with U+2212. */
export function agreementText(a: { score: number; votes: number }): string {
  const score = a.score > 0 ? `+${fmtInt(a.score)}` : fmtInt(a.score);
  return `agreement ${score} (${counted(a.votes, "agreement vote")})`;
}

// ---------- posts

/** `AF (AF karma N, ~M AF comments)` for an AF post (the karma only when it is known), else `LW only`; a non-AF post's stored AF karma is never read. */
export function afBlock(r: PostRecord): string {
  if (!r.af) return FLAG.LW_ONLY;
  const facts = r.afKarma === null ? [] : [FLAG.afKarma(r.afKarma)];
  facts.push(`~${counted(r.afCommentCount, "AF comment")}`);
  return `${FLAG.AF} (${facts.join(", ")})`;
}

/** The flags, in the fixed order. */
export function statusTexts(s: StatusFlags): string[] {
  const out: string[] = [];
  if (s.curatedDate !== undefined) out.push(FLAG.curated(day(s.curatedDate)));
  out.push(s.frontpage ? FLAG.FRONTPAGE : FLAG.NOT_FRONTPAGED);
  if (s.pinned) out.push(FLAG.PINNED);
  if (s.bestOf !== undefined) out.push(FLAG.bestOf(s.bestOf.year, oneLine(s.bestOf.category, CONFIG.render.caps.title), s.bestOf.rank));
  if (s.question) out.push(FLAG.QUESTION);
  if (s.linkUrl !== undefined && s.linkUrl.trim() !== "") out.push(FLAG.linkpost(s.linkUrl));
  if (s.dialogue) out.push(FLAG.DIALOGUE);
  if (s.debate) out.push(FLAG.DEBATE);
  if (s.event) out.push(FLAG.EVENT);
  if (s.shortform) out.push(FLAG.CONTAINER);
  if (s.subQuestion) out.push(FLAG.SUB_QUESTION);
  if (s.groupPost) out.push(FLAG.GROUP_POST);
  if (s.unlisted) out.push(FLAG.UNLISTED);
  if (s.placeholderDate) out.push(FLAG.PLACEHOLDER_DATE);
  return out;
}

export interface PostLineOpts {
  /** Print the `> <excerpt>` line, when the record has an excerpt (lists only). */
  excerpt?: boolean;
  /**
   * In `recent_discussion`, the date of the newest comment listed under the item prints `newest listed comment <date>` (the forum
   * lists only comments of karma above 0, so a newer one can exist); `null` prints `no comments yet` (there, and under `sort: active`);
   * absent prints nothing. The forum's stored `lastCommentedAt` is never given: a draft comment moves it, and no page prints it.
   */
  newestListed?: string | null;
  /** Replaces the bullet `• `; the lines after the first are indented two spaces more than the prefix's leading spaces. */
  prefix?: string;
}

/**
 * The post in list form, 3 to 5 lines: title and authors; ids, date, karma, counters, AF block, flags; the URL;
 * up to 6 tags by relevance and `+N more`; the excerpt. People are printed from `authors` only.
 */
export function postLine(r: PostRecord, opts: PostLineOpts = {}): string {
  const prefix = opts.prefix ?? "• ";
  const indent = " ".repeat(/^ */.exec(prefix)![0].length + 2);
  const authors = r.authors.map(personText).join(", ");
  const lines = [`${prefix}${titleText(r.title)}${authors === "" ? "" : ` — ${authors}`}`];

  const facts = [
    `post_id ${r.id}`, day(r.postedAt), `karma ${fmtInt(r.karma)} (${counted(r.votes, "vote")})`,
    `~${counted(r.commentCount, "comment")}`, afBlock(r), ...statusTexts(r.status),
  ];
  if (opts.newestListed === null) facts.push(FLAG.NO_COMMENTS_YET);
  else if (opts.newestListed !== undefined) facts.push(FLAG.newestListed(day(opts.newestListed)));
  lines.push(indent + facts.join(SEP), indent + r.url);

  if (r.tags.length > 0) lines.push(`${indent}tags (relevance): ${tagsText(r.tags)}`);
  if (opts.excerpt && r.excerpt !== undefined) {
    const excerpt = oneLine(r.excerpt, CONFIG.render.excerptChars);
    if (excerpt !== "") lines.push(`${indent}> ${excerpt}`);
  }
  return lines.join("\n");
}

/** A compact post line shows at most this many authors (then `+N`) and tags. */
const COMPACT_AUTHORS = 3;
const COMPACT_TAGS = 3;
/** Status flags the compact line leaves out: the front-page state is noise in a list. */
const COMPACT_DROPPED = new Set<string>([FLAG.FRONTPAGE, FLAG.NOT_FRONTPAGED, FLAG.PINNED]);

export interface CompactOpts {
  /** Print the `> <excerpt>` line, when the record has an excerpt. */
  excerpt?: boolean;
  /** A search snippet, printed as `snippet: "…"` on its own line. */
  snippet?: string;
  /** Under a tag filter, that tag prints its relevance after its name, and stays among the tags shown. */
  filterTagSlug?: string;
  /**
   * Under a user filter (spec §5; the Request line names the person): the only author prints no author field; a coauthor prints
   * `coauthor; primary <primary>`; the primary author of a coauthored post prints `primary; coauthors <the others>`.
   */
  filterUserId?: string;
  /** Replaces the bullet `• `; the excerpt and snippet lines are indented two spaces more than the prefix's leading spaces. */
  prefix?: string;
  /** As `PostLineOpts.newestListed`: `newest listed comment <date>`, or `no comments yet` for `null`. */
  newestListed?: string | null;
}

/** A printed name that may ever print short: not empty, not cut, plain (`shortable`). */
const keyable = (printed: string): boolean => printed !== "" && !printed.endsWith("…") && shortable(printed);

/** A text and the registry after it: what a name-once renderer returns. */
export type Shown = { text: string; names: NameRegistry };

/**
 * `names` once `printed`, each a full labelled form some line printed (outside `mention`), are introduced, as `mention` would
 * introduce them: a name that is empty, cut or not plain is never registered.
 */
export function introduceAll(names: NameRegistry, printed: Iterable<Named>): NameRegistry {
  let r = names;
  for (const n of printed) if (keyable(n.name)) r = r.introduce(n);
  return r;
}

/**
 * An entity named inside a compact line: full labelled form on first mention (and registered), the quoted name alone after.
 * A name that prints empty or cut is never shortened and never registered.
 */
function mention(names: NameRegistry, kind: Named["kind"], id: string, rawName: string, full: (name: string) => string, short: (name: string) => string): { text: string; names: NameRegistry } {
  const printed = oneLine(rawName, CONFIG.render.caps.name);
  if (!keyable(printed)) return { text: full(printed), names };
  const n: Named = { kind, id, name: printed };
  if (names.canShorten(n)) return { text: short(printed), names };
  return { text: full(printed), names: names.introduce(n) };
}

/** A person in full (`personText`) on first mention, by name after; a masked person in its own words, never keyed. */
export function personShown(p: Person, names: NameRegistry): Shown {
  if (p.kind === "none") return { text: personText(p), names };
  return mention(names, "user", p.id, p.name, (n) => `${inQuotes(n)} (${identOf(p)})`, inQuotes);
}

/**
 * The post as one line for lists of many posts (spec §1): title, up to 3 authors and `+N`, post_id, date, karma with votes,
 * `~N comments`, AF field, status flags except front-page state and `pinned on front page`, the top 3 tags; then the optional
 * excerpt and snippet lines. Names print in full once per page (`names`), short after; the returned registry carries them on.
 */
export function compactPostLine(r: PostRecord, names: NameRegistry, opts: CompactOpts = {}): { text: string; names: NameRegistry } {
  const prefix = opts.prefix ?? "• ";
  const indent = " ".repeat(/^ */.exec(prefix)![0].length + 2);
  let reg = names;
  let head = `${prefix}${titleText(r.title)}`;

  const filtered = opts.filterUserId === undefined ? -1 : r.authors.findIndex((a) => a.kind === "user" && a.id === opts.filterUserId);
  if (filtered > 0) {
    const primary = personShown(r.authors[0]!, reg);
    reg = primary.names;
    head += ` — ${FLAG.coauthorOf(primary.text)}`;
  } else if (!(filtered === 0 && r.authors.length === 1) && r.authors.length > 0) {
    // The filtered person as primary is left out of the list, which the `+N` still counts from the full record's first three.
    const listed = r.authors.slice(filtered === 0 ? 1 : 0, COMPACT_AUTHORS);
    const shown: string[] = [];
    for (const a of listed) {
      const m = personShown(a, reg);
      reg = m.names;
      shown.push(m.text);
    }
    const rest = r.authors.length - COMPACT_AUTHORS;
    const list = `${shown.join(", ")}${rest > 0 ? ` +${fmtInt(rest)}` : ""}`;
    head += ` — ${filtered === 0 ? FLAG.primaryWith(list) : list}`;
  }

  const af = r.af ? (r.afKarma === null ? FLAG.AF : FLAG.afKarma(r.afKarma)) : FLAG.LW_ONLY;
  const facts = [
    head, `post_id ${r.id}`, day(r.postedAt), `karma ${fmtInt(r.karma)} (${counted(r.votes, "vote")})`,
    `~${counted(r.commentCount, "comment")}`, af, ...statusTexts(r.status).filter((f) => !COMPACT_DROPPED.has(f)),
  ];
  if (opts.newestListed === null) facts.push(FLAG.NO_COMMENTS_YET);
  else if (opts.newestListed !== undefined) facts.push(FLAG.newestListed(day(opts.newestListed)));

  const top = r.tags.slice(0, COMPACT_TAGS);
  const pinned = opts.filterTagSlug === undefined ? undefined : r.tags.find((t) => t.tag.slug === opts.filterTagSlug);
  if (pinned !== undefined && !top.includes(pinned)) top[COMPACT_TAGS - 1] = pinned;
  if (top.length > 0) {
    const shown: string[] = [];
    for (const { tag, relevance } of top) {
      const num = tag.slug === opts.filterTagSlug ? ` ${fmtInt(relevance)}` : "";
      const m = mention(reg, "tag", tag.id, tag.name, (n) => `${inQuotes(n)}${num} (tag_slug ${tag.slug})`, (n) => `${inQuotes(n)}${num}`);
      reg = m.names;
      shown.push(m.text);
    }
    facts.push(`tags ${shown.join(", ")}`);
  }

  const lines = [facts.join(SEP)];
  if (opts.excerpt && r.excerpt !== undefined) {
    const excerpt = oneLine(r.excerpt, CONFIG.render.excerptChars);
    if (excerpt !== "") lines.push(`${indent}> ${excerpt}`);
  }
  if (opts.snippet !== undefined) lines.push(`${indent}${snippetText(opts.snippet)}`);
  return { text: lines.join("\n"), names: reg };
}

// ---------- names printed in full outside compact records (spec §4: they count for collisions, `NameRegistry.seen`)

/** The person as a full form prints them: none for a masked person. */
export function personNames(p: Person): Named[] {
  return p.kind === "user" ? [{ kind: "user", id: p.id, name: oneLine(p.name, CONFIG.render.caps.name) }] : [];
}

/** The tag (or wiki page) as `tagRefText` prints it. */
export function tagNames(t: { id: string; name: string }): Named[] {
  return [{ kind: "tag", id: t.id, name: oneLine(t.name, CONFIG.render.caps.name) }];
}

/** The people and tags a full post record (`postLine`) prints with their labels: every author, and the tags it lists. */
export function postLineNames(r: PostRecord): Named[] {
  return [...r.authors.flatMap(personNames), ...r.tags.slice(0, TAGS_SHOWN).flatMap(({ tag }) => tagNames(tag))];
}

/** The people and wiki page a list-form comment header names in full: its author, its place's page and its parent's author. */
export function commentNames(c: CommentRecord): Named[] {
  return [
    ...(c.placeholder === undefined ? personNames(c.author) : []),
    ...(c.place?.kind === "tag" ? tagNames(c.place.tag) : []),
    ...(c.parent?.kind === "comment" ? personNames(c.parent.author) : []),
  ];
}

// ---------- comments

/** Where a list-form comment is. A masked post or wiki page is named by no id, title or slug. */
export function placeText(p: Place): string {
  switch (p.kind) {
    case "post": return `on ${postRefText(p.post)}`;
    case "tag": return `on wiki page ${tagRefText(p.tag)}`;
    case "quick take": return p.reply === true ? FLAG.IN_QUICK_TAKE : FLAG.QUICK_TAKE;
    case "hidden post": return FLAG.ON_HIDDEN_POST;
    case "hidden tag": return FLAG.ON_HIDDEN_TAG;
  }
}

/**
 * The parent of a list-form comment, named by id only when it is visible; `""` for no parent. Its author prints in full once per
 * page (`names`), `reply to "<Name>" (comment_id …, AF | LW only)` after.
 */
export function parentShown(p: ParentRef, names: NameRegistry): Shown {
  switch (p.kind) {
    case "none": return { text: "", names };
    case "hidden": return { text: FLAG.PARENT_HIDDEN, names };
    case "deleted": return { text: `reply to a comment placeholder (comment_id ${p.id})`, names };
    case "comment": {
      const a = p.author;
      const who = a.kind === "user"
        ? mention(names, "user", a.id, a.name, (n) => `${inQuotes(n)} (${identOf(a)}, `, (n) => `${inQuotes(n)} (`)
        : { text: `${MASKED_PARENT[a.why]} (`, names };
      return { text: `reply to ${who.text}comment_id ${p.id}, ${afWord(p.af)})`, names: who.names };
    }
  }
}

/** `parentShown` with every name in full. */
export function parentText(p: ParentRef): string {
  return parentShown(p, NameRegistry.empty()).text;
}

export interface CommentOpts {
  form: "thread" | "list";
  /** Thread form only: the position label (`T3.1`, `A1`). */
  label?: string;
  /** The discussion's post is on AF: a non-AF comment is then `not on AF` in the thread form. */
  postAf?: boolean;
  /** Thread form only: the comment is shown alone, with no discussion around it; a non-AF one is then `LW only`, as in the list form. */
  alone?: boolean;
  marker?: "★" | "◆";
  /** List form: the body is cut at about this many tokens (default `CONFIG.render.listCommentCapTokens`). */
  bodyCapTokens?: number;
  /** Caller-made flags (`parent comment not shown`, `reply to a debate turn by "…"`, a hidden place), printed after the record's own. A placeholder has no flags of its own, but these still print before its `comment_id`. */
  extraFlags?: readonly string[];
  /** List form under a `user` filter (spec §5): a comment by this person (by id) prints no author; the Request line names them. */
  filterUserId?: string;
  /**
   * List form, a comment printed under its own post's line (spec §5): a place on this post (by id) is left out of the place line,
   * which the post line above already names.
   */
  underPostId?: string;
}

/** The author slot of a header: a placeholder names no author, only its deletion reason. */
const authorText = (c: CommentRecord): string => (c.placeholder === undefined ? personText(c.author) : FLAG.deletedPlaceholder(c.placeholder.reason));

/** The author slot, its person in full once per page (`names`) and by name after; undefined when the user filter leaves it out. */
function authorShown(c: CommentRecord, opts: CommentOpts, names: NameRegistry): Shown | undefined {
  if (c.placeholder !== undefined) return { text: FLAG.deletedPlaceholder(c.placeholder.reason), names };
  if (opts.form === "list" && opts.filterUserId !== undefined && c.author.kind === "user" && c.author.id === opts.filterUserId) return undefined;
  return personShown(c.author, names);
}

/** `karma N (V votes)`, or `karma hidden on this post`, never 0. A placeholder prints no score at all, so it never comes here. */
function karmaText(karma: number | null, votes: number | null, hidden: boolean): string {
  if (hidden || karma === null) return FLAG.KARMA_HIDDEN;
  return votes === null ? `karma ${fmtInt(karma)}` : `karma ${fmtInt(karma)} (${counted(votes, "vote")})`;
}

/**
 * An AF comment prints `AF karma N` (`AF` without a visible karma); a non-AF one `LW only` in lists and when shown alone,
 * `not on AF` inside an AF post's discussion, else nothing.
 */
function afMark(af: boolean, afKarma: number | null, hidden: boolean, form: "thread" | "list" | "alone", postAf: boolean): string | undefined {
  if (af) return hidden || afKarma === null ? FLAG.AF : FLAG.afKarma(afKarma);
  if (form !== "thread") return FLAG.LW_ONLY;
  return postAf ? FLAG.NOT_ON_AF : undefined;
}

/** The flags, in the fixed order. `quick take` is a thread-form flag: the list form says it in its place line. The moderator mark needs an attributable author. */
function commentFlags(c: CommentRecord, form: "thread" | "list"): string[] {
  const flags: string[] = [];
  if (c.answer) flags.push(FLAG.ANSWER);
  if (c.reviewYear !== undefined) flags.push(FLAG.review(oneLine(c.reviewYear, CONFIG.render.caps.name)));
  if (c.quickTake && form === "thread") flags.push(FLAG.QUICK_TAKE);
  if (c.debateTurn) flags.push(FLAG.DEBATE_TURN);
  if (c.moderatorHat && c.author.kind === "user") flags.push(FLAG.MODERATOR);
  if (c.retracted) flags.push(FLAG.RETRACTED);
  if (c.edited) flags.push(FLAG.EDITED);
  if (c.pinnedOnProfile) flags.push(FLAG.PINNED_ON_PROFILE);
  return flags;
}

/**
 * The first line of a comment record. A deleted placeholder shows its reason, its date and its `comment_id`, with no author,
 * scores, marks or flags of its own; the caller's position notes (`extraFlags`) still print, since a reply to a private
 * comment is marked whatever the reply is. Under hidden karma there are no votes, agreement or reactions.
 * Only the comment's own id is printed.
 */
function headerLine(c: CommentRecord, opts: CommentOpts, names: NameRegistry): Shown {
  const fields: string[] = [];
  if (opts.form === "thread" && opts.label !== undefined) fields.push(opts.label);
  const author = authorShown(c, opts, names);
  if (author !== undefined) fields.push(author.text);
  fields.push(minute(c.postedAt));
  if (c.placeholder === undefined) {
    const hidden = c.karmaHidden || c.karma === null;
    // No page draws a debate turn's vote buttons, so its vote count, AF karma and agreement are shown nowhere; its karma
    // is on the site's search page, and its reactions show under it.
    const turn = c.debateTurn;
    fields.push(karmaText(c.karma, turn ? null : c.votes, hidden));
    if (!hidden && !turn && c.reactions.agreement !== undefined) fields.push(agreementText(c.reactions.agreement));
    const mark = afMark(c.af, c.afKarma, hidden || turn, opts.alone === true ? "alone" : opts.form, opts.postAf === true);
    if (mark !== undefined) fields.push(mark);
    const reacts = hidden ? "" : reactSummary(visibleReacts(c.reactions));
    if (reacts !== "") fields.push(`reacts: ${reacts}`);
    fields.push(...commentFlags(c, opts.form));
  }
  fields.push(...(opts.extraFlags ?? []), `comment_id ${c.id}`);
  return { text: `▶ ${opts.marker === undefined ? "" : `${opts.marker} `}${fields.join(SEP)}`, names: author?.names ?? names };
}

/**
 * Thread form: the one header line. List form: that line plus, when the record has a place or a parent, the indented place line
 * (a place on `opts.underPostId` left out).
 * People (the author, a parent's author) print in full once per page (spec §4: `names`, which the result carries on), by name
 * after; places print in full.
 */
export function commentHeaderNamed(r: CommentRecord, opts: CommentOpts, names: NameRegistry): Shown {
  const head = headerLine(r, opts, names);
  if (opts.form === "thread") return head;
  const parent = r.parent === undefined ? { text: "", names: head.names } : parentShown(r.parent, head.names);
  const underPost = r.place?.kind === "post" && r.place.post.id === opts.underPostId;
  const where = [r.place === undefined || underPost ? "" : placeText(r.place), parent.text].filter((s) => s !== "");
  return { text: where.length === 0 ? head.text : `${head.text}\n  ${where.join(SEP)}`, names: parent.names };
}

/** `commentHeaderNamed`'s text; with no registry, every name in full. */
export function commentHeader(r: CommentRecord, opts: CommentOpts, names = NameRegistry.empty()): string {
  return commentHeaderNamed(r, opts, names).text;
}

/**
 * The header and the quoted body. A placeholder, or a record whose text was not fetched, has the header alone. The thread
 * form quotes the whole body; the list form quotes it cut at `bodyCapTokens` and, when words remain beyond the cut, adds
 * the unquoted `listCutMarker` line (a cut that leaves only whitespace has nothing to point at, so it adds none). Names as
 * `commentHeaderNamed`.
 */
export function commentBlockNamed(r: CommentRecord, opts: CommentOpts, names: NameRegistry): Shown {
  const head = commentHeaderNamed(r, opts, names);
  if (r.body === undefined || r.placeholder !== undefined) return head;
  const lines = [head.text];
  if (opts.form === "thread") {
    lines.push(quote(r.body));
  } else {
    const cut = sliceText(r.body, opts.bodyCapTokens ?? CONFIG.render.listCommentCapTokens);
    lines.push(quote(cut.text));
    if (cut.next !== undefined && cut.moreWords > 0) lines.push(listCutMarker(r.id));
  }
  return { text: lines.join("\n"), names: head.names };
}

/** `commentBlockNamed`'s text; with no registry, every name in full. */
export function commentBlock(r: CommentRecord, opts: CommentOpts, names = NameRegistry.empty()): string {
  return commentBlockNamed(r, opts, names).text;
}

// ---------- thread header and outline line

/** The root's karma and AF mark as the thread header and the outline print them; a placeholder root has neither. The id is `thread.rootId`. */
function rootScore(t: Thread, postAf: boolean): string[] {
  const root = t.root.c;
  if (root.placeholder !== undefined) return [];
  const hidden = root.karmaHidden || t.rootKarma === null;
  const out = [karmaText(t.rootKarma, null, hidden)];
  const mark = afMark(root.af, t.rootAfKarma, hidden, "thread", postAf);
  if (mark !== undefined) out.push(mark);
  return out;
}

/**
 * `## <label> · root by <person> · comment_id … · karma … · <AF mark> · N comments · M people · [contested N · ]newest <date>`.
 * With `rootBelow` (spec §5: the root's own line prints right below it and repeats those) the header drops the root's author,
 * id, karma and AF mark: `## <label> · N comments · M people · [contested N · ]newest <date>`. A header repeated above a page that
 * resumes inside the thread keeps the full form, since no root line follows it.
 */
export function threadHeader(rt: RankedThread, postAf: boolean, opts: { rootBelow: boolean } = { rootBelow: false }): string {
  const t = rt.thread;
  const root = opts.rootBelow ? [] : [`root by ${authorText(t.root.c)}`, `comment_id ${t.rootId}`, ...rootScore(t, postAf)];
  const fields = [`## ${rt.label}`, ...root, counted(t.size, "comment"), counted(t.participants, "person", "people")];
  if (t.contested > 0) fields.push(`contested ${fmtInt(t.contested)}`);
  fields.push(`newest ${day(t.newestMs)}`);
  return fields.join(SEP);
}

/**
 * `<label> · <person> · comment_id … · karma … · <AF mark> · N comments · [contested N · ]<date> · "<opening 60 characters>"`, the
 * opening only once the root's text is fetched. The person prints by name only when `names` introduced them (spec §4: the
 * trailing outline may shorten names that items shown whole introduced); the line itself introduces no one.
 */
export function outlineLine(rt: RankedThread, postAf: boolean, names = NameRegistry.empty()): string {
  const t = rt.thread;
  const root = t.root.c;
  const a = root.author;
  const person = root.placeholder === undefined && a.kind === "user" && names.canShorten({ kind: "user", id: a.id, name: oneLine(a.name, CONFIG.render.caps.name) })
    ? nameText(a.name)
    : authorText(root);
  const fields = [rt.label, person, `comment_id ${t.rootId}`, ...rootScore(t, postAf), counted(t.size, "comment")];
  if (t.contested > 0) fields.push(`contested ${fmtInt(t.contested)}`);
  fields.push(day(root.postedAt));
  if (root.body !== undefined && root.placeholder === undefined) {
    const opening = oneLine(root.body, OPENING_CHARS);
    if (opening !== "") fields.push(inQuotes(opening));
  }
  return fields.join(SEP);
}

// ---------- the outline and the match hits of a text (`get_post`, `get_tag`)

/**
 * `Outline (<n>): 1 A · 2 B · 3   B.1 …` on one line; over 25 % of the budget of `maxTokens`, only the top two levels, and
 * should even those pass it, as many of them as fit, then `…`. `capTokens` replaces that 25 % cap (get_post's slim header).
 */
export function textOutlineLine(raw: readonly Heading[], maxTokens: number, capTokens?: number): string {
  const cap = capTokens ?? Math.floor(CONFIG.render.shares.outline * Math.floor(CONFIG.render.fill * maxTokens));
  const head = `Outline (${fmtInt(raw.length)}): `;
  // A heading is a single-line field of forum text; the indentation `outlineText` adds is the line's own.
  const headings = raw.map((h) => ({ ...h, text: oneLine(h.text, CONFIG.render.caps.title) }));
  const line = (hs: readonly Heading[], more = false): string => head + outlineText(hs) + (more ? `${SEP}…` : "");
  const full = line(headings);
  if (estimateTokens(full) <= cap) return full;
  const top = headings.filter((h) => h.level <= 2);
  if (estimateTokens(line(top)) <= cap) return line(top);
  let lo = 1;
  let hi = top.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (estimateTokens(line(top.slice(0, mid), true)) <= cap) lo = mid;
    else hi = mid - 1;
  }
  return line(top.slice(0, lo), true);
}

/** A hit's first line, `section N · paragraph M` (no section before the first heading). */
function matchHitHeader(h: MatchHit): string {
  return `${h.section === null ? "" : `section ${h.section}${SEP}`}paragraph ${h.paragraph}`;
}

/** `match`: one matching paragraph as an item's text: `section N · paragraph M` (no section before the first heading), then the paragraph quoted. */
export function matchHitText(h: MatchHit): string {
  return `${matchHitHeader(h)}\n${quote(h.text)}`;
}

/** `match`: a hit as a page item, which a later page resumes under its own first line when the page cut it. */
export function matchHitItem(h: MatchHit): PageItem {
  return { text: matchHitText(h), header: matchHitHeader(h) };
}

// ---------- people, tags, sequences, revisions and search hits

/**
 * `<index>. ` (or `• `), the name, `user_slug`, `user_id`, karma, `AF karma` (when there is some, or the person is a
 * member), `AF member`, `member since <date>`, the site counters with `~`; then the bio line, indented to the prefix's width.
 */
export function userCard(u: UserRecord, index?: number): string {
  const prefix = index === undefined ? "• " : `${index}. `;
  const facts = [nameText(u.name), `user_slug ${u.slug}`, `user_id ${u.id}`, `karma ${fmtInt(u.karma)}`];
  if (u.afKarma !== 0 || u.afMember) facts.push(FLAG.afKarma(u.afKarma));
  if (u.afMember) facts.push(AF_MEMBER);
  facts.push(`member since ${day(u.createdAt)}`, `~${counted(u.postCount, "post")}`, `~${counted(u.commentCount, "comment")}`);
  const lines = [prefix + facts.join(SEP)];
  const bio = oneLine(u.bioExcerpt, CONFIG.render.bioCardChars);
  if (bio !== "") lines.push(`${" ".repeat(prefix.length)}> bio: ${bio}`);
  return lines.join("\n");
}

export interface TagCardOpts {
  /** Print the `  > <excerpt>` line of the description. */
  excerpt?: boolean;
  /** The excerpt's cap, when it is not the post and tag excerpt cap (`find` cuts it at 100). */
  excerptChars?: number;
}

/** The tag card (its name at the name cap), its parent as a tag reference; `opts.excerpt` adds the `  > <excerpt>` line of the description. The post counter is the site's own and appears in cards only. */
export function tagCard(t: TagRecord, opts: TagCardOpts = {}): string {
  return tagCardShown(t, NameRegistry.empty(), opts).text;
}

/**
 * `tagCard`, names once per page (`names`): the card's own name is printed with its labels and counts for collisions (`seen`); its
 * parent prints in full once and by name after (an admin-only parent always in full, with its flag).
 */
export function tagCardShown(t: TagRecord, names: NameRegistry, opts: TagCardOpts = {}): Shown {
  let reg = names.seen({ kind: "tag", id: t.id, name: oneLine(t.name, CONFIG.render.caps.name) });
  const facts = [
    nameText(t.name), `tag_slug ${t.slug}`, `tag_id ${t.id}`, `page type: ${t.pageType}`,
    ...(t.adminOnly ? [FLAG.ADMIN_ONLY_PAGE] : []), `~${counted(t.postCount, "tagged post")} ${SITE_COUNTER}`,
  ];
  const p = t.parent;
  if (p !== undefined) {
    const parent = p.adminOnly
      ? { text: tagRefText(p), names: seenAll(reg, tagNames(p)) }
      : mention(reg, "tag", p.id, p.name, (n) => `${inQuotes(n)} (tag_slug ${p.slug})`, inQuotes);
    reg = parent.names;
    facts.push(`parent: ${parent.text}`);
  }
  const lines = [`• ${facts.join(SEP)}`];
  const excerpt = opts.excerpt ? oneLine(t.excerpt, opts.excerptChars ?? CONFIG.render.excerptChars) : "";
  if (excerpt !== "") lines.push(`  > ${excerpt}`);
  return { text: lines.join("\n"), names: reg };
}

/** `"<title>" — <author> · sequence_id … · ~N posts (site counter) · created <date> · [collection_slug …] · AF | LW only[ · not in the site's sequence lists]`, then the description excerpt. */
export function sequenceLine(s: SequenceRecord): string {
  return sequenceLineShown(s, NameRegistry.empty()).text;
}

/** `sequenceLine`, names once per page (`names`): the author prints in full once and by name after. */
export function sequenceLineShown(s: SequenceRecord, names: NameRegistry): Shown {
  const author = personShown(s.author, names);
  const facts = [author.text, `sequence_id ${s.id}`, `~${counted(s.postsCount, "post")} ${SITE_COUNTER}`, `created ${day(s.createdAt)}`];
  if (s.collectionSlug) facts.push(`collection_slug ${oneLine(s.collectionSlug, CONFIG.render.caps.name)}`);
  facts.push(afWord(s.af));
  if (s.hiddenFromLists) facts.push(FLAG.HIDDEN_SEQUENCE);
  const lines = [`• ${titleText(s.title)} — ${facts.join(SEP)}`];
  const excerpt = oneLine(s.excerpt, CONFIG.render.sequenceExcerptChars);
  if (excerpt !== "") lines.push(`  > ${excerpt}`);
  return { text: lines.join("\n"), names: author.names };
}

/**
 * Where a wiki edit landed, from the page's tag reference: the page, one of its lenses, the summary of the page,
 * or the summary of one of its lenses. A record that lacks the lens or the summary it names still says which part it was.
 */
export function wikiEditPageText(p: WikiEditPage): string {
  const page = tagRefText(p.page);
  const lens = p.lens === undefined ? "lens" : `lens ${nameText(p.lens.title)} (lens_slug ${p.lens.slug})`;   // a lens name is a name (60)
  const summary = p.summaryId === undefined ? "summary" : `summary (summary_id ${p.summaryId})`;
  switch (p.part) {
    case "page": return page;
    case "lens": return `${lens} of ${page}`;
    case "summary": return `${summary} of ${page}`;
    case "lens summary": return `${summary} of ${lens} of ${page}`;
  }
}

/**
 * `• revision_id … · v… · <ISO time> · <kind>[ by <editor>] · forum change count +a/−r chars · N words` (no count for a dialogue's), then the
 * labels (one equal to the kind is not repeated), the folded image copies and the wiki page and part. The editor is named only
 * when the record has one (none on a document whose author is hidden); a zero change prints no count (C-CHANGEMETRICS).
 * The document's own id is not printed.
 */
export function revisionLine(r: RevisionRecord): string {
  const facts = [`revision_id ${r.id}`, `v${r.version}`, instant(r.editedMs)];
  const edit = [r.kind ?? "", r.editor === undefined ? "" : `by ${personText(r.editor)}`].filter((part) => part !== "").join(" ");
  if (edit !== "") facts.push(edit);
  if (r.change !== undefined && (r.change.added !== 0 || r.change.removed !== 0)) {
    facts.push(`forum change count +${fmtInt(r.change.added)}/−${fmtInt(r.change.removed)} chars`);
  }
  if (r.wordCount !== undefined) facts.push(counted(r.wordCount, "word"));
  facts.push(...r.labels.filter((label) => label !== r.kind));
  if (r.cdnCopiesFolded === 1) facts.push("+ automatic image copy");
  else if (r.cdnCopiesFolded > 1) facts.push(`+ ${fmtInt(r.cdnCopiesFolded)} automatic image copies`);
  if (r.page !== undefined) facts.push(wikiEditPageText(r.page));
  return `• ${facts.join(SEP)}`;
}

/** `snippet: "…"` on one line, highlight marks as `**`, at most the snippet cap. */
export function snippetText(s: string): string {
  return `snippet: ${inQuotes(oneLine(s.replace(HIGHLIGHT_TAGS, "**"), CONFIG.render.caps.snippet))}`;
}

// Layer 3. Revision records and their labels: a REV_ROW becomes a `RevisionRecord` with its edit kind, editor, the forum's
// change count and its own labels; `labelRevisions` folds the automatic image copies into the edit before them and marks
// repeated version strings over the rows it returns; `originalOf` picks the version current at publication; `allListed` is
// the fullness test; `wordDiff` is the local word diff of two public texts (the forum's `RevisionsDiff` is never used), its
// paragraphs placed as `match` numbers them (`blocksOf`), and `diffHunks` cuts it into hunks of the sentences each change touches;
// `findIntroduction` is the one k-ary search for the version that introduced a phrase, shared by `get_history` and
// `first_use`. Rows arrive already public (`revisionsOnDocument` of a confirmed document, or wiki edits that passed
// `revisionRowPublic`). Nothing here throws or logs; `findIntroduction` only awaits the texts its caller fetches (a failure
// there propagates). This is the only module that imports jsdiff.
import { type ChangeObject, diffArrays } from "diff";
import { contains } from "../text/phrases";
import { blocksOf } from "./markdown";
import type { ClassifiedPhrase, RawRevRow, RevisionDoc, RevisionLabel, RevisionRecord } from "../types";
import { authorOf, wikiEditPage } from "./visibility";

/** Every pre-2019-02-13 text was copied into a migration snapshot on 2019-02-13, dated back to its posting time. */
export const SNAPSHOT_BEFORE_MS = Date.parse("2019-02-14T00:00:00.000Z");
/** C-PRE2019: a text posted before 13 February 2019 exists only as the import's snapshot, whatever row stands first in its list. */
export const IMPORTED_BEFORE_MS = Date.parse("2019-02-13T00:00:00.000Z");
/** The import ran twice, the second pass on 14 February, so a snapshot row can be dated up to the end of that day. */
const SNAPSHOT_ROWS_BEFORE_MS = Date.parse("2019-02-15T00:00:00.000Z");
/** Snapshots carry a 24-hex ObjectId, never a 17-character forum id. */
const SNAPSHOT_ID = /^[0-9a-f]{24}$/;
/** Publish revisions land 0.14–0.6 s after `postedAt`; anything within 5 s still counts as published. */
const PUBLICATION_SLACK_MS = 5_000;
/** The commit message of the forum's automatic copies of external images. */
const CDN_COMMIT_MESSAGE = "Move images to CDN";
const CDN_COPY: RevisionLabel = "image copy to CDN";
const REPEATS: RevisionLabel = "version number repeats";

/** The edit kind of each `updateType`. */
const KIND_OF_UPDATE: Readonly<Record<NonNullable<RawRevRow["updateType"]>, RevisionRecord["kind"]>> = {
  initial: "first version",
  major: "published",
  minor: "edit",
  patch: "small automatic save",
};

/** Whether a post's own publication date was sent but cannot be read. */
const publicationUnknown = (doc: RevisionDoc): boolean => doc.postedAt !== undefined && !Number.isFinite(Date.parse(doc.postedAt));

/**
 * Whether a row was saved as `doc` was published: a major update later, or on a wiki page, which is never published, is a major
 * edit; `undefined` when either date cannot be read.
 */
function publishing(doc: RevisionDoc, editedMs: number): boolean | undefined {
  if (doc.postedAt === undefined) return false;
  const publishedMs = Date.parse(doc.postedAt);
  if (!Number.isFinite(publishedMs) || !Number.isFinite(editedMs)) return undefined;
  return editedMs <= publishedMs + PUBLICATION_SLACK_MS;
}

/** A major update is the publication or a later major edit; with a date that cannot be read it is not told which (no kind). */
function majorKind(atPublication: boolean | undefined): RevisionRecord["kind"] {
  return atPublication === undefined ? null : atPublication ? "published" : "major edit";
}

/** The 2019 import snapshot is recognised by its id, its missing update type and its backdated date. */
function isSnapshot(raw: RawRevRow, editedMs: number): boolean {
  return raw.updateType === null && SNAPSHOT_ID.test(raw._id) && editedMs < SNAPSHOT_ROWS_BEFORE_MS;
}

/**
 * The record of one visible revision row. A row with `updateType: null` that is not a snapshot
 * (or an update type the forum adds later) has no kind. No editor is named on a `hideAuthor` document or on a
 * system revision (`userId: null`); a deleted editor is `account not publicly visible`. `change` is the forum's own count and can
 * differ from the visible diff, so 0/0 is labelled and never read as "no change". Wiki
 * edits of `revisionsByUser` and the feeds (rows that carry a `tag`, `lens` or `summary` key) name their page.
 */
export function toRevisionRecord(raw: RawRevRow, doc: RevisionDoc): RevisionRecord {
  const editedMs = Date.parse(raw.editedAt);
  const snapshot = isSnapshot(raw, editedMs);
  const change = raw.changeMetrics
    ? { added: raw.changeMetrics.added ?? 0, removed: raw.changeMetrics.removed ?? 0 }
    : undefined;
  const labels: RevisionLabel[] = [];
  if (snapshot) labels.push("2019 import snapshot");
  if (raw.commitMessage === CDN_COMMIT_MESSAGE) labels.push(CDN_COPY);
  if (change !== undefined && change.added === 0 && change.removed === 0) {
    labels.push("forum change count +0/−0 chars (the text may still have changed)");
  }
  if (doc.postedAt !== undefined && editedMs < Date.parse(doc.postedAt) - PUBLICATION_SLACK_MS) {
    labels.push("before publication");
  }
  const record: RevisionRecord = {
    id: raw._id,
    version: raw.version,
    editedAt: raw.editedAt,
    editedMs,
    kind: raw.updateType === null ? (snapshot ? "2019 import snapshot" : null) : raw.updateType === "major" ? majorKind(publishing(doc, editedMs))
      : (KIND_OF_UPDATE[raw.updateType] ?? null),
    ...(doc.dialogue !== true && { wordCount: raw.wordCount }),
    labels,
    cdnCopiesFolded: 0,
  };
  if (!doc.hideAuthor && raw.userId !== null) record.editor = authorOf(raw.user, { hideAuthor: false });
  if (change !== undefined) record.change = change;
  if ("tag" in raw || "lens" in raw || "summary" in raw) {
    const page = wikiEditPage(raw);
    if (page !== undefined) record.page = page;
  }
  return record;
}

/**
 * `rows` (newest first, in the forum's order) ordered by `editedAt`, newer (`new`) or older (`old`) first, ties by `tie`. A row
 * whose date cannot be read has no time to sort by, so it keeps the place the forum gave it: right after the row the forum
 * listed before it (first, when the forum listed it first), and in `old` order right before that row.
 */
export function byDate(
  rows: readonly RevisionRecord[], dir: "new" | "old", tie: (a: RevisionRecord, b: RevisionRecord) => number,
): RevisionRecord[] {
  // Runs that each start at a row whose date can be read, then the rows after it whose dates cannot; only the first run can start
  // with an unreadable date, and it is the newest.
  const runs: RevisionRecord[][] = [];
  for (const r of rows) {
    if (Number.isFinite(r.editedMs) || runs.length === 0) runs.push([r]);
    else runs.at(-1)!.push(r);
  }
  const headMs = (r: RevisionRecord): number => (Number.isFinite(r.editedMs) ? r.editedMs : Infinity);
  const sign = dir === "new" ? -1 : 1;
  runs.sort(([a], [b]) => (headMs(a!) !== headMs(b!) ? (headMs(a!) < headMs(b!) ? -sign : sign) : tie(a!, b!)));
  return dir === "new" ? runs.flat() : runs.flatMap((run) => [...run].reverse());
}

/**
 * The rows to list, newest first in and out. Each image copy to the CDN is folded into the
 * nearest older row that is not one ("+ automatic image copy"); a copy with no older edit stays a row. Then every row
 * whose version string occurs on two or more of the returned rows is labelled `version number repeats`; the label is
 * recomputed on every call, so labelling a list again (a cached list extended later) gives the same rows. Under
 * `hideAuthor` no row names an editor. The input records are copied, never mutated.
 */
export function labelRevisions(rows: readonly RevisionRecord[], doc: RevisionDoc): RevisionRecord[] {
  const keptOldestFirst: RevisionRecord[] = [];
  let olderEdit: RevisionRecord | undefined;   // the nearest older kept row that is not a CDN copy
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i];
    const cdnCopy = row.labels.includes(CDN_COPY);
    if (cdnCopy && olderEdit !== undefined) {
      olderEdit.cdnCopiesFolded += 1;
      olderEdit.textId = row.id;
      continue;
    }
    const copy: RevisionRecord = { ...row, labels: row.labels.filter((l) => l !== REPEATS) };
    if (doc.hideAuthor) delete copy.editor;
    keptOldestFirst.push(copy);
    if (!cdnCopy) olderEdit = copy;
  }
  const kept = keptOldestFirst.reverse();
  const versions = new Map<string, number>();
  for (const r of kept) versions.set(r.version, (versions.get(r.version) ?? 0) + 1);
  for (const r of kept) if ((versions.get(r.version) ?? 0) >= 2) r.labels.push(REPEATS);
  return kept;
}

export type OriginalResult =
  | { status: "found"; row: RevisionRecord; snapshot: boolean }
  | { status: "not yet" }
  | { status: "not available"; earliest?: RevisionRecord }
  /**
   * Not determined because of a date that cannot be read: `row`'s, a version that could be the published one, or (no `row`) the
   * post's own publication date.
   */
  | { status: "undated"; row?: RevisionRecord };

/** C-PRE2019: a text posted before the import has only its snapshot's wording, whatever row stands first. */
function found(row: RevisionRecord, doc: RevisionDoc): OriginalResult {
  const preImport = doc.postedAt !== undefined && Date.parse(doc.postedAt) < IMPORTED_BEFORE_MS;
  return { status: "found", row, snapshot: row.kind === "2019 import snapshot" || preImport };
}

/**
 * The original. For posts it is the newest visible row edited at most 5 s after
 * `postedAt`, determined as soon as the newest-first rows reach one; a pre-2019 text's original is its snapshot
 * (C-PRE2019). Image copies to the CDN fold into the preceding edit's line, so the original never lands
 * on one while that edit may still arrive on a later page: a qualifying row that is a CDN copy is passed over for an
 * older qualifying edit, and counts only once the list is complete (it then has no older edit); until then the
 * original is not determined yet. This also picks the edit when the rows are passed unfolded. When every public
 * version is listed (`complete`) and none qualifies, it is not available, and the earliest public version is given
 * for the message. Tags, lenses and summaries have no publication time: their original is the oldest public version,
 * known only once the list is complete.
 *
 * A row whose date cannot be read stands where the forum listed it (newest first): it is older than the row before it and newer
 * than the row after it. So it was saved by publication when a row before it was, and after publication when a row after it was
 * not. Otherwise, between the last row saved after publication and the first saved by it, it could be the published version:
 * the original is then `undated`, not decided as if its date were known.
 */
export function originalOf(rowsNewestFirst: readonly RevisionRecord[], doc: RevisionDoc, complete: boolean): OriginalResult {
  if (publicationUnknown(doc)) return { status: "undated" };
  if (doc.postedAt !== undefined) {
    const publishedByMs = Date.parse(doc.postedAt) + PUBLICATION_SLACK_MS;
    const unsure: RevisionRecord[] = [];   // the undated rows that may have been saved by publication, newest first
    const first = rowsNewestFirst.findIndex((r) => {
      if (!Number.isFinite(r.editedMs)) unsure.push(r);
      else if (r.editedMs <= publishedByMs) return true;
      else unsure.length = 0;   // an undated row before a row saved after publication was saved after it too
      return false;
    });
    // Every row from `first` on was saved by publication; the original is the newest of them that is not an image copy.
    const byPublication = first >= 0 ? rowsNewestFirst.slice(first) : [];
    const original = byPublication.find((r) => !r.labels.includes(CDN_COPY));
    // An undated image copy is passed over for an edit wherever its date falls, so only an undated edit leaves the original
    // open while an edit saved by publication is known; with none known, an undated copy may be the original once the list
    // is complete. Until then an older edit may still arrive and settle it: not determined yet.
    const unsureEdit = unsure.find((r) => !r.labels.includes(CDN_COPY));
    if (unsureEdit !== undefined && (first >= 0 || complete)) return { status: "undated", row: unsureEdit };
    if (unsure.length > 0 && original === undefined && complete) return { status: "undated", row: unsure[0] };
    if (original !== undefined) return found(original, doc);
    if (first >= 0 && complete) return found(byPublication[0]!, doc);
  }
  if (!complete) return { status: "not yet" };
  const oldest = rowsNewestFirst.at(-1);
  if (oldest === undefined) return { status: "not available" };
  return doc.postedAt !== undefined ? { status: "not available", earliest: oldest } : found(oldest, doc);
}

/**
 * Whether a raw page held every stored row. `totalCount` is used only for this test (it is
 * inconsistent, and never printed); without it, a page shorter than its limit is the last one. A short or empty
 * page says nothing about the rows that follow a full one.
 */
export function allListed(page: { rows: number; limit: number; totalCount: number | null }): boolean {
  return page.totalCount !== null ? page.totalCount < page.limit : page.rows < page.limit;
}

// ---------------- word diffs ----------------

/** One token of a changed paragraph's diff: common (as the newer text has it), removed or added; `brk` when a line break follows it. */
export interface DiffToken { text: string; kind: "common" | "removed" | "added"; brk: boolean }
/**
 * Where a changed paragraph stands in the newer text, numbered as `match` numbers its paragraphs: `paragraph` with the `section` it
 * starts under; or, for a paragraph the newer text does not have (`after`), after paragraph `paragraph` (0: before paragraph 1) and
 * in that paragraph's section.
 */
export interface DiffPlace { section: number | null; paragraph: number; after: boolean }
/** A changed paragraph: its tokens, its place, and in a named dialogue the label of the turn it is in (when that label is unchanged). */
export interface DiffParagraph { tokens: DiffToken[]; place: DiffPlace; speaker?: string }
export interface DiffResult { paragraphs: DiffParagraph[]; added: number; removed: number; changed: number }
/** One hunk of a diff: the sentences one or more nearby changes touch (or a word window), marked, at its paragraph's place. */
export interface Hunk { section: number | null; paragraph: number; after: boolean; text: string }
/** A named dialogue's speaker labels and turn ends in the newer text, by line (`processBody`'s `labels` and `turnEnds`). */
export interface DiffTurns { labels: readonly number[]; turnEnds: readonly number[] }

/**
 * A changed paragraph pair that needs more token edits than this is shown removed and added whole. jsdiff runs
 * synchronously in time that grows with the edit count (a rewritten 10,000-word paragraph, such as a large table, took
 * about 10 s); a paragraph with more changes than this does not read as an inline diff anyway.
 */
const MAX_TOKEN_EDITS = 1_000;
/**
 * The same bound on the paragraph-level diff: a text whose paragraphs need more edits than this is one region, its
 * paragraphs paired in order (a text rewritten throughout reads no better paragraph-matched).
 */
const MAX_PARAGRAPH_EDITS = 1_000;
/** A stretch of jsdiff's output: common items, or one maximal run of adjacent removed and added parts. */
type Run<T> = { common: T[] } | { removed: T[]; added: T[] };

/** `into.push(...items)` without the spread: a common run of a long text can hold more items than the call stack takes as arguments. */
function append<T>(into: T[], items: readonly T[]): void {
  for (const item of items) into.push(item);
}

function runsOf<T>(parts: readonly ChangeObject<T[]>[]): Run<T>[] {
  const runs: Run<T>[] = [];
  for (const part of parts) {
    if (!part.added && !part.removed) {
      runs.push({ common: part.value });
      continue;
    }
    let change = runs.at(-1);
    if (change === undefined || "common" in change) {
      change = { removed: [], added: [] };
      runs.push(change);
    }
    append(part.added ? change.added : change.removed, part.value);
  }
  return runs;
}

function tokensOf(paragraph: string): string[] {
  return paragraph.split(/\s+/u).filter(Boolean);
}

/** A paragraph's tokens, each with whether a line break follows it inside the paragraph (so a diff keeps the lines). */
interface Lined { tokens: string[]; breaks: boolean[] }
function linedOf(paragraph: string): Lined {
  const tokens: string[] = [];
  const breaks: boolean[] = [];
  for (const line of paragraph.split("\n")) {
    const words = tokensOf(line);
    if (words.length === 0) continue;
    if (breaks.length > 0) breaks[breaks.length - 1] = true;
    for (const w of words) {
      tokens.push(w);
      breaks.push(false);
    }
  }
  return { tokens, breaks };
}

/** Tokens `from` to `to` of a paragraph, of one kind, with their own line breaks. */
function span(l: Lined, from: number, to: number, kind: DiffToken["kind"]): DiffToken[] {
  return l.tokens.slice(from, to).map((text, k) => ({ text, kind, brk: l.breaks[from + k]! }));
}

/**
 * One changed paragraph against its counterpart: common tokens as the newer text has them, each change its removed then its
 * added tokens; the whole pair as one change when it needs more than `MAX_TOKEN_EDITS` edits. Line breaks inside the paragraph
 * are kept: the newer text's for common and added tokens, the older text's for removed ones (and around words removed alone).
 */
function tokenDiff(a: string, b: string, counts: { added: number; removed: number }): DiffToken[] {
  const older = linedOf(a), newer = linedOf(b);
  const parts = diffArrays(older.tokens, newer.tokens, { maxEditLength: MAX_TOKEN_EDITS });
  const out: DiffToken[] = [];
  let i = 0, j = 0;   // tokens of `a` and `b` walked so far
  for (const run of parts !== undefined ? runsOf(parts) : [{ removed: older.tokens, added: newer.tokens }]) {
    if ("common" in run) {
      append(out, span(newer, j, j + run.common.length, "common"));
      i += run.common.length;
      j += run.common.length;
      continue;
    }
    if (run.removed.length > 0) {
      const removed = span(older, i, i + run.removed.length, "removed");
      const last = removed.at(-1)!;
      // Removed words followed by added ones are one change, on one line.
      if (run.added.length > 0) last.brk = false;
      const prev = out.at(-1);
      if (run.added.length === 0 && prev !== undefined) {
        // Removed words alone sit on their older line: the break before them is the older text's, and the newer
        // text's break at that point, when the older text has none there, follows them.
        const before = older.breaks[i - 1]!;
        last.brk ||= prev.brk && !before;
        prev.brk = before;
      }
      append(out, removed);
    }
    append(out, span(newer, j, j + run.added.length, "added"));
    i += run.removed.length;
    j += run.added.length;
    counts.removed += run.removed.length;
    counts.added += run.added.length;
  }
  return out;
}

/** A paragraph removed or added whole, its lines kept. */
const wholeTokens = (p: string, kind: DiffToken["kind"]): DiffToken[] => {
  const l = linedOf(p);
  return span(l, 0, l.tokens.length, kind);
};

const OPEN = { common: "", removed: "[-", added: "{+" } as const;
const CLOSE = { common: "", removed: "-]", added: "+}" } as const;

/**
 * Tokens as printed: common ones as they are, each run of removed or added ones inside `[-…-]` or `{+…+}`, each token followed by
 * a line break or a space as it says (the last by nothing). A mark wraps only the tokens given, so any stretch of a diff prints
 * with its marks balanced.
 */
export function markedText(tokens: readonly DiffToken[]): string {
  let out = "";
  tokens.forEach((t, k) => {
    const prev = tokens[k - 1];
    const next = tokens[k + 1];
    if (prev?.kind !== t.kind) out += OPEN[t.kind];
    out += t.text;
    if (next?.kind !== t.kind) out += CLOSE[t.kind];
    if (next !== undefined) out += t.brk ? "\n" : " ";
  });
  return out;
}

/**
 * The local word diff of two public texts, `a` the older. Paragraphs are the blocks between blank lines, as `match` reads them
 * (`blocksOf`), diffed with jsdiff by their words, so a paragraph whose words are unchanged (only its whitespace differs) is common;
 * each maximal run of removed and added paragraphs is one region, whose removed and added paragraphs are paired in order and
 * diffed by whitespace-separated tokens, a paragraph left over being removed or added whole. Only changed paragraphs are
 * returned, each with its place in `b` (`DiffPlace`): a paired or added paragraph is its newer paragraph, a removed one is after
 * the newer paragraph before it. In a named dialogue (`turns`, of `b`) a speaker's label is no paragraph, and a paragraph in a
 * turn whose label is unchanged carries that label as `speaker`. `added` and `removed` count tokens; `changed` counts the
 * entries. A paragraph diff that needs more than `MAX_PARAGRAPH_EDITS` edits is one region of every paragraph (jsdiff's time
 * grows with the edit count, and the diff is synchronous).
 */
export function wordDiff(a: string, b: string, turns?: DiffTurns): DiffResult {
  const words = (p: string): string => tokensOf(p).join(" ");
  const older = blocksOf(a).map((x) => x.text);
  const blocks = blocksOf(b, turns === undefined ? undefined : new Set(turns.labels));
  const newer = blocks.map((x) => x.text);
  const counts = { added: 0, removed: 0 };
  const found: { tokens: DiffToken[]; at: number; after: boolean }[] = [];   // `at`: the block of `b` it is, or follows (-1: none)
  const changedBlocks = new Set<number>();
  let inNewer = 0;   // paragraphs of `b` walked so far
  let inOlder = 0;   // and of `a`
  const parts = diffArrays(older.map(words), newer.map(words), { maxEditLength: MAX_PARAGRAPH_EDITS });
  for (const run of parts !== undefined ? runsOf(parts) : [{ removed: older.map(words), added: newer.map(words) }]) {
    if ("common" in run) {
      inNewer += run.common.length;
      inOlder += run.common.length;
      continue;
    }
    // The paragraphs as written (the run holds their words only), so a diff keeps their line breaks.
    const removed = older.slice(inOlder, inOlder + run.removed.length);
    const added = newer.slice(inNewer, inNewer + run.added.length);
    const paired = Math.min(removed.length, added.length);
    for (let i = 0; i < paired; i += 1) found.push({ tokens: tokenDiff(removed[i]!, added[i]!, counts), at: inNewer + i, after: false });
    for (const p of removed.slice(paired)) {
      counts.removed += tokensOf(p).length;
      found.push({ tokens: wholeTokens(p, "removed"), at: inNewer + paired - 1, after: true });
    }
    added.slice(paired).forEach((p, i) => {
      counts.added += tokensOf(p).length;
      found.push({ tokens: wholeTokens(p, "added"), at: inNewer + paired + i, after: false });
    });
    for (let i = 0; i < added.length; i += 1) changedBlocks.add(inNewer + i);
    inNewer += run.added.length;
    inOlder += run.removed.length;
  }
  const ends = turns?.turnEnds ?? [];
  /**
   * The label of the turn block `k` is in (`after`: the turn its last line is in), when that label is unchanged: the nearest label
   * before it, unless a turn ends between the two (text outside the dialogue).
   */
  const speakerOf = (k: number, after: boolean): string | undefined => {
    const line = k < 0 ? 0 : after ? blocks[k]!.last + 1 : blocks[k]!.first;
    for (let l = k - (after ? 0 : 1); l >= 0; l -= 1) {
      const block = blocks[l]!;
      if (block.label) return changedBlocks.has(l) ? undefined : block.text;
      if (ends.some((e) => e >= block.first && e < line)) return undefined;
    }
    return undefined;
  };
  const paragraphs = found.map(({ tokens, at, after }): DiffParagraph => {
    const block = at < 0 ? undefined : blocks[at]!;
    // A label is no paragraph: a change of one is placed after the paragraph before it.
    const place: DiffPlace = block === undefined ? { section: null, paragraph: 0, after: true }
      : { section: block.section, paragraph: block.paragraph, after: after || block.label };
    const speaker = turns === undefined || block?.label === true ? undefined : speakerOf(at, after);
    return { tokens, place, ...(speaker !== undefined && { speaker }) };
  });
  return { paragraphs, added: counts.added, removed: counts.removed, changed: paragraphs.length };
}

/** A token that ends a sentence: `.`, `!` or `?`, then perhaps closing quotes, brackets or emphasis; or one a line break follows. */
const SENTENCE_END = /[.!?]["'\u{201D}\u{2019})\]*_]*$/u;
/**
 * A token whose final `.` belongs to an abbreviation, not a sentence end: initials and dotted letters (`J.`, `U.S.`, `e.g.`,
 * `i.e.`) and common titles and short forms. `etc.` is left out: it ends sentences as often as not.
 */
const ABBREVIATION = /^(?:(?:\p{L}\.)+|mr|mrs|ms|dr|prof|st|sr|jr|vs|cf|al|fig|vol|approx|ca)\.?$/iu;
const isAbbreviation = (text: string): boolean => ABBREVIATION.test(text.replace(/^[("'\u{201C}\u{2018}[*_]+/u, ""));
const endsSentence = (t: DiffToken): boolean => t.brk || (SENTENCE_END.test(t.text) && !isAbbreviation(t.text));

/** A stretch `[from, to)` of a paragraph's tokens to print, with whether it was cut inside a sentence on either side. */
interface Window { from: number; to: number; cutBefore: boolean; cutAfter: boolean }

/**
 * The hunks of a diff, in order: each maximal run of removed and added tokens (a change) shows the sentences it touches
 * (`SENTENCE_END`; the run itself is whole); when those hold more than `maxWords` tokens, a window of `maxWords` tokens around
 * the change instead (the change whole and the rest split evenly before and after it, within its sentences), with `…` on each
 * side cut inside a sentence; a change longer than `maxWords` is shown alone. Hunks of one paragraph that overlap or touch merge.
 * Windows are stretches of the diff's tokens, never of its printed text, so every mark a hunk opens it closes. In a named
 * dialogue each hunk opens with its turn's label.
 */
export function diffHunks(d: DiffResult, maxWords: number): Hunk[] {
  const hunks: Hunk[] = [];
  for (const p of d.paragraphs) {
    const t = p.tokens;
    const windows: Window[] = [];
    for (let s = 0; s < t.length; s += 1) {
      if (t[s]!.kind === "common") continue;
      let e = s;
      while (e < t.length && t[e]!.kind !== "common") e += 1;
      let from = s, to = e;
      while (from > 0 && !endsSentence(t[from - 1]!)) from -= 1;
      while (to < t.length && !endsSentence(t[to - 1]!)) to += 1;
      let w: Window = { from, to, cutBefore: false, cutAfter: false };
      if (to - from > maxWords) {
        const room = Math.max(0, maxWords - (e - s));
        const after = Math.min(to - e, room - Math.min(s - from, Math.floor(room / 2)));
        const before = Math.min(s - from, room - after);
        w = { from: s - before, to: e + after, cutBefore: s - before > from, cutAfter: e + after < to };
      }
      const last = windows.at(-1);
      if (last !== undefined && w.from <= last.to) {
        if (w.to >= last.to) Object.assign(last, { to: w.to, cutAfter: w.cutAfter });
      } else windows.push(w);
      s = e - 1;
    }
    for (const w of windows) {
      const body = `${w.cutBefore ? "… " : ""}${markedText(t.slice(w.from, w.to))}${w.cutAfter ? " …" : ""}`;
      hunks.push({ ...p.place, text: p.speaker === undefined ? body : `${p.speaker}\n\n${body}` });
    }
  }
  return hunks;
}

// ---------------- phrase introduction ----------------

export interface IntroSeries { key: string; rows: readonly RevisionRecord[]; phrases: readonly ClassifiedPhrase[] }
/** Each phrase's interval of row indexes, keyed `<series key>|<phrase.given>`: absent at `lo`, present at `hi`. */
export type IntroState = Record<string, { lo: number; hi: number }>;

/**
 * One series' probe rows for a round of `findIntroduction`: at most `probes` rows, placed per distinct open interval
 * `(lo, hi)` (one with a row inside it; shared intervals once, nested or overlapping ones as they are), never over their
 * hull, where every probe could fall in the gap between two phrases' intervals and none narrow. Every interval gets one
 * probe (when there are more intervals than probes, those with the most rows inside, ties to the lower `lo`); the rest go
 * one at a time to the interval whose spacing `(hi − lo) / (k + 1)` is widest, ties to the lower `lo`, never more than
 * the rows inside it. An interval with `k` probes takes the rows `lo + round(i (hi − lo) / (k + 1))`, i = 1..k, so a
 * single interval is probed as an even spread of `min(probes, hi − lo − 1)` rows. Deduplicated and ascending.
 */
function probeRows(intervals: readonly { lo: number; hi: number }[], probes: number): number[] {
  const inside = ({ lo, hi }: { lo: number; hi: number }): number => hi - lo - 1;
  const shares = [...new Map(intervals.filter((v) => inside(v) > 0).map(({ lo, hi }) => [`${lo}:${hi}`, { lo, hi, k: 0 }])).values()]
    .sort((a, b) => a.lo - b.lo || a.hi - b.hi);
  // The sort is stable, so among intervals with as many rows inside, the lower `lo` comes first.
  for (const v of [...shares].sort((a, b) => inside(b) - inside(a)).slice(0, Math.max(0, probes))) v.k = 1;
  for (let left = probes - shares.filter((v) => v.k > 0).length; left > 0; left -= 1) {
    let widest: (typeof shares)[number] | undefined;
    for (const v of shares) {
      // (hi − lo) / (k + 1) compared exactly, by cross-multiplying; on a tie the interval met first (the lower `lo`) stays
      if (v.k < inside(v) && (widest === undefined || (v.hi - v.lo) * (widest.k + 1) > (widest.hi - widest.lo) * (v.k + 1))) widest = v;
    }
    if (widest === undefined) break;
    widest.k += 1;
  }
  const rows = shares.flatMap(({ lo, hi, k }) =>
    Array.from({ length: k }, (_, i) => lo + Math.round(((i + 1) * (hi - lo)) / (k + 1))).filter((j) => j > lo && j < hi));
  return [...new Set(rows)].sort((x, y) => x - y);
}

/**
 * The version that introduced each phrase, by a k-ary search over each series' visible
 * rows (oldest first; the phrase absent at the first row and present at the last, or within the interval carried in
 * `state`). Each round sends one `fetchTexts` call (one forum request) with up to `probes` rows per series that still
 * has an unresolved phrase, all series together. A series' rows are spread over its unresolved phrases' distinct open
 * intervals, not their hull (`probeRows`): each interval gets at least one row inside it when there are no more intervals
 * than probes, so every unresolved phrase narrows every round and a continuation always makes progress. Each phrase reads
 * only the probes strictly inside its own interval and narrows to the first transition among them from absent to present
 * (present = `contains(…) === "exact"`), so a phrase removed and re-added is dated by its first appearance among
 * the probes. At most `rounds` rounds; none when nothing is open (adjacent rows need no text). A phrase whose interval
 * closed is `found` at its `hi` row; one left open is reported `between` its two rows, and `state` holds every interval,
 * for a continuation.
 */
export async function findIntroduction(
  series: readonly IntroSeries[],
  fetchTexts: (ids: readonly string[]) => Promise<ReadonlyMap<string, string>>,
  opts: { rounds: number; probes: number; state?: IntroState },
): Promise<{ found: Record<string, RevisionRecord>; between: Record<string, { from: RevisionRecord; to: RevisionRecord }>; state: IntroState }> {
  const iv: IntroState = {};
  const searches = series.map((s) => ({
    s,
    phrases: s.phrases.map((phrase) => {
      const key = `${s.key}|${phrase.given}`;
      const start = opts.state?.[key] ?? { lo: 0, hi: s.rows.length - 1 };
      iv[key] = { lo: start.lo, hi: start.hi };
      return { key, phrase };
    }),
  }));
  for (let round = 0; round < opts.rounds; round += 1) {
    const plans = searches.map(({ s, phrases }) => {
      const open = phrases.filter(({ key }) => iv[key].hi - iv[key].lo > 1);
      return { s, open, idx: probeRows(open.map(({ key }) => iv[key]), opts.probes) };
    });
    const ids = [...new Set(plans.flatMap(({ s, idx }) => idx.map((j) => s.rows[j].id)))];
    if (ids.length === 0) break;
    const texts = await fetchTexts(ids);
    for (const { s, open, idx } of plans) {
      for (const { key, phrase } of open) {
        const { lo, hi } = iv[key];
        const probed = idx.flatMap((j) => {
          const text = j > lo && j < hi ? texts.get(s.rows[j].id) : undefined;
          return text === undefined ? [] : [{ j, present: contains(text, phrase) === "exact" }];
        });
        const newHi = probed.find((p) => p.present)?.j ?? hi;
        const absentBelow = probed.filter((p) => !p.present && p.j < newHi).map((p) => p.j);
        iv[key] = { lo: Math.max(lo, ...absentBelow), hi: newHi };
      }
    }
  }
  const found: Record<string, RevisionRecord> = {};
  const between: Record<string, { from: RevisionRecord; to: RevisionRecord }> = {};
  for (const { s, phrases } of searches) {
    for (const { key } of phrases) {
      const { lo, hi } = iv[key];
      if (hi - lo <= 1) found[key] = s.rows[hi];
      else between[key] = { from: s.rows[lo], to: s.rows[hi] };
    }
  }
  return { found, between, state: iv };
}

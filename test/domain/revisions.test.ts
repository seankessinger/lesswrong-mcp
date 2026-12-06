import { describe, expect, it } from "vitest";
import { allListed, diffHunks, labelRevisions, originalOf, toRevisionRecord, wordDiff } from "../../src/domain/revisions";
import type { RawRevRow, RevisionDoc } from "../../src/types";
import { SAMPLE_PERSON, rawRevRow, rawTagRef, rawUserRef } from "../support/builders";

const EY = rawUserRef({ _id: "nmk3nLpQE89dMRzzN", slug: "eliezer_yudkowsky", displayName: "Eliezer Yudkowsky", deleted: false, deleteContent: false });
const POSTED = "2022-06-05T22:05:52.224Z";
const AGI: RevisionDoc = { kind: "post", id: "uMQ3cqWDPHhjtiesc", hideAuthor: false, postedAt: POSTED, af: true };
const OLD: RevisionDoc = { kind: "post", id: "oldP0000000000001", hideAuthor: false, postedAt: "2010-03-13T10:00:00.000Z", af: false };
const TAG: RevisionDoc = { kind: "tag", id: "56yXXrcxRjrQs6z9R", hideAuthor: false };
/** A made-up anonymous post, and the fields that make a row its revision by its made-up author. */
const ANON_DOC: RevisionDoc = { kind: "post", id: "samplePost0000001", hideAuthor: true, postedAt: POSTED, af: true };
const OF_ANON: Partial<RawRevRow> = { documentId: ANON_DOC.id, userId: SAMPLE_PERSON._id, user: rawUserRef(SAMPLE_PERSON) };
const at = (ms: number) => new Date(Date.parse(POSTED) + ms).toISOString();
const CDN: Partial<RawRevRow> = { updateType: "patch", commitMessage: "Move images to CDN" };
let seq = 0;
/** A visible revision row of AGI Ruin's contents (§7.1 REV_ROW); every field the labels read is explicit. */
const row = (version: string, editedAt: string, o: Partial<RawRevRow> = {}): RawRevRow => rawRevRow({
  _id: `rev${String(++seq).padStart(14, "0")}`, documentId: "uMQ3cqWDPHhjtiesc", collectionName: "Posts",
  version, editedAt, updateType: "minor", commitMessage: "", changeMetrics: { added: 10, removed: 2 }, wordCount: 4410,
  userId: EY._id, user: EY, ...o,
});
const rec = (version: string, editedAt: string, o: Partial<RawRevRow> = {}, doc: RevisionDoc = AGI) => toRevisionRecord(row(version, editedAt, o), doc);
const SNAPSHOT_ID = "5c638b1f7a5d8b2e4c0f1a2b";

describe("toRevisionRecord (¶3.8.1, ¶4.11 step 4)", () => {
  it("the edit kind comes from updateType", () => {
    const kinds = (["initial", "major", "minor", "patch"] as const).map((u) => rec("1.0.0", at(500), { updateType: u }).kind);
    expect(kinds).toEqual(["first version", "published", "edit", "small automatic save"]);
  });

  it("a major update after publication is a major edit, and every major update of a wiki page is one", () => {
    expect(rec("2.0.0", at(86_400_000), { updateType: "major" }).kind).toBe("major edit");
    expect(rec("2.0.0", "2024-02-27T10:15:03.000Z", { updateType: "major" }, TAG).kind).toBe("major edit");
  });

  it("a major update is neither the published version nor a major edit when either date is unreadable", () => {
    const UNDATED_POST: RevisionDoc = { ...AGI, postedAt: "not a date" };
    expect(rec("2.0.0", at(86_400_000), { updateType: "major" }, UNDATED_POST).kind).toBeNull();
    expect(rec("2.0.0", "not a date", { updateType: "major" }).kind).toBeNull();
    expect(rec("2.0.0", at(86_400_000), { updateType: "major" }, UNDATED_POST).labels).not.toContain("before publication");
  });

  it("the record keeps its id, version, dates, word count and the forum's change count", () => {
    const r = rec("1.12.0", "2024-02-27T10:15:03.000Z", { changeMetrics: { added: 412, removed: 37 } });
    expect(r).toMatchObject({
      version: "1.12.0",
      editedAt: "2024-02-27T10:15:03.000Z", editedMs: Date.parse("2024-02-27T10:15:03.000Z"), kind: "edit",
      change: { added: 412, removed: 37 }, wordCount: 4410, labels: [], cdnCopiesFolded: 0,
    });
    expect(r.id).toMatch(/^rev\d{14}$/);
    expect(r.editor).toMatchObject({ kind: "user", id: "nmk3nLpQE89dMRzzN", slug: "eliezer_yudkowsky" });
    expect(r.page).toBeUndefined();
  });

  it("Q50.38 Q97 a 24-hex row with updateType null dated before 2019-02-14 is the 2019 import snapshot", () => {
    expect(rec("1.0.0", "2010-03-13T10:00:00.000Z", { _id: SNAPSHOT_ID, updateType: null, commitMessage: null }, OLD))
      .toMatchObject({ kind: "2019 import snapshot", labels: ["2019 import snapshot"] });
    expect(rec("1.1.0", "2019-03-01T00:00:00.000Z", { _id: "5c78a3b27a5d8b2e4c0f1a2b", updateType: null }, OLD)).toMatchObject({ kind: null, labels: [] });
    expect(rec("1.0.0", "2010-03-13T10:00:00.000Z", { updateType: null }, OLD)).toMatchObject({ kind: null, labels: [] });
  });

  it("the import's second pass on 14 February 2019 made snapshots too", () => {
    expect(rec("1.0.0", "2019-02-14T17:51:00.000Z", { _id: "5c65d0a97a5d8b2e4c0f1a2b", updateType: null, commitMessage: null }, OLD))
      .toMatchObject({ kind: "2019 import snapshot" });
  });

  it("Q50.39 C-CHANGEMETRICS 0/0 is labelled, never read as no change; no metrics → no change field", () => {
    expect(rec("1.11.0", at(900_000_000), { changeMetrics: { added: 0, removed: 0 } }).labels)
      .toEqual(["forum change count +0/−0 chars (the text may still have changed)"]);
    expect(rec("1.11.0", at(900_000_000), { changeMetrics: null }).change).toBeUndefined();
  });

  it("an automatic CDN copy is labelled image copy to CDN", () => {
    expect(rec("1.2.1", at(900_000_000), CDN)).toMatchObject({ kind: "small automatic save", labels: ["image copy to CDN"] });
  });

  it("before publication: edited more than 5 s before postedAt", () => {
    expect(rec("1.3.0", at(-5_001)).labels).toEqual(["before publication"]);
    expect(rec("1.3.0", at(-5_000)).labels).toEqual([]);
  });

  it("P7 Q116 no editor on a hideAuthor document; a system revision has none; a deleted editor is account not publicly visible", () => {
    expect(rec("1.1.0", at(900_000_000), OF_ANON, ANON_DOC).editor).toBeUndefined();
    expect(rec("1.1.0", at(900_000_000), { userId: null, user: null }).editor).toBeUndefined();
    expect(rec("1.1.0", at(900_000_000), { user: null }).editor).toEqual({ kind: "none", why: "account not publicly visible" });
  });

  it("a revisionsByUser row carries the wiki page it edited (P12 (c) through wikiEditPage)", () => {
    const tagRow = row("1.6.0", "2025-01-01T00:00:00.000Z", {
      documentId: "56yXXrcxRjrQs6z9R", collectionName: "Tags",
      tag: rawTagRef({ _id: "56yXXrcxRjrQs6z9R", name: "Interpretability (ML & AI)", slug: "interpretability-ml-and-ai" }), lens: null, summary: null,
    });
    expect(toRevisionRecord(tagRow, TAG).page).toMatchObject({ part: "page", page: { id: "56yXXrcxRjrQs6z9R", slug: "interpretability-ml-and-ai" } });
  });
});

describe("labelRevisions (rows newest first)", () => {
  it("Q50.37 Q97 a repeated version string is labelled on both rows", () => {
    const out = labelRevisions([rec("1.10.0", "2024-05-01T00:00:00.000Z"), rec("1.10.0", "2024-02-01T00:00:00.000Z"), rec("1.9.0", "2024-01-01T00:00:00.000Z")], AGI);
    expect(out.map((r) => r.labels)).toEqual([["version number repeats"], ["version number repeats"], []]);
  });

  it("image copies to the CDN fold into the preceding edit's line; one with no older edit stays a row", () => {
    const rows = [
      rec("1.3.0", "2024-02-27T10:15:03.000Z"), rec("1.2.1", "2023-05-01T00:00:03.000Z", CDN), rec("1.2.0", "2023-05-01T00:00:00.000Z"),
      rec("1.1.2", "2022-07-01T00:00:08.000Z", CDN), rec("1.1.1", "2022-07-01T00:00:01.000Z", CDN), rec("1.1.0", "2022-07-01T00:00:00.000Z"),
      rec("1.0.0", "2022-06-05T22:05:52.791Z", { updateType: "initial" }),
    ];
    expect(labelRevisions(rows, AGI).map((r) => [r.version, r.cdnCopiesFolded])).toEqual([["1.3.0", 0], ["1.2.0", 1], ["1.1.0", 2], ["1.0.0", 0]]);
    expect(labelRevisions([rec("1.1.0", "2022-07-01T00:00:00.000Z"), rec("1.0.1", "2022-06-30T00:00:00.000Z", CDN)], AGI).map((r) => r.version)).toEqual(["1.1.0", "1.0.1"]);
  });

  it("repeats are counted over the rows shown, after folding", () => {
    const rows = [rec("1.2.0", "2023-01-02T00:00:00.000Z"), rec("1.1.1", "2023-01-01T00:00:02.000Z", CDN), rec("1.1.1", "2023-01-01T00:00:01.000Z", CDN), rec("1.1.0", "2023-01-01T00:00:00.000Z")];
    expect(labelRevisions(rows, AGI).map((r) => [r.version, r.labels, r.cdnCopiesFolded])).toEqual([["1.2.0", [], 0], ["1.1.0", [], 2]]);
  });

  it("a page ending in a CDN copy is labelled, then extended with the older rows: the copy folds into the edit it copies and the repeats recompute", () => {
    const page = labelRevisions([rec("1.2.0", at(900_000)), rec("1.1.1", at(600_000), CDN)], AGI);
    expect(page.map((r) => [r.version, r.labels, r.cdnCopiesFolded])).toEqual([["1.2.0", [], 0], ["1.1.1", ["image copy to CDN"], 0]]);
    const all = labelRevisions([...page, rec("1.1.0", at(500_000)), rec("1.1.0", at(100_000))], AGI);
    expect(all.map((r) => [r.version, r.labels, r.cdnCopiesFolded])).toEqual([
      ["1.2.0", [], 0], ["1.1.0", ["version number repeats"], 1], ["1.1.0", ["version number repeats"], 0],
    ]);
  });

  it("P7 every row stays editor-free on a hideAuthor document", () => {
    expect(labelRevisions([rec("1.1.0", at(900_000_000), OF_ANON), rec("1.0.0", at(500), OF_ANON)], ANON_DOC).map((r) => r.editor)).toEqual([undefined, undefined]);
  });

  it("labelling its own output again changes nothing, and the input rows are never mutated", () => {
    const rows = [
      rec("1.2.0", "2023-05-01T00:00:00.000Z"), rec("1.1.0", "2023-01-02T00:00:00.000Z"), rec("1.1.0", "2023-01-01T00:00:03.000Z", CDN),
      rec("1.1.0", "2023-01-01T00:00:00.000Z"),
    ];
    const before = structuredClone(rows);
    const once = labelRevisions(rows, AGI);
    expect(once.map((r) => [r.version, r.labels, r.cdnCopiesFolded]))
      .toEqual([["1.2.0", [], 0], ["1.1.0", ["version number repeats"], 0], ["1.1.0", ["version number repeats"], 1]]);
    expect(labelRevisions(once, AGI)).toEqual(once);
    expect(rows).toEqual(before);
  });
});

describe("originalOf (¶4.11 step 5, §7.3)", () => {
  it("Q97 the original is the newest visible row edited at most 5 s after postedAt", () => {
    const rows = [rec("1.12.0", "2024-02-27T10:15:03.000Z"), rec("1.1.0", "2022-06-06T09:00:00.000Z"), rec("1.0.0", "2022-06-05T22:05:52.791Z", { updateType: "initial" })];
    expect(originalOf(rows, AGI, false)).toEqual({ status: "found", row: rows[2], snapshot: false });
  });

  it("a post whose publication date cannot be read has no original that can be named", () => {
    const UNDATED_POST: RevisionDoc = { ...AGI, postedAt: "not a date" };
    const rows = [rec("1.1.0", at(60_000)), rec("1.0.0", at(0), { updateType: "initial" })];
    expect(originalOf(rows, UNDATED_POST, true)).toEqual({ status: "undated" });
    expect(originalOf(rows, UNDATED_POST, false)).toEqual({ status: "undated" });
  });

  it("a version whose date cannot be read decides the original only where the forum's order settles it", () => {
    const after = (n: number) => rec(`1.${n}.0`, at(60_000 * n));
    const before = (n: number) => rec(`0.${n}.0`, at(-60_000 * n));
    const undated = (v: string) => rec(v, "not a date");
    // Between the last version saved after publication and the first saved by it: it may be the published one.
    const published = undated("1.0.0");
    expect(originalOf([after(1), published, before(1)], AGI, true)).toEqual({ status: "undated", row: published });
    expect(originalOf([after(1), published, before(1)], AGI, false)).toEqual({ status: "undated", row: published });
    // The oldest, with every other version after publication: it may be the published one, not "from after publication".
    const oldest = undated("1.0.0");
    expect(originalOf([after(2), after(1), oldest], AGI, true)).toEqual({ status: "undated", row: oldest });
    expect(originalOf([after(2), after(1), oldest], AGI, false)).toEqual({ status: "not yet" });
    // Newer than a version saved after publication: saved after it too.
    const newest = after(1);
    const first = before(1);
    expect(originalOf([undated("1.2.0"), newest, first], AGI, true)).toEqual({ status: "found", row: first, snapshot: false });
    // Older than a version saved by publication: saved by it too, and the newest such is the original.
    const byThen = before(1);
    const older = undated("0.0.1");
    expect(originalOf([after(1), byThen, older], AGI, true)).toEqual({ status: "found", row: byThen, snapshot: false });
    const copy = rec("0.1.1", at(-1_000), CDN);
    const edit = undated("0.1.0");
    expect(originalOf([after(1), copy, edit, before(2)], AGI, true)).toEqual({ status: "found", row: edit, snapshot: false });
  });

  it("an image copy whose date cannot be read leaves the original open only where an image copy could be it", () => {
    const after = (n: number) => rec(`1.${n}.0`, at(60_000 * n));
    const undatedCopy = (v: string) => rec(v, "not a date", CDN);
    // An edit saved by publication is known: the copy is passed over wherever its date falls, so that edit is the original.
    const edit = rec("0.1.0", at(-60_000));
    for (const complete of [true, false]) {
      expect(originalOf([after(1), undatedCopy("1.0.1"), edit], AGI, complete)).toEqual({ status: "found", row: edit, snapshot: false });
    }
    // Only an image copy is known to be saved by publication: an older edit may still arrive, so not determined yet...
    const datedCopy = rec("0.1.1", at(-1_000), CDN);
    expect(originalOf([after(1), undatedCopy("1.0.1"), datedCopy], AGI, false)).toEqual({ status: "not yet" });
    // ...and once the list is complete, either copy may be the published version.
    const copy = undatedCopy("1.0.1");
    expect(originalOf([after(1), copy, datedCopy], AGI, true)).toEqual({ status: "undated", row: copy });
    // An undated edit next to an undated copy is the version named as possibly published, not the copy.
    const undatedEdit = rec("1.0.0", "not a date");
    expect(originalOf([after(1), undatedCopy("1.0.1"), undatedEdit, edit], AGI, true)).toEqual({ status: "undated", row: undatedEdit });
  });

  it("+5 s is inclusive", () => {
    const edge = rec("1.0.0", at(5_000));
    expect(originalOf([edge], AGI, false)).toEqual({ status: "found", row: edge, snapshot: false });
    const late = rec("1.0.0", at(5_001));
    expect(originalOf([late], AGI, true)).toEqual({ status: "not available", earliest: late });
  });

  it("pre-publication saves (§7.2): the newest row at or before publication wins", () => {
    const rows = [rec("1.3.0", at(3_600_000)), rec("1.2.0", at(-60_000)), rec("1.1.0", at(-3_600_000))];
    expect(originalOf(rows, AGI, true)).toMatchObject({ status: "found", row: rows[1] });
  });

  it("C-PRE2019 a pre-2019 post's original is its February-2019 snapshot", () => {
    const snap = rec("1.0.0", "2010-03-13T10:00:00.000Z", { _id: SNAPSHOT_ID, updateType: null, commitMessage: null, documentId: "oldP0000000000001" }, OLD);
    expect(originalOf([snap], OLD, true)).toEqual({ status: "found", row: snap, snapshot: true });
  });

  it("C-PRE2019 a text posted before the import has only its snapshot's wording, whatever row stands first", () => {
    const doc: RevisionDoc = { kind: "post", id: "Dm2mXk94PATehdr9J", hideAuthor: false, postedAt: "2019-01-29T12:00:00.000Z", af: false };
    const first = rec("1.0.0", "2019-01-29T12:00:00.000Z", { updateType: null, documentId: doc.id }, doc);
    expect(originalOf([first], doc, true)).toEqual({ status: "found", row: first, snapshot: true });
  });

  it("not determined yet until a qualifying row or the whole list; not available when complete and none qualifies", () => {
    expect(originalOf([rec("1.4.0", at(900_000_000)), rec("1.3.0", at(800_000_000))], AGI, false)).toEqual({ status: "not yet" });
    const xts: RevisionDoc = { kind: "post", id: "Xts5wm3akbemk4pDa", hideAuthor: false, postedAt: "2020-11-21T00:00:00.000Z", af: false };
    const only = rec("1.0.0", "2021-11-11T00:00:00.000Z", { documentId: "Xts5wm3akbemk4pDa" }, xts);
    expect(originalOf([only], xts, true)).toEqual({ status: "not available", earliest: only });
  });

  it("¶4.11 step 4 a CDN copy is the original only once the list is complete: the edit it copies may still arrive", () => {
    const page = labelRevisions([rec("1.1.0", at(800_000_000)), rec("1.0.1", at(2_000), CDN)], AGI);
    expect(originalOf(page, AGI, false)).toEqual({ status: "not yet" });
    expect(originalOf(page, AGI, true)).toEqual({ status: "found", row: page[1], snapshot: false });
    const all = labelRevisions([...page, rec("1.0.0", at(300), { updateType: "initial" })], AGI);
    expect(originalOf(all, AGI, false)).toEqual({ status: "found", row: all[1], snapshot: false });
    expect(all[1]).toMatchObject({ version: "1.0.0", cdnCopiesFolded: 1 });
    const unfolded = [rec("1.1.0", at(800_000_000)), rec("1.0.1", at(2_000), CDN), rec("1.0.0", at(300), { updateType: "initial" })];
    expect(originalOf(unfolded, AGI, false)).toEqual({ status: "found", row: unfolded[2], snapshot: false });
  });

  it("tags, lenses and summaries: the original is the oldest public version", () => {
    const rows = ["1.6.0", "1.5.0", "1.1.0"].map((v, i) =>
      rec(v, `2025-0${3 - i}-01T00:00:00.000Z`, { documentId: "56yXXrcxRjrQs6z9R", collectionName: "Tags" }, TAG));
    expect(originalOf(rows, TAG, true)).toEqual({ status: "found", row: rows[2], snapshot: false });
    expect(originalOf(rows, TAG, false)).toEqual({ status: "not yet" });
    expect(originalOf([], TAG, true)).toEqual({ status: "not available" });
  });
});

describe("allListed (¶3.6 fullness test)", () => {
  it("Q50.40 totalCount is used only to tell whether the raw page was full", () => {
    expect(allListed({ rows: 12, limit: 1000, totalCount: 12 })).toBe(true);
    expect(allListed({ rows: 0, limit: 1000, totalCount: 0 })).toBe(true);
    expect(allListed({ rows: 990, limit: 1000, totalCount: 1050 })).toBe(false);
    expect(allListed({ rows: 0, limit: 2, totalCount: 59 })).toBe(false);
    expect(allListed({ rows: 1000, limit: 1000, totalCount: 1000 })).toBe(false);
    expect(allListed({ rows: 40, limit: 1000, totalCount: null })).toBe(true);
    expect(allListed({ rows: 1000, limit: 1000, totalCount: null })).toBe(false);
  });
});

// ---------------- diff hunks (spec §8) ----------------

const count = (s: string, mark: string): number => s.split(mark).length - 1;
/** `{+`/`+}` and `[-`/`-]` occur as often as each other. */
const balanced = (s: string): boolean => count(s, "{+") === count(s, "+}") && count(s, "[-") === count(s, "-]");
const wordsIn = (s: string): number => s.split(/\s+/u).filter(Boolean).length;
const filler = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `w${from + i}`).join(" ");

describe("diffHunks: each change as the sentences it touches, up to 60 words", () => {
  it("an abbreviation's period does not end the sentence, so the hunk starts at the sentence's real start", () => {
    const hunk = (a: string, b: string): string[] => diffHunks(wordDiff(a, b), 60).map((h) => h.text);
    expect(hunk("Mr. Smith went. Dr. Who came.", "Mr. Smith left. Dr. Who came.")).toEqual(["Mr. Smith [-went.-] {+left.+}"]);
    expect(hunk("Before. One (e.g. this) changes now.", "Before. One (e.g. this) changed now."))
      .toEqual(["One (e.g. this) [-changes-] {+changed+} now."]);
    expect(hunk("Before. The U.S. and J. Doe agree here.", "Before. The U.S. and J. Doe agreed here."))
      .toEqual(["The U.S. and J. Doe [-agree-] {+agreed+} here."]);
  });

  it("a two-word edit in a long paragraph is one hunk: the whole changed sentence, both marks, no other sentence", () => {
    const sentences = Array.from({ length: 30 }, (_, i) => `Sentence ${i} says ${filler(8, i * 10)}.`);
    const edited = sentences.map((s, i) => (i === 14 ? s.replace("w140 w141", "harbor ladder") : s));
    const a = `Intro.\n\n${sentences.join(" ")}`;
    const b = `Intro.\n\n${edited.join(" ")}`;
    const hunks = diffHunks(wordDiff(a, b), 60);
    expect(hunks).toEqual([{
      section: null, paragraph: 2, after: false,
      text: "Sentence 14 says [-w140 w141-] {+harbor ladder+} w142 w143 w144 w145 w146 w147.",
    }]);
    expect(wordsIn(hunks[0]!.text)).toBeLessThanOrEqual(60);
  });

  it("a change inside a 200-word sentence is a word window around it, cut on both sides with …, its marks balanced", () => {
    const a = `${filler(200)}.`;
    const b = `${filler(100)} inserted words ${filler(100, 100)}.`;
    const [hunk, ...rest] = diffHunks(wordDiff(a, b), 60);
    expect(rest).toHaveLength(0);
    expect(hunk!.text.startsWith("… ")).toBe(true);
    expect(hunk!.text.endsWith(" …")).toBe(true);
    expect(hunk!.text).toContain("{+inserted words+}");
    expect(balanced(hunk!.text)).toBe(true);
    // 60 words of the diff, plus the two … marks
    expect(wordsIn(hunk!.text)).toBe(62);
    // A second change 50 words on: the two windows overlap, so they are one hunk (tokens 71–182 of the diff's 203: w71 to w179).
    const two = diffHunks(wordDiff(a, b.replace("w150", "changed")), 60);
    expect(two).toHaveLength(1);
    expect(two[0]!.text).toMatch(/^… w71 .*\{\+inserted words\+\}.*\[-w150-\] \{\+changed\+\}.* w179 …$/u);
  });

  it("a window never cuts a mark open: a change longer than the window is shown whole, cut only around it", () => {
    const a = `${filler(100)}.`;
    const b = `${filler(50)} ${filler(80, 500)} ${filler(50, 50)}.`;
    for (const h of diffHunks(wordDiff(a, b), 60)) expect(balanced(h.text)).toBe(true);
    const long = diffHunks(wordDiff(`${filler(300)}.`, `${filler(150)} ${filler(5, 900)} ${filler(150, 150)}.`), 20);
    expect(long).toHaveLength(1);
    expect(long[0]!.text).toMatch(/^… .*\{\+w900 w901 w902 w903 w904\+\}.* …$/u);
    expect(balanced(long[0]!.text)).toBe(true);
  });

  it("windows are cut on diff tokens, never inside a removed or added run: marks stay balanced whatever the window", () => {
    const a = `${filler(200)}.`;
    const b = `${filler(200)}`.replace(/w(7\d)\b/gu, "x$1") + ".";   // w70–w79 changed, a run of 20 tokens
    for (const max of [5, 10, 25, 60]) {
      for (const h of diffHunks(wordDiff(a, b), max)) expect(balanced(h.text), `${max}: ${h.text}`).toBe(true);
    }
  });

  it("changes whose hunks overlap or touch merge; far apart in one paragraph they are separate hunks with the same place", () => {
    const s = (i: number, w = "word") => `Sentence ${i} has a ${w} here.`;
    const all = Array.from({ length: 20 }, (_, i) => s(i));
    const a = all.join(" ");
    const near = all.map((x, i) => (i === 3 ? s(3, "change") : i === 4 ? s(4, "edit") : x)).join(" ");
    expect(diffHunks(wordDiff(a, near), 60).map((h) => h.text)).toEqual([
      "Sentence 3 has a [-word-] {+change+} here. Sentence 4 has a [-word-] {+edit+} here.",
    ]);
    const far = all.map((x, i) => (i === 2 ? s(2, "change") : i === 15 ? s(15, "edit") : x)).join(" ");
    expect(diffHunks(wordDiff(a, far), 60)).toEqual([
      { section: null, paragraph: 1, after: false, text: "Sentence 2 has a [-word-] {+change+} here." },
      { section: null, paragraph: 1, after: false, text: "Sentence 15 has a [-word-] {+edit+} here." },
    ]);
  });

  it("a sentence ends at . ! or ? (closing quotes, brackets and emphasis after it included) or at a line break", () => {
    const a = 'He said "Stop!" Then it moved. Was it? *Yes.* The list:\n- one item\n- two item';
    const b = 'He said "Stop!" Then it ran. Was it? *Yes.* The list:\n- one item\n- two items';
    expect(diffHunks(wordDiff(a, b), 60).map((h) => h.text)).toEqual(["Then it [-moved.-] {+ran.+}", "- two [-item-] {+items+}"]);
  });

  it("places: the newer text's paragraph numbers and sections, as match counts them; a paragraph only the older text has is after one", () => {
    const a = "Intro stays.\n\nOld first.\n\n# Heading\n\nKept here.\n\nGone paragraph.\n\nEnd stays.";
    const b = "Intro stays.\n\nNew first.\n\n# Heading\n\nKept here.\n\nEnd stays.\n\nAdded at the end.";
    expect(diffHunks(wordDiff(a, b), 60)).toEqual([
      { section: null, paragraph: 2, after: false, text: "[-Old-] {+New+} first." },
      { section: 1, paragraph: 4, after: true, text: "[-Gone paragraph.-]" },
      { section: 1, paragraph: 6, after: false, text: "{+Added at the end.+}" },
    ]);
    expect(diffHunks(wordDiff("Gone first.\n\nStays.", "Stays."), 60)).toEqual([{ section: null, paragraph: 0, after: true, text: "[-Gone first.-]" }]);
  });

  it("a paragraph under 60 words changed throughout prints whole, as the paragraph diff reads", () => {
    const a = "Keep.\n\n- one\n- two old\n- three";
    const b = "Keep.\n\n- one\n- two new\n- three\n- four";
    expect(diffHunks(wordDiff(a, b), 60).map((h) => h.text)).toEqual(["- two [-old-] {+new+}", "{+- four+}"]);
    expect(diffHunks(wordDiff("Same.", "Same. And a new sentence."), 60).map((h) => h.text)).toEqual(["{+And a new sentence.+}"]);
    expect(diffHunks(wordDiff("Same.\n\nText.", "Same.\n\nText."), 60)).toEqual([]);
  });

  it("in a named dialogue a hunk opens with the label of the turn its change is in, which takes no paragraph number", () => {
    const a = "**Alice:**\n\nHello there, Bob.\n\n**Bob:**\n\nHi Alice.";
    const b = "**Alice:**\n\nHello there, Bob.\n\n**Bob:**\n\nHi Alice, how are you?";
    const hunks = diffHunks(wordDiff(a, b, { labels: [0, 4], turnEnds: [2, 6] }), 60);
    expect(hunks).toEqual([{ section: null, paragraph: 2, after: false, text: "**Bob:**\n\nHi [-Alice.-] {+Alice, how are you?+}" }]);
  });
});

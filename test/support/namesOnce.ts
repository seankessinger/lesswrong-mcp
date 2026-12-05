// test/support/namesOnce.ts — checks that a rendered page obeys "name once" (spec §4): people and titles always print in full,
// and a tag prints short only after a labelled full form of it.
//
// Slot-aware, so it needs no allow-list: a name counts only where the server prints a person, title or tag. Every person and
// title slot must carry its label right there; every short tag mention must have a labelled full form earlier on the page. Text inside fenced
// forum text and `> ` lines is ignored.
//   full  = any quoted string followed by ` (user_slug `, ` (user_id `, ` (tag_slug `, ` (post_id ` or ` (sequence_id `
//           (a tag's relevance number may come between: `"AI" 9 (tag_slug ai)`).
//   person slots = the authors after ` — ` in a record line (`• "Title" — "A" (user_slug a), "B" +7`; the title is never a
//           slot), the names after `coauthor; primary ` and `primary; coauthors `, the quoted string after `by ` (`root by`,
//           revision `by`, the Request line's post echo, the debate-turn flag `reply to a debate turn by "…"`), the author
//           of a `▶` comment header or debate turn (its first quoted string), a list-form parent's
//           author (`reply to "…" (`), and a quoted string followed by ` · comment_id ` (outline line).
//   title slots = the first quoted string of a record line when ` — ` follows it (`• "Title" — "A" (user_slug a) · post_id X`,
//           `1. "Title" — …`): labelled when `post_id ` or `sequence_id ` is on that line or on the indented line under it
//           (a full post record prints it there); and a comment's place, `on "…"` at the start of a line or after a label's
//           `) `, which must carry its label (`on "P" (post_id p)`). The subject named in a message line is no slot.
//           and the sequence named after `in the next|previous sequence of <slug>: ` (`"T" (sequence_id s)`).
//   tag slots = the quoted names after `tags ` (`tags (relevance): …`, `tags "T" (tag_slug t), "U"`).
// The title line (`<tool> — <subject>`) is no slot: it names the subject, which the Request line under it labels.
// Returns one failure per person or title printed without its label, and one per short tag name with no full form before its
// first short mention.

const FENCED = /^--- begin text ([0-9a-f]{6}) [^\n]*$[\s\S]*?(?:^--- end text \1 ---$|(?![\s\S]))/gm;
const QUOTED_LINE = /^[ \t]*>.*$/gm;
const TITLE = /^[a-z_]+ — [^\n]*/;
const Q = String.raw`"((?:[^"\\\n]|\\.)*)"`;
/** The label after a name, after a tag's relevance number when one is printed (`"AI" 9 (tag_slug ai)`). */
const LABEL = String.raw` (?:−?[\d,]+ )?\((?:user_slug|user_id|tag_slug|post_id|sequence_id) `;

const FULL = new RegExp(`${Q}(?=${LABEL})`, "g");
const NAME_LIST = String.raw`(?:"(?:[^"\\\n]|\\.)*"(?: \([^)\n]*\))?(?:, )?)+`;
const RECORD = new RegExp(String.raw`^[ \t]*(?:•|\d+\.)[ \t]+"(?:[^"\\\n]|\\.)*" — (${NAME_LIST})`);
const BY = new RegExp(String.raw`\bby ${Q}`, "g");
const COAUTHORS = new RegExp(String.raw`\b(?:coauthor; primary|primary; coauthors) (${NAME_LIST})`, "g");
const PARENT = new RegExp(String.raw`\breply to ${Q}(?= \()`, "g");
const OUTLINE = new RegExp(`(?<!\\bby )${Q}(?= · comment_id )`, "g");
const TAGS = /\btags (?=\(relevance\): |")/;
/** The neighbouring sequence a post's cross-sequence line names: `in the next sequence of <slug>: "Title"`, which must carry its `sequence_id`. */
const NEIGHBOUR = new RegExp(String.raw`\bin the (?:next|previous) sequence of [^:\n]*: ${Q}`, "g");
const RECORD_TITLE = new RegExp(String.raw`^[ \t]*(?:•|\d+\.)[ \t]+${Q} — `);
const TITLE_ID = /(?:^|[ \t])(?:post_id|sequence_id) /;
const PLACE = new RegExp(String.raw`(?:^[ \t]*|\) )on ${Q}`, "g");
const PLACE_LABEL = /^ \((?:post_id|tag_slug|tag_id|lens_slug|summary_id) /;
const ANY_QUOTED = new RegExp(Q, "g");

type Hit = { name: string; at: number; person: boolean };

function quotedIn(src: string, base: number, hits: Hit[], person: boolean): void {
  for (const m of src.matchAll(ANY_QUOTED)) hits.push({ name: m[1]!, at: base + m.index!, person });
}

export function checkNamesOnce(page: string): string[] {
  const text = page.replace(TITLE, "").replace(FENCED, "").replace(QUOTED_LINE, "");
  const full = new Map<string, number>();
  for (const m of text.matchAll(FULL)) if (!full.has(m[1]!)) full.set(m[1]!, m.index!);

  const slots: Hit[] = [];
  const titles: Hit[] = [];
  let lineAt = 0;
  const lines = text.split("\n");
  for (const [i, line] of lines.entries()) {
    const title = RECORD_TITLE.exec(line);
    if (title) {
      const next = lines[i + 1] ?? "";
      const labelled = TITLE_ID.test(line) || (/^[ \t]+/.test(next) && TITLE_ID.test(next.trimStart().slice(0, "sequence_id ".length)));
      if (!labelled) titles.push({ name: title[1]!, at: lineAt + title.index, person: false });
    }
    for (const m of line.matchAll(PLACE)) {
      const after = line.slice(m.index! + m[0].length);
      if (!PLACE_LABEL.test(after)) titles.push({ name: m[1]!, at: lineAt + m.index!, person: false });
    }
    for (const m of line.matchAll(NEIGHBOUR)) {
      if (!text.slice(lineAt + m.index! + m[0].length).startsWith(" (sequence_id ")) titles.push({ name: m[1]!, at: lineAt + m.index!, person: false });
    }
    const rec = RECORD.exec(line);
    if (rec) quotedIn(rec[1]!, lineAt + rec.index + rec[0].length - rec[1]!.length, slots, true);
    for (const m of line.matchAll(COAUTHORS)) quotedIn(m[1]!, lineAt + m.index! + m[0].length - m[1]!.length, slots, true);
    for (const m of line.matchAll(BY)) slots.push({ name: m[1]!, at: lineAt + m.index! + "by ".length, person: true });
    for (const m of line.matchAll(PARENT)) slots.push({ name: m[1]!, at: lineAt + m.index! + "reply to ".length, person: true });
    if (line.startsWith("▶")) {
      const first = new RegExp(Q).exec(line);
      if (first) slots.push({ name: first[1]!, at: lineAt + first.index, person: true });
    }
    for (const m of line.matchAll(OUTLINE)) slots.push({ name: m[1]!, at: lineAt + m.index!, person: true });
    const tags = TAGS.exec(line);
    if (tags) quotedIn(line.slice(tags.index + tags[0].length), lineAt + tags.index + tags[0].length, slots, false);
    lineAt += line.length + 1;
  }

  const failures: string[] = [];
  const untitled = new Set<string>();
  for (const s of titles.sort((a, b) => a.at - b.at)) {
    if (!untitled.has(s.name)) failures.push(`title "${s.name}" printed without its id`);
    untitled.add(s.name);
  }
  const seen = new Set<string>();
  const unlabelled = new Set<string>();
  const labelled = new RegExp(`^${LABEL}`);
  for (const s of slots.sort((a, b) => a.at - b.at)) {
    const isFull = labelled.test(text.slice(s.at + s.name.length + 2));
    if (isFull) continue;
    if (s.person) {
      if (!unlabelled.has(s.name)) failures.push(`person "${s.name}" printed without its label`);
      unlabelled.add(s.name);
      continue;
    }
    if (seen.has(s.name)) continue;
    const f = full.get(s.name);
    seen.add(s.name);
    if (f === undefined || f > s.at) failures.push(`short name "${s.name}" has no labelled full form before it`);
  }
  return failures;
}

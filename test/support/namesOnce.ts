// test/support/namesOnce.ts — checks that a rendered page obeys "name once" (spec §4).
//
// Slot-aware, so it needs no allow-list: a name counts only where the server prints a person or tag, and every such
// short mention must have a labelled full form earlier on the page. Text inside fenced forum text and `> ` lines is ignored.
//   full  = any quoted string followed by ` (user_slug `, ` (user_id `, ` (tag_slug `, ` (post_id ` or ` (sequence_id `
//           (a tag's relevance number may come between: `"AI" 9 (tag_slug ai)`).
//   slots = the authors after ` — ` in a record line (`• "Title" — "A" (user_slug a), "B" +7`; the title is never a slot),
//           the quoted string after `by ` (`root by`, revision `by`, request echo), the author of a `▶` comment header
//           (its first quoted string), a quoted string followed by ` · comment_id ` (outline line), and the quoted
//           names after `tags ` (`tags (relevance): …`, `tags "T" (tag_slug t), "U"`).
// The title line (`<tool> — <subject>`) is no slot: it names the subject, which the Request line under it labels.
// Returns one failure per short name that has no full form before its first short mention.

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
const OUTLINE = new RegExp(`${Q}(?= · comment_id )`, "g");
const TAGS = /\btags (?=\(relevance\): |")/;
const ANY_QUOTED = new RegExp(Q, "g");

type Hit = { name: string; at: number };

function quotedIn(src: string, base: number, hits: Hit[]): void {
  for (const m of src.matchAll(ANY_QUOTED)) hits.push({ name: m[1]!, at: base + m.index! });
}

export function checkNamesOnce(page: string): string[] {
  const text = page.replace(TITLE, "").replace(FENCED, "").replace(QUOTED_LINE, "");
  const full = new Map<string, number>();
  for (const m of text.matchAll(FULL)) if (!full.has(m[1]!)) full.set(m[1]!, m.index!);

  const slots: Hit[] = [];
  let lineAt = 0;
  for (const line of text.split("\n")) {
    const rec = RECORD.exec(line);
    if (rec) quotedIn(rec[1]!, lineAt + rec.index + rec[0].length - rec[1]!.length, slots);
    for (const m of line.matchAll(BY)) slots.push({ name: m[1]!, at: lineAt + m.index! + "by ".length });
    if (line.startsWith("▶")) {
      const first = new RegExp(Q).exec(line);
      if (first) slots.push({ name: first[1]!, at: lineAt + first.index });
    }
    for (const m of line.matchAll(OUTLINE)) slots.push({ name: m[1]!, at: lineAt + m.index! });
    const tags = TAGS.exec(line);
    if (tags) quotedIn(line.slice(tags.index + tags[0].length), lineAt + tags.index + tags[0].length, slots);
    lineAt += line.length + 1;
  }

  const failures: string[] = [];
  const seen = new Set<string>();
  const labelled = new RegExp(`^${LABEL}`);
  for (const s of slots.sort((a, b) => a.at - b.at)) {
    if (seen.has(s.name)) continue;
    const f = full.get(s.name);
    const isFull = labelled.test(text.slice(s.at + s.name.length + 2));
    if (isFull) continue;
    seen.add(s.name);
    if (f === undefined || f > s.at) failures.push(`short name "${s.name}" has no labelled full form before it`);
  }
  return failures;
}

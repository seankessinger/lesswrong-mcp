// test/support/namesOnce.ts — checks that a rendered page obeys "name once" (spec §4).
//
// Rule (precision on the server's own formats over generality): every double-quoted
// string outside fenced forum text and outside `> ` quote lines is a mention. It is
// "full" when immediately followed by ` (user_slug `, ` (user_id `, ` (tag_slug `,
// ` (post_id ` or ` (sequence_id `, else "short". Only names that have a full mention
// somewhere on the page, or that the caller lists in `extraNames`, are checked; this
// keeps unlabelled post titles in record lines and snippets from being false positives.
// Each checked name must have a full mention before its first short mention.
// Returns one failure string per offending name.

const FENCED = /^--- begin text ([0-9a-f]{6}) [^\n]*$[\s\S]*?(?:^--- end text \1 ---$|(?![\s\S]))/gm;
const QUOTED_LINE = /^[ \t]*>.*$/gm;
const MENTION = /"((?:[^"\\\n]|\\.)*)"( \((?:user_slug|user_id|tag_slug|post_id|sequence_id) )?/g;

export function checkNamesOnce(page: string, extraNames: readonly string[] = []): string[] {
  const text = page.replace(FENCED, "").replace(QUOTED_LINE, "");
  const firstFull = new Map<string, number>();
  const firstShort = new Map<string, number>();
  for (const m of text.matchAll(MENTION)) {
    const target = m[2] ? firstFull : firstShort;
    if (!target.has(m[1]!)) target.set(m[1]!, m.index!);
  }
  const failures: string[] = [];
  for (const [name, at] of firstShort) {
    const full = firstFull.get(name);
    if (full === undefined && !extraNames.includes(name)) continue;
    if (full === undefined || full > at) failures.push(`short name "${name}" has no labelled full form before it`);
  }
  return failures;
}

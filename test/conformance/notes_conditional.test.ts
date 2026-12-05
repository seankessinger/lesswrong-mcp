// Conditional notes (idea 2): a note prints on exactly the pages where the misreading it prevents can happen.
//  - Figure notes (C-COUNTER, C-KARMA, C-FRONTPAGE): the note is on the page if and only if the page shows its figure, on
//    every page of every golden case, continuation pages included. The detectors are read from the page text outside forum
//    text and are deliberately looser than production's (`COUNTER_MARK`), so a counter form the production regex misses fails here.
//  - C-SEARCH is checked from the search kind, C-TAGGED from the tool and its `tag` argument; they are not figures.
//  - C-PRE2019 is not checked by date: pages showing old dates without imported text correctly carry no note.
// The pages are the golden suite's: the same harness, the same first call and the same cursor follow-up (test/golden.test.ts).
import { describe, it, expect } from "vitest";
import { GOLDEN } from "../support/goldenCases";
import { createHarness } from "../support/harness";
import { CAVEAT } from "../../src/render/messages";

interface Page { label: string; isError: boolean; text: string }

/** Forum text, as `figureNotes` (src/render/layout.ts) skips it: fenced blocks, quoted lines and double-quoted spans. */
const FENCED = /^--- begin text ([0-9a-f]{6}) [^\n]*$[\s\S]*?(?:^--- end text \1 ---$|(?![\s\S]))/gm;
const QUOTED_LINE = /^[ \t]*>.*$/gm;
const QUOTED_SPAN = /"(?:[^"\\\n]|\\.)*"/g;
const serverText = (text: string): string => text.replace(FENCED, "").replace(QUOTED_LINE, "").replace(QUOTED_SPAN, "");
const NOTES_LINE = /^Notes: .*$/m;
const notesLine = (text: string): string => NOTES_LINE.exec(text)?.[0] ?? "";
/** What figure detection reads: server text without the Notes line, which quotes caveat wording (C-FRONTPAGE contains "not frontpaged"). */
const figureText = (text: string): string => serverText(text.replace(NOTES_LINE, ""));

/** Any `~` followed by a digit (or a thousands comma / minus sign before it): a counter in any form. */
const LOOSE_COUNTER = /~[\d,−]/;
const AF_KARMA = /\bAF karma [\d−]/;
const NOT_FRONTPAGED = /\bnot frontpaged\b/;

/** Expected failures, each fixed by a later task; anything else failing is a defect and is not listed here. */
const EXPECTED: Record<string, string> = {
  // Task 2 (figure notes decided by what the page shows): find pushes C-COUNTER / C-KARMA unconditionally.
  "find collection 1 C-COUNTER": "Task 2",
  "find collection 1 C-KARMA": "Task 2",
  "find continuation 1 C-KARMA": "Task 2",
  "find continuation 2 C-KARMA": "Task 2",
  "find five titles best match 1 C-KARMA": "Task 2",
  // Task 3 (C-SEARCH worded per search kind): post searches say the comment clauses, user searches carry the note at all.
  "search phrases 1 C-SEARCH": "Task 3",
  "search phrases 2 C-SEARCH": "Task 3",
  "search loose 1 C-SEARCH": "Task 3",
  "search empty 1 C-SEARCH": "Task 3",
  "search kind user 1 C-SEARCH": "Task 3",
  "search kind tag 1 C-SEARCH": "Task 3",
  "search af_only 1 C-SEARCH": "Task 3",
  "search user filter 1 C-SEARCH": "Task 3",
  "search user filter many hits 1 C-SEARCH": "Task 3",
  "search filters only by user 1 C-SEARCH": "Task 3",
  // Task 4 (C-TAGGED on an empty get_tag post list: get_tag adds it only when posts are shown).
  "get_tag core grouping 1 C-TAGGED": "Task 4",
  "get_tag admin-only page 1 C-TAGGED": "Task 4",
};

const memo = new Map<string, Promise<Page[]>>();
function pagesOf(c: (typeof GOLDEN)[number]): Promise<Page[]> {
  let p = memo.get(c.name);
  if (p === undefined) {
    p = (async () => {
      const h = createHarness({ families: c.families, extra: c.extra?.() });
      const first = await h.call(c.tool, c.args);
      const pages: Page[] = [{ label: `${c.name} 1`, isError: first.isError === true, text: first.text }];
      if (c.follow) {
        const m = /cursor "(c_[A-Za-z0-9_-]{22})"/.exec(first.text);
        expect(m, "the first page printed a cursor").not.toBeNull();
        const next = await h.call(c.tool, c.followMax === undefined ? { cursor: m![1] } : { cursor: m![1], max_tokens: c.followMax });
        pages.push({ label: `${c.name} 2`, isError: next.isError === true, text: next.text });
      }
      return pages;
    })();
    memo.set(c.name, p);
  }
  return p;
}

/** One test per case page and rule; a rule in EXPECTED runs as `.fails` and names the task that fixes it. */
function rule(id: string, label: string, check: () => Promise<void>): void {
  const key = `${label} ${id}`;
  const t = key in EXPECTED ? it.fails : it;
  t(`${key}${key in EXPECTED ? ` (expected to fail until ${EXPECTED[key]})` : ""}`, check);
}

/** The search kind a `search` call asks for (`post` by default). */
const searchKind = (args: Record<string, unknown>): string => (typeof args.kind === "string" ? args.kind : "post");
const SEARCH_POST = "Search sees only current text, dated by first posting, and omits negative-karma and unlisted posts.";
const SEARCH_TAG = "Search sees only current text.";

describe("notes print exactly where their figure is shown", () => {
  for (const c of GOLDEN) {
    // A page count is known only by running the case; the follow-up page has its own tests.
    const labels = c.follow ? [`${c.name} 1`, `${c.name} 2`] : [`${c.name} 1`];
    labels.forEach((label, i) => {
      const page = async (): Promise<Page> => (await pagesOf(c))[i];
      const figure = (id: string, shown: (own: string) => boolean, note: string): void => rule(id, label, async () => {
        const p = await page();
        if (p.isError) return;
        const own = figureText(p.text);
        expect(notesLine(p.text).includes(note), `${id} note carried`).toBe(shown(own));
      });
      figure("C-COUNTER", (own) => LOOSE_COUNTER.test(own), CAVEAT["C-COUNTER"]);
      figure("C-KARMA", (own) => AF_KARMA.test(own), CAVEAT["C-KARMA"]);
      figure("C-FRONTPAGE", (own) => NOT_FRONTPAGED.test(own), CAVEAT["C-FRONTPAGE"]);

      if (c.tool === "search") {
        rule("C-SEARCH", label, async () => {
          const p = await page();
          if (p.isError) return;
          const notes = notesLine(p.text);
          const kind = searchKind(c.args);
          if (kind === "user" || kind === "sequence") expect(notes).not.toContain("Search sees");
          else if (kind === "post") expect(notes).toContain(SEARCH_POST);
          else if (kind === "tag") expect(notes).toContain(SEARCH_TAG);
          else expect(notes).toContain(CAVEAT["C-SEARCH"]);
        });
      }

      // Every page that shows a tag's post list, empty lists included. Not checked: get_tag continuation pages (wiki text
      // only, no list) and wiki-only pages, whose own line says the forum lists no posts tagged with them.
      const showsTagList = c.tool === "list_posts" ? c.args.tag !== undefined : c.tool === "get_tag" && i === 0;
      if (showsTagList) {
        rule("C-TAGGED", label, async () => {
          const p = await page();
          if (p.isError || serverText(p.text).includes("Wiki-only page: the forum lists no posts")) return;
          expect(notesLine(p.text)).toContain(CAVEAT["C-TAGGED"]);
        });
      }
    });
  }
});

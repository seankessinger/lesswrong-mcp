// get_history `compare_to` (spec §8): each change as its own fenced hunk, its location in the fence label; paging over hunks.
import { describe, expect, it } from "vitest";
import { createHarness, expectClean } from "../support/harness";
import { printedCursor } from "../support/requests";
import { twoVersionPost, twoWordEdit } from "../support/tokenFixtures";

const FAMILIES = ["posts", "comments", "tags", "revisions", "users"] as const;
const POST = "tcEditedPost00001";
const DIFF = { post: POST, revision: "original", compare_to: "current" };

/** Each fenced block of a reply: its label and its text. */
function fences(text: string): { label: string; body: string }[] {
  const out: { label: string; body: string }[] = [];
  const re = /^--- begin text ([0-9a-f]{6}) \((.*); written by forum users\) ---\n([\s\S]*?)\n--- end text \1 ---$/gmu;
  for (const m of text.matchAll(re)) out.push({ label: m[2]!, body: m[3]! });
  return out;
}
const count = (s: string, mark: string): number => s.split(mark).length - 1;
const wordsIn = (s: string): number => s.split(/\s+/u).filter(Boolean).length;
const sentence = (i: number, w = "plain") => `Sentence ${i} reads as ${w} words do.`;

describe("get_history compare_to: hunks", () => {
  it("get_history two-word edit: one hunk of at most 60 words, the whole changed sentence and both marks", async () => {
    const before = Array.from({ length: 60 }, (_, i) => sentence(i)).join(" ");
    const after = Array.from({ length: 60 }, (_, i) => sentence(i, i === 31 ? "changed" : "plain")).join(" ");
    const h = createHarness({ families: FAMILIES, extra: twoVersionPost(`Opening line.\n\n${before}`, `Opening line.\n\n${after}`) });
    const out = (await h.call("get_history", DIFF)).text;
    expect(out).toContain("+1 / −1 words against v1.0.0, 1 paragraph changed (computed here; paragraph numbers are v1.1.0's)\n");
    expect(fences(out)).toEqual([{ label: "diff v1.0.0 → v1.1.0, paragraph 2", body: "Sentence 31 reads as [-plain-] {+changed+} words do." }]);
    expectClean(h);
  });

  it("a two-word edit inside a 400-word sentence: a window of at most 60 words, cut with … on both sides, marks balanced", async () => {
    const h = createHarness({ families: FAMILIES, extra: twoWordEdit() });
    const out = (await h.call("get_history", DIFF)).text;
    const [hunk, ...rest] = fences(out);
    expect(rest).toHaveLength(0);
    expect(hunk!.label).toBe("diff v1.0.0 → v1.1.0, paragraph 1");
    expect(hunk!.body).toMatch(/^… .* …$/u);
    expect(hunk!.body).toContain("[-river stone-] {+harbor ladder+}");
    expect(wordsIn(hunk!.body.slice(2, -2))).toBeLessThanOrEqual(60);
    expect(count(hunk!.body, "{+")).toBe(count(hunk!.body, "+}"));
    expect(count(hunk!.body, "[-")).toBe(count(hunk!.body, "-]"));
  });

  it("fence labels carry each hunk's location (section, paragraph, or after one); no location line appears inside a fence", async () => {
    const before = "Intro.\n\nFirst kept.\n\n# Part A\n\nOld words here.\n\n## Part B\n\nKept too.\n\nGone entirely.\n\nLast.";
    const after = "Intro.\n\nFirst kept.\n\n# Part A\n\nNew words here.\n\n## Part B\n\nKept too.\n\nLast.\n\nAdded at the end.";
    const h = createHarness({ families: FAMILIES, extra: twoVersionPost(before, after) });
    const out = (await h.call("get_history", DIFF)).text;
    expect(fences(out)).toEqual([
      { label: "diff v1.0.0 → v1.1.0, section 1 · paragraph 4", body: "[-Old-] {+New+} words here." },
      { label: "diff v1.0.0 → v1.1.0, section 2 · after paragraph 6", body: "[-Gone entirely.-]" },
      { label: "diff v1.0.0 → v1.1.0, section 2 · paragraph 8", body: "{+Added at the end.+}" },
    ]);
    for (const f of fences(out)) expect(f.body).not.toMatch(/(section \d+ · )?(after )?paragraph \d+/u);
    expect(out).toContain("+5 / −3 words against v1.0.0, 3 paragraphs changed (computed here; paragraph numbers are v1.1.0's)\n");
    // A match on the newer version finds the hunk's paragraph under the same number.
    const match = (await h.call("get_history", { post: POST, revision: "current", match: "New words" })).text;
    expect(match).toContain("section 1 · paragraph 4\n> New words here.");
    // Given the other way round (the newer version as revision), the base is still the older one and the numbers still the newer one's.
    const reversed = (await h.call("get_history", { post: POST, revision: "current", compare_to: "original" })).text;
    expect(reversed).toContain("+5 / −3 words against v1.0.0, 3 paragraphs changed (computed here; paragraph numbers are v1.1.0's)\n");
    expect(fences(reversed).map((f) => f.label)).toEqual(fences(out).map((f) => f.label));
    // The numbering is said once per reply, on the summary line, not per hunk.
    expect(count(out, "paragraph numbers are")).toBe(1);
  });

  it("a removed first paragraph is before paragraph 1", async () => {
    const h = createHarness({ families: FAMILIES, extra: twoVersionPost("Gone first.\n\nStays.", "Stays.") });
    expect(fences((await h.call("get_history", DIFF)).text)).toEqual([{ label: "diff v1.0.0 → v1.1.0, before paragraph 1", body: "[-Gone first.-]" }]);
  });

  it("paging: a continuation shows the same two versions and resumes after the last hunk shown (or inside a sliced one)", async () => {
    // 80 paragraphs, each with one changed sentence: 80 hunks, more than one small page holds.
    const para = (i: number, w: string) => `Paragraph ${i} opens here. ${sentence(i, w)} It closes ${"with filler words ".repeat(12)}too.`;
    const before = Array.from({ length: 80 }, (_, i) => para(i, "plain")).join("\n\n");
    const after = Array.from({ length: 80 }, (_, i) => para(i, `changed${i}`)).join("\n\n");
    const h = createHarness({ families: FAMILIES, extra: twoVersionPost(before, after) });
    const all = fences((await h.call("get_history", { ...DIFF, max_tokens: 40_000 })).text);
    expect(all).toHaveLength(80);
    expect(all.map((f) => f.label)).toEqual(Array.from({ length: 80 }, (_, i) => `diff v1.0.0 → v1.1.0, paragraph ${i + 1}`));

    const requests = h.forum.requests.length;
    const seen: { label: string; body: string }[] = [];
    let page = (await h.call("get_history", { ...DIFF, max_tokens: 2000 })).text;
    for (let n = 0; n < 40; n += 1) {
      // Every page shows the same two versions and the same summary.
      expect(page).toContain("• revision_id tcEditRev00000001 · v1.0.0");
      expect(page).toContain("• revision_id tcEditRev00000002 · v1.1.0");
      expect(page).toContain("+80 / −80 words against v1.0.0, 80 paragraphs changed (computed here; paragraph numbers are v1.1.0's)");
      for (const f of fences(page)) {
        // A sliced hunk's two parts share its label; they join into the hunk.
        const last = seen.at(-1);
        if (last !== undefined && last.label === f.label && !all.some((a) => a.body === last.body)) last.body += f.body;
        else seen.push({ ...f });
      }
      const cursor = printedCursor(page);
      if (cursor === undefined) break;
      page = (await h.call("get_history", { cursor })).text;
    }
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.map((f) => f.label)).toEqual(all.map((f) => f.label));
    expect(seen.map((f) => f.body.replace(/\s*\[… continues:.*$/su, ""))).toEqual(all.map((f) => f.body));
    // The texts were read once; continuations compute the diff again from the cached texts.
    expect(h.forum.requests.length).toBe(requests);
  });

  it("paging: a hunk longer than a page is sliced, and the continuation resumes inside it under the same fence label", async () => {
    // An added paragraph of 3,000 words is one change, shown whole; a small edit after it is the second hunk.
    const added = Array.from({ length: 3000 }, (_, i) => `n${i}`).join(" ") + ".";
    const h = createHarness({ families: FAMILIES, extra: twoVersionPost("Intro.\n\nMiddle.\n\nTail old.", `Intro.\n\n${added}\n\nMiddle.\n\nTail new.`) });
    const label = "diff v1.0.0 → v1.1.0, paragraph 2";
    const first = (await h.call("get_history", { ...DIFF, max_tokens: 2000 })).text;
    const [part1, ...more] = fences(first);
    expect(more).toHaveLength(0);
    expect(part1!.label).toBe(label);
    expect(part1!.body.startsWith("{+n0 n1 n2")).toBe(true);
    const parts = [part1!.body];
    let page = first;
    let last: { label: string; body: string }[] = [];
    for (let n = 0; n < 20; n += 1) {
      const cursor = printedCursor(page);
      if (cursor === undefined) break;
      page = (await h.call("get_history", { cursor })).text;
      expect(page).toContain("+3,001 / −1 words against v1.0.0, 2 paragraphs changed (computed here; paragraph numbers are v1.1.0's)");
      last = fences(page);
      if (last[0]!.label === label) parts.push(last[0]!.body);
    }
    expect(parts.length).toBeGreaterThan(1);
    // The slices join into the hunk: every word once, in order.
    expect(parts.join(" ").split(/\s+/u)).toEqual(`{+${added}+}`.split(/\s+/u));
    expect(last.at(-1)).toEqual({ label: "diff v1.0.0 → v1.1.0, paragraph 4", body: "Tail [-old.-] {+new.+}" });
  });
});

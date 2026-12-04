// test/tools/get_comments.outline_share.test.ts — the "Other threads" outline takes 0.15 of the page below max_tokens 10,000 and 0.25
// from there on (spec §9); the other uses of the outline share are untouched.
import { describe, expect, it } from "vitest";
import { CONFIG } from "../../src/config";
import { estimateTokens } from "../../src/render/budget";
import { GOLDEN } from "../support/goldenCases";
import { createHarness, expectClean } from "../support/harness";

const c = GOLDEN.find((g) => g.name === "get_comments many signals 5000")!;
/** Tokens of the outline block (its title and lines) on a page of `max` tokens, and the number of its lines. */
async function outlineCost(max: number): Promise<{ tokens: number; lines: number; rest: string }> {
  const h = createHarness({ families: c.families, extra: c.extra?.() });
  const page = (await h.call("get_comments", { ...c.args, max_tokens: max })).text;
  expectClean(h);
  const lines = page.split("\n");
  const at = lines.findIndex((l) => l.startsWith("Other threads ("));
  const block: string[] = [lines[at]!];
  for (const l of lines.slice(at + 1)) { if (!/^[TA]\d+ · /.test(l)) break; block.push(l); }
  return { tokens: estimateTokens(block.join("\n")), lines: block.length - 1, rest: lines.slice(at + 1 + block.length - 1).join("\n") };
}
const share = (max: number, s: number): number => Math.floor(s * Math.floor(CONFIG.render.fill * max));

describe("get_comments outline share on small pages (spec §9)", () => {
  it("the config names the small-page share and leaves the shared outline share at 0.25", () => {
    expect(CONFIG.render.getCommentsSmallPage).toEqual({ below: 10_000, outlineShare: 0.15 });
    expect(CONFIG.render.shares.outline).toBe(0.25);
    expect(CONFIG.render.shares.signals).toBe(0.15);
  });
  it("at 5,000 the outline costs at most floor(0.15 × 4,750) tokens, and the rest continues with `and N more`", async () => {
    const o = await outlineCost(5000);
    expect(o.tokens).toBeLessThanOrEqual(share(5000, 0.15));
    expect(o.tokens).toBeLessThanOrEqual(712);
    expect(o.rest).toMatch(/and \d+ more/);
  });
  it("at 9,999 the small share applies; at 10,000 and 15,000 it is 0.25 (more than 0.15 would allow)", async () => {
    expect((await outlineCost(9999)).tokens).toBeLessThanOrEqual(share(9999, 0.15));
    for (const max of [10_000, 15_000]) {
      const o = await outlineCost(max);
      expect(o.tokens).toBeLessThanOrEqual(share(max, 0.25));
    }
    const at10k = await outlineCost(10_000);
    expect(at10k.tokens, "the 0.25 share lets 10,000 hold more than 0.15 would").toBeGreaterThan(share(10_000, 0.15));
  });
});

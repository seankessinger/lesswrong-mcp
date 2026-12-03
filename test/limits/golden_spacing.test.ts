// Limits sweep (S8): every golden case (first page and its continuation) run with the real 3 s spacing.
// Right behaviour: each call sends at most its tool's cap of requests, consecutive request starts are at least 3,000 ms apart
// (also across the first call and its continuation), no reply is an internal error, and the replies are the same as with
// spacing 0 (the spacing alone never brings a call to its 40 s mark on these fixtures).
import { describe, expect, it } from "vitest";
import { CONFIG } from "../../src/config";
import { GOLDEN } from "../support/goldenCases";
import { createHarness } from "../support/harness";

async function run(c: (typeof GOLDEN)[number], spacingMs: number) {
  const h = createHarness({ families: c.families, extra: c.extra?.(), http: { spacingMs } });
  const counts: number[] = [];
  const texts: string[] = [];
  let before = h.forum.requests.length;
  const first = await h.call(c.tool, c.args);
  counts.push(h.forum.requests.length - before);
  texts.push(first.text);
  if (c.follow) {
    const m = /cursor "(c_[A-Za-z0-9_-]{22})"/.exec(first.text);
    if (m) {
      before = h.forum.requests.length;
      const next = await h.call(c.tool, c.followMax === undefined ? { cursor: m[1] } : { cursor: m[1], max_tokens: c.followMax });
      counts.push(h.forum.requests.length - before);
      texts.push(next.text);
    }
  }
  return { h, counts, texts };
}

describe("S8 golden cases under the real spacing", () => {
  for (const c of GOLDEN) {
    it(`${c.name}`, async () => {
      const real = await run(c, CONFIG.http.spacingMs);
      for (const n of real.counts) expect(n).toBeLessThanOrEqual(CONFIG.call.maxRequests[c.tool]);
      const at = real.h.forum.requests.map((r) => r.at);
      for (let i = 1; i < at.length; i++) expect(at[i]! - at[i - 1]!, `gap before request ${i}`).toBeGreaterThanOrEqual(3000);
      for (const t of real.texts) expect(t).not.toMatch(/^Error \(internal\)/);
      const zero = await run(c, 0);
      expect(real.texts).toEqual(zero.texts);
    });
  }
});

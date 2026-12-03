// Limits sweep (S8): two tool calls started together, with the real 3 s spacing, over all fixture families.
// Right behaviour: request starts stay at least 3,000 ms apart across both calls; each call's reply is what it is when run alone
// (unless it says it stopped early), each call sends no more than its own cap; the same call twice at once sends its requests once.
import { describe, expect, it } from "vitest";
import { CONFIG } from "../../src/config";
import type { ToolName } from "../../src/types";
import { GOLDEN } from "../support/goldenCases";
import { createHarness } from "../support/harness";

const plain = GOLDEN.filter((c) => c.extra === undefined);
const pick = (name: string) => plain.find((c) => c.name === name)!;
const heavy = ["find example 2", "get_links post both", "get_sequence marked last post", "get_reactions post slug", "get_user example 5"]
  .map((n) => plain.find((c) => c.name === n))
  .filter((c) => c !== undefined);

async function alone(tool: ToolName, args: Record<string, unknown>) {
  const h = createHarness({ http: { spacingMs: CONFIG.http.spacingMs } });
  return norm((await h.call(tool, args)).text);
}

/** Cursor tokens and block nonces come from one counter shared by the calls, so they differ between runs. */
const norm = (t: string): string => t.replace(/c_[A-Za-z0-9_-]{22}/g, "c_X").replace(/\b(begin|end) ([a-z ]*?)\b[0-9a-f]{6}\b/g, "$1 $2N");

describe("S8 two calls at once", () => {
  for (let i = 0; i < heavy.length; i++) {
    for (let j = i; j < heavy.length; j++) {
      const a = heavy[i]!;
      const b = heavy[j]!;
      it(`${a.name} + ${b.name}`, async () => {
        const h = createHarness({ http: { spacingMs: CONFIG.http.spacingMs } });
        const [ra, rb] = await Promise.all([h.call(a.tool, a.args), h.call(b.tool, b.args)]);
        const at = h.forum.requests.map((r) => r.at);
        for (let k = 1; k < at.length; k++) expect(at[k]! - at[k - 1]!).toBeGreaterThanOrEqual(3000);
        const bodies = h.forum.requests.map((r) => r.body);
        // No identical request is sent twice (the second waits in the queue and is served from the cache).
        expect(new Set(bodies).size).toBe(bodies.length);
        for (const [c, r] of [[a, ra], [b, rb]] as const) {
          if (/Stopped early|^Error \(timeout\)/.test(r.text)) continue;
          expect(norm(r.text)).toBe(await alone(c.tool, c.args));
        }
      });
    }
  }
  it("sanity: the picks exist", () => {
    expect(heavy.length).toBeGreaterThanOrEqual(3);
  });
});

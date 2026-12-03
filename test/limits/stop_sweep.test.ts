// Limits sweep (S8): every golden case (first page, and its continuation) stopped at each of its requests in turn, by a session window
// (politeness_cap) and by the 40 s mark (slow answers).
// Right behaviour: a call stopped before a request it would have sent never ends as if complete: the reply is the error
// (politeness_cap / timeout), or the page says it stopped (`Stopped early (time limit)` / `Partial: … (politeness_cap: …)`)
// and, where it lists results, gives a cursor or a way on. No request starts at or after the call's 40 s mark, no reply is an
// internal error, and a politeness_cap message names the window's true count.
import { describe, expect, it } from "vitest";
import type { HttpConfig } from "../../src/types";
import { GOLDEN } from "../support/goldenCases";
import { createHarness } from "../support/harness";

type Case = (typeof GOLDEN)[number];

const CURSOR = /cursor "(c_[A-Za-z0-9_-]{22})"/;

function harness(c: Case, http?: Partial<HttpConfig>) {
  return createHarness({ families: c.families, extra: c.extra?.(), http });
}

/** Requests of the first call, and of the follow call (when the case follows), with no limit in the way. */
async function baseline(c: Case): Promise<{ n1: number; n2?: number }> {
  const h = harness(c);
  const first = await h.call(c.tool, c.args);
  const n1 = h.forum.requests.length;
  if (!c.follow) return { n1 };
  const m = CURSOR.exec(first.text);
  if (!m) return { n1 };
  await h.call(c.tool, c.followMax === undefined ? { cursor: m[1] } : { cursor: m[1], max_tokens: c.followMax });
  return { n1, n2: h.forum.requests.length - n1 };
}

const SAYS_POLITENESS = /politeness_cap/;
const SAYS_TIME = /Stopped early \(time limit\)|^Error \(timeout\)|\(timeout: |time limit/;

describe("S8 stop sweep: session window", () => {
  for (const c of GOLDEN) {
    it(`${c.name}`, async () => {
      const { n1, n2 } = await baseline(c);
      const problems: string[] = [];
      for (let k = 1; k < n1; k++) {
        const h = harness(c, { sessionWindows: [{ ms: 600_000, requests: k, bytes: 1e12, label: "10 minutes" }] });
        const out = await h.call(c.tool, c.args);
        if (h.forum.requests.length > k) problems.push(`k=${k}: ${h.forum.requests.length} requests sent`);
        if (/^Error \(internal\)/.test(out.text)) problems.push(`k=${k}: internal: ${out.text}`);
        else if (!SAYS_POLITENESS.test(out.text)) problems.push(`k=${k}: no politeness_cap said:\n${out.text}`);
        const m = /This session has made ([\d,]+) forum requests/.exec(out.text);
        if (m && Number(m[1]!.replace(/,/g, "")) !== k) problems.push(`k=${k}: message count ${m[1]}`);
      }
      if (n2 !== undefined) {
        for (let k = 1; k < n2; k++) {
          const h = harness(c, { sessionWindows: [{ ms: 600_000, requests: n1 + k, bytes: 1e12, label: "10 minutes" }] });
          const first = await h.call(c.tool, c.args);
          const m = CURSOR.exec(first.text)!;
          const out = await h.call(c.tool, c.followMax === undefined ? { cursor: m[1] } : { cursor: m[1], max_tokens: c.followMax });
          if (/^Error \(internal\)/.test(out.text)) problems.push(`follow k=${k}: internal: ${out.text}`);
          else if (!SAYS_POLITENESS.test(out.text)) problems.push(`follow k=${k}: no politeness_cap said:\n${out.text}`);
        }
      }
      expect(problems).toEqual([]);
    });
  }
});

describe("S8 stop sweep: 40 s mark", () => {
  for (const c of GOLDEN) {
    it(`${c.name}`, async () => {
      const { n1 } = await baseline(c);
      const problems: string[] = [];
      for (let k = 1; k < n1; k++) {
        // Each answer takes d ms of fake time, so request k (0-based) would start at k × d ≥ 40 s.
        const d = Math.ceil(40_000 / k) + 1;
        const h = harness(c);
        h.forum.inject({ delayMs: d, times: 1000 });
        const start = h.clock.now();
        const out = await h.call(c.tool, c.args);
        for (const r of h.forum.requests) if (r.at - start >= 40_000) problems.push(`k=${k}: a request started at ${r.at - start} ms`);
        if (/^Error \(internal\)/.test(out.text)) problems.push(`k=${k}: internal: ${out.text}`);
        // list_tags' non-core lookups only improve a bad_input's wording and are skipped past the mark (list_tags.ts notCore).
        else if (h.forum.requests.length < n1 && !SAYS_TIME.test(out.text) && !/^Error \(bad_input\)/.test(out.text)) problems.push(`k=${k}: ${h.forum.requests.length}/${n1} requests, no stop said:\n${out.text}`);
      }
      expect(problems).toEqual([]);
    });
  }
});

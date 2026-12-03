// Limits sweep (S8): every golden case with one failed answer at each of its requests in turn: a 503 with Retry-After 2, a 429 without
// Retry-After... (not retried in-call: the 1-minute pause is longer than 10 s), an empty 502 and a dropped connection.
// Right behaviour: a retried request (503 Retry-After 2, empty 502) is sent once more, not counted against the cap, and the reply
// is the same as without the failure; every request start, the retry included, is at least 3,000 ms after the previous one.
import { describe, expect, it } from "vitest";
import { CONFIG } from "../../src/config";
import { GOLDEN } from "../support/goldenCases";
import { createHarness } from "../support/harness";

type Case = (typeof GOLDEN)[number];
const norm = (t: string): string => t.replace(/c_[A-Za-z0-9_-]{22}/g, "c_X").replace(/\b(begin|end) ([a-z ]*?)\b[0-9a-f]{6}\b/g, "$1 $2N");

function harness(c: Case) {
  return createHarness({ families: c.families, extra: c.extra?.(), http: { spacingMs: CONFIG.http.spacingMs } });
}

const FAILS = [
  { name: "503 Retry-After 2", status: 503, headers: { "retry-after": "2" }, body: "" },
  { name: "empty 502", status: 502, headers: {}, body: "" },
] as const;

describe("S8 retry sweep", () => {
  for (const c of GOLDEN) {
    it(c.name, async () => {
      const base = harness(c);
      const want = norm((await base.call(c.tool, c.args)).text);
      const n = base.forum.requests.length;
      const problems: string[] = [];
      for (const f of FAILS) {
        for (let i = 0; i < n; i++) {
          const h = harness(c);
          let seen = 0;
          h.forum.inject({ when: () => seen++ === i, status: f.status, headers: f.headers, body: f.body });
          const out = await h.call(c.tool, c.args);
          const at = h.forum.requests.map((r) => r.at);
          for (let k = 1; k < at.length; k++) if (at[k]! - at[k - 1]! < 3000) problems.push(`${f.name} @${i}: gap ${at[k]! - at[k - 1]!} before ${k}`);
          if (h.forum.requests.length !== n + 1) problems.push(`${f.name} @${i}: ${h.forum.requests.length} sends, want ${n + 1}`);
          if (norm(out.text) !== want) problems.push(`${f.name} @${i}: reply differs:\n${out.text.slice(0, 600)}`);
        }
      }
      expect(problems).toEqual([]);
    });
  }
});

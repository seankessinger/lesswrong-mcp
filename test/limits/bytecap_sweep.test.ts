// Limits sweep (S8): the 20 MB download cap per call. Every answer is padded with trailing whitespace to about 10.5 MB (under the 12 MB
// response cap), so a call's third request may no longer start.
// Right behaviour: no call sends a request once it has downloaded 20 MB; a call stopped by the cap says so (`Stopped early
// (request cap)` or an error), never ends as complete. (A stop before a mandatory request reading "internal … request cap
// reached in a mandatory request" is carried, not new.)
import { describe, expect, it } from "vitest";
import { callTool } from "../../src/server";
import { TOOLS } from "../../src/tools/registry";
import { createFakeForum } from "../fakeForum";
import { GOLDEN } from "../support/goldenCases";
import { createClock } from "../support/clock";
import { loadFamilies } from "../support/fixtures";
import { createHarness } from "../support/harness";
import { servicesFor } from "../support/services";

const PAD = " ".repeat(10.5 * 1024 * 1024);

describe("S8 byte cap sweep", () => {
  for (const c of GOLDEN) {
    it(c.name, async () => {
      const base = createHarness({ families: c.families, extra: c.extra?.() });
      await base.call(c.tool, c.args);
      const n = base.forum.requests.length;
      if (n < 3) return;
      const clock = createClock("2026-10-22T12:00:00.000Z");
      const forum = createFakeForum({ fixtures: [...(c.extra?.() ?? []), ...loadFamilies(...c.families)], sleep: clock.sleep, now: clock.now });
      const fetchImpl = async (url: string, init: RequestInit): Promise<Response> => {
        const res = await forum.fetchImpl(url, init);
        const text = await res.text();
        return new Response(text + PAD, { status: res.status, headers: res.headers });
      };
      const services = servicesFor({ ...forum, fetchImpl }, { clock });
      const out = await callTool({ tools: TOOLS, services, now: clock.now }, c.tool, c.args);
      expect(forum.requests.length).toBeLessThanOrEqual(2);
      if (/^Error \(internal\): .*request cap reached in a mandatory request/.test(out.text)) return; // carried
      expect(out.text).toMatch(/request cap|^Error \(|Partial: /);
    });
  }
});

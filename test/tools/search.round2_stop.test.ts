// search: the second-round hydrate refused at the 40 s mark (the second search POST answered after it).
// Right behaviour: the page keeps round 1's hit, ends "Stopped early (time limit)" with a cursor, and the cursor shows the
// round-2 hit next.
import { it, expect } from "vitest";
import { createHarness } from "../support/harness";
import { printedCursor } from "../support/requests";

const FAMS = ["posts", "comments", "joins", "users", "tags", "sequences", "search"] as const;

it("search: a round-2 hydrate refused at the 40 s mark stops the page with round 1's hits and a cursor that reads round 2", async () => {
  const h = createHarness({ families: FAMS });
  h.forum.inject({ endpoint: "search", when: (b) => b.includes('"page":1'), delayMs: 41_000 });
  const out = await h.call("search", { phrases: ["inner alignment"], limit: 3 });
  expect(out.isError).toBe(false);
  expect(out.text).toContain("post_id uMQ3cqWDPHhjtiesc");
  expect(out.text).not.toContain("innerAlignPost001");
  expect(out.text.split("\n").at(-1)).toMatch(/^Stopped early \(time limit\); call search with cursor "c_[A-Za-z0-9_-]{22}" to continue\.$/);
  expect(out.text).not.toContain("fewer than limit");
  h.clock.advance?.(60_000);
  const next = await h.call("search", { cursor: printedCursor(out.text) });
  expect(next.text).toContain("innerAlignPost001");
  expect(next.text).not.toContain("post_id uMQ3cqWDPHhjtiesc");
});

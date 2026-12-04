// list_posts, the streamed sorts: a refill raw page the forum fails keeps the posts already read, as list_comments and get_feed
// do: a Partial line, no short-page note, and a cursor that reads the failed page again. The line is printed only when the page
// shows every post of the list it read.
import { describe, expect, it } from "vitest";
import { SHORT_PAGE_NOTE } from "../../src/render/messages";
import { createHarness } from "../support/harness";
import { gqlTexts, printedCursor } from "../support/requests";
import { gqlEntry, rawPostCard } from "../support/builders";

const FAMS = ["posts", "lists", "users", "tags"] as const;
const EY = "nmk3nLpQE89dMRzzN";
const TERMS = { userId: EY, af: true };
const id = (i: number): string => `pgRow${String(i).padStart(12, "0")}`;

/** A person's first raw page of `size` posts, the first `af` of them on AF (af_only keeps those), then the next raw page failing. */
function harness(size: number, af: number) {
  const rows = Array.from({ length: size }, (_, i) => rawPostCard({ _id: id(i), title: `T ${i}`, slug: `t-${i}`, af: i < af, userId: EY, postedAt: "2024-05-01T00:00:00.000Z" }));
  const h = createHarness({ families: FAMS, extra: [gqlEntry({ root: "posts", view: "userPosts", terms: TERMS, offset: 0 }, { results: rows, totalCount: 1000 }, "test")] });
  h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("userPosts") && b.includes(`offset: ${size}`), status: 500, times: 2 });
  return h;
}

describe("list_posts: a streamed list's refill failing", () => {
  it("keeps the posts read, says the rest is unavailable, and the cursor reads the failed page again", async () => {
    const h = harness(20, 3);
    const out = await h.call("list_posts", { user: "eliezer_yudkowsky", af_only: true });
    expect(out.isError).toBe(false);
    expect([...out.text.matchAll(/post_id (pgRow\d+)/g)].map((m) => m[1])).toEqual([id(0), id(1), id(2)]);
    expect(out.text).toMatch(/^Partial: posts after 3 unavailable \(forum_error: /m);
    expect(out.text).not.toContain(SHORT_PAGE_NOTE);
    expect(out.text.split("\n").at(-1)).toMatch(/^More available: call list_posts with cursor "c_[A-Za-z0-9_-]{22}" \(next: posts 4–13\)\.$/);
    const sent = gqlTexts(h.forum).length;
    await h.call("list_posts", { cursor: printedCursor(out.text) });
    expect(gqlTexts(h.forum)[sent]).toContain("offset: 20");
  });

  it("the Partial line is printed exactly when the page shows every post it read, whatever max_tokens cuts", async () => {
    const seen = { with: 0, without: 0 };
    for (let mt = 2000; mt <= 7000; mt += 100) {
      const out = (await harness(100, 45).call("list_posts", { user: "eliezer_yudkowsky", af_only: true, limit: 50, max_tokens: mt })).text;
      const all = out.includes("Position: posts 1–45");
      expect(out.includes("Partial: posts after 45 unavailable"), `max_tokens ${mt}`).toBe(all);
      expect(out).not.toContain(SHORT_PAGE_NOTE);
      expect(out.split("\n").at(-1)).toMatch(/^More available: call list_posts with cursor /);
      if (all) seen.with += 1;
      else seen.without += 1;
    }
    expect(seen.with).toBeGreaterThan(0);
    expect(seen.without).toBeGreaterThan(0);
  });
});

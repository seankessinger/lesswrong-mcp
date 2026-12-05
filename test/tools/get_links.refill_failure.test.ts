// get_links, incoming posts by `top`: a refill raw page the forum fails keeps the posts already read, as list_comments and
// get_feed do: a Partial line, no short-page note, and a cursor that reads the failed page again. The line is printed only when
// the page shows every incoming post it read.
import { describe, expect, it } from "vitest";
import { SHORT_PAGE_NOTE } from "../../src/render/messages";
import { createHarness } from "../support/harness";
import { gqlTexts, printedCursor } from "../support/requests";
import { gqlEntry, rawPostCard } from "../support/builders";

const HUB = "LinkHubPost000001";
const FAMILIES = ["posts", "lists", "tags", "sequences", "comments", "users", "revisions"] as const;
const id = (i: number): string => `InLink${String(i).padStart(11, "0")}`;

/** The first raw page of `size` linking posts, the first `listed` of them listable; the forum counts 300. */
function harness(size: number, listed: number) {
  const rows = Array.from({ length: size }, (_, i) => rawPostCard({ _id: id(i), title: `Linking ${i}`, slug: `linking-${i}`, af: false, rejected: i >= listed }));
  const h = createHarness({ families: FAMILIES, extra: [
    gqlEntry({ root: "posts", view: "pingbackPosts", terms: { postId: HUB }, limit: size, offset: 0 }, { results: rows, totalCount: 300 }, "test"),
  ] });
  h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("pingbackPosts") && b.includes(`offset: ${size}`), status: 500, times: 2 });
  return h;
}

describe("get_links: an incoming top list's refill failing", () => {
  it("keeps the posts read, says the rest is unavailable, and the cursor reads the failed page again", async () => {
    const h = harness(20, 3);
    const out = await h.call("get_links", { post: HUB, direction: "incoming" });
    expect(out.isError).toBe(false);
    expect([...out.text.matchAll(/post_id (InLink\d+)/g)].map((m) => m[1])).toEqual([id(0), id(1), id(2)]);
    expect(out.text).toMatch(/^Partial: incoming posts after 3 unavailable \(forum_error: /m);
    expect(out.text).toContain("Incoming (3 shown;");
    expect(out.text).not.toContain(SHORT_PAGE_NOTE);
    expect(out.text.split("\n").at(-1)).toMatch(/^More available: call get_links with cursor "c_[A-Za-z0-9_-]{22}" \(next: incoming 4–13\)\./);
    const sent = gqlTexts(h.forum).length;
    await h.call("get_links", { cursor: printedCursor(out.text) });
    expect(gqlTexts(h.forum)[sent]).toContain("offset: 20");
  });

  it("the Partial line is printed exactly when the page shows every incoming post it read, whatever max_tokens cuts", async () => {
    const seen = { with: 0, without: 0 };
    for (let mt = 2000; mt <= 6000; mt += 100) {
      const out = (await harness(100, 45).call("get_links", { post: HUB, direction: "incoming", limit: 50, max_tokens: mt })).text;
      const all = out.includes("Incoming (45 shown;");
      expect(out.includes("Partial: incoming posts after 45 unavailable"), `max_tokens ${mt}`).toBe(all);
      expect(out.split("\n").at(-1)).toMatch(/^More available: call get_links with cursor /);
      if (all) seen.with += 1;
      else seen.without += 1;
    }
    expect(seen.with).toBeGreaterThan(0);
    expect(seen.without).toBeGreaterThan(0);
  });

  it("with no post read, the page says how many it checked, never that nothing links here", async () => {
    const out = (await harness(20, 0).call("get_links", { post: HUB, direction: "incoming" })).text;
    expect(out).toMatch(/^Partial: incoming posts after 0 unavailable \(forum_error: /m);
    expect(out).toContain("None found among the 20 checked on this page; continue with the cursor.");
    expect(out).not.toMatch(/^No posts match/m);
  });
});

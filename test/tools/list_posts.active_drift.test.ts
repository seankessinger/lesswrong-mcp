import { describe, it, expect } from "vitest";
import { createHarness } from "../support/harness";
import { gqlEntry, rawPostCard } from "../support/builders";
import type { FixtureEntry } from "../support/fixtures";
import type { RawPostCard } from "../../src/types";

// sort active orders by the latest comment, so its pages shift as comments arrive, not as votes do.
const FAMS = ["posts", "lists", "users", "tags"] as const;
const card = (id: string, o: Partial<RawPostCard> = {}) => rawPostCard({ _id: id, title: `Title ${id}`, slug: id.toLowerCase(), postedAt: "2024-05-01T00:00:00.000Z",
  baseScore: 50, af: false, frontpageDate: "2024-05-02T00:00:00.000Z", contents: { plaintextDescription: "An excerpt." }, ...o });
const Y24 = { after: "2024-01-01T00:00:00.000Z", before: "2025-01-01T00:00:00.000Z" };
const view = (results: RawPostCard[]): FixtureEntry[] => [
  gqlEntry({ root: "posts", view: "recentComments", terms: { sortedBy: "recentComments", ...Y24 }, offset: 0 }, { results, totalCount: null }, "active"),
  gqlEntry({ root: "posts", view: "recentComments", terms: { sortedBy: "recentComments", ...Y24 } }, { results: [], totalCount: 0 }, "active")];

describe("list_posts sort active: the drift sentence", () => {
  it("says the order shifts as comments arrive, not that rankings shift as votes arrive", async () => {
    const h = createHarness({ families: FAMS, extra: view([card("activeA0000000001", { commentCount: 3 }), card("activeB0000000001", { commentCount: 2 })]) });
    const out = (await h.call("list_posts", { sort: "active", date_from: "2024", date_to: "2024", limit: 1 })).text;
    expect(out.split("\n").at(-1)).toMatch(/^More available: call list_posts with cursor "c_[A-Za-z0-9_-]{22}" \(next: posts 2–2\)\. The order can shift between pages as comments arrive\.$/);
    expect(out).not.toContain("Rankings can shift between pages as votes arrive.");
  });
});

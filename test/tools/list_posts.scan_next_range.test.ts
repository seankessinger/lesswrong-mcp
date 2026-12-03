import { describe, it, expect } from "vitest";
import { createHarness } from "../support/harness";
import { gqlEntry, rawPostLight, rawPostCard } from "../support/builders";
import type { FixtureEntry } from "../support/fixtures";
import type { RawPostCard, RawPostLight } from "../../src/types";

const FAMS = ["posts", "lists", "users", "tags"] as const;
const H = (extra: FixtureEntry[]) => createHarness({ families: FAMS, extra });
const EY = "nmk3nLpQE89dMRzzN";
const light = (id: string, o: Partial<RawPostLight> = {}) => rawPostLight({ _id: id, userId: EY, postedAt: "2024-05-01T00:00:00.000Z", ...o });
const card = (id: string, o: Partial<RawPostCard> = {}) => rawPostCard({ _id: id, title: `Title ${id}`, slug: id.toLowerCase(), userId: EY,
  user: { _id: EY, slug: "eliezer_yudkowsky", displayName: "Eliezer Yudkowsky", deleted: false, deleteContent: false }, postedAt: "2024-05-01T00:00:00.000Z", contents: { plaintextDescription: "x" }, ...o });
const scan = (view: string, terms: Record<string, unknown>, rows: RawPostLight[]) =>
  gqlEntry({ root: "posts", view, terms, limit: 2000, enableTotal: true }, { results: rows, totalCount: rows.length }, "");
const hydrate = (docs: RawPostCard[]) => gqlEntry({ root: "posts", view: "default", terms: { exactPostIds: docs.map((d) => d._id) }, limit: docs.length }, { results: [...docs].reverse() }, "");

describe("list_posts light-scan next range", () => {
  it("af_top over 12 posts, limit 10: page 1's footer says next posts 11-12 (the set's length is known), as get_feed/get_links/get_history clamp", async () => {
    const rows = Array.from({ length: 12 }, (_, i) => light(`scanRow${String(i).padStart(10, "0")}`, { af: true, afBaseScore: 100 - i }));
    const docs = rows.map((r) => card(r._id, { af: true }));
    const h = H([scan("userPosts", { userId: EY, sortedBy: "top" }, rows), hydrate(docs.slice(0, 10)), hydrate(docs.slice(10))]);
    const p1 = (await h.call("list_posts", { user: "eliezer_yudkowsky", sort: "af_top" })).text;
    const footer = p1.split("\n").at(-1)!;
    console.log(footer);
    const c = /cursor "(c_[A-Za-z0-9_-]{22})"/.exec(p1)![1];
    const p2 = (await h.call("list_posts", { cursor: c })).text;
    console.log(p2.split("\n").filter((l) => l.startsWith("Position") || l.startsWith("End")).join("\n"));
    expect(footer).toContain("next: posts 11–12");
  });
});

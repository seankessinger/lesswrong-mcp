import { describe, it, expect } from "vitest";
import { createHarness } from "../support/harness";
import { gqlEntry, searchEntry, rawPostCard } from "../support/builders";
import type { RawPostCard } from "../../src/types";

// Under `user`, list_posts' empty-page scan line counts the person's anonymous posts that the anonymity rule dropped
// ("None found among the N checked"). Like search, it gives no counts under `user`.
const FAMS = ["posts", "lists", "users", "tags"] as const;
const EY = "nmk3nLpQE89dMRzzN", INTERP = "56yXXrcxRjrQs6z9R";
const EYU = { _id: EY, slug: "eliezer_yudkowsky", displayName: "Eliezer Yudkowsky", deleted: false, deleteContent: false };
const card = (id: string, o: Partial<RawPostCard> = {}) => rawPostCard({ _id: id, title: `Interpretability note ${id}`, slug: id.toLowerCase(), userId: EY, user: EYU,
  postedAt: "2024-05-01T00:00:00.000Z", contents: { plaintextDescription: "x" }, tagRelevance: {}, ...o } as Partial<RawPostCard>);
const ids = (from: number, n: number) => Array.from({ length: n }, (_, i) => `anonInterp${String(from + i).padStart(7, "0")}`);
const section = (page: number, list: string[]) => searchEntry({ index: "posts_karma", query: "interpretability", page, hitsPerPage: 10,
  facetFilters: [[`tags._id:-${INTERP}`], [`userId:${EY}`]], numericFilters: ["publicDateMs>=1704067200000", "postedAt<1735689600000"] },
  { hits: list.map((id) => ({ objectID: id, _id: id, title: `Interpretability note ${id}`, body: "interpretability" })), nbHits: 40, nbPages: 4 }, "user scan");
const hydrate = (docs: RawPostCard[]) => gqlEntry({ root: "posts", view: "default", terms: { exactPostIds: docs.map((d) => d._id) }, limit: docs.length }, { results: docs }, "user scan");
const mainList = gqlEntry({ root: "posts", view: "userPosts", terms: { userId: EY, sortedBy: "top", after: "2024-01-01T00:00:00.000Z", before: "2025-01-01T00:00:00.000Z" }, limit: 40, offset: 0, enableTotal: true },
  { results: [], totalCount: 0 }, "user scan");

describe("list_posts under user: an empty page's scan line", () => {
  it("does not count the person's anonymous posts (no count under user, as in search)", async () => {
    const pages = [0, 1, 2, 3].map((p) => ids(p * 10, 10));
    const extra = [mainList, ...pages.flatMap((list, p) => [section(p, list), hydrate(list.map((id) => card(id, { hideAuthor: true })))])];
    const h = createHarness({ families: FAMS, extra });
    const out = (await h.call("list_posts", { user: "eliezer_yudkowsky", tag: "interpretability-ml-and-ai", date_from: "2024", date_to: "2024", sort: "top", limit: 20, query: "interpretability" })).text;

    expect(out).not.toContain("anonInterp");
    expect(out).not.toMatch(/None found among the \d+ checked/);
  });
});

describe("list_posts under user: the main list's empty page", () => {
  it("does not count rows the anonymity rule dropped (premise: the userPosts view returns a person's anonymous posts)", async () => {
    const rows = Array.from({ length: 20 }, (_, i) => card(`anonMain${String(i).padStart(9, "0")}`, { hideAuthor: true, tagRelevance: null }));
    const h = createHarness({ families: FAMS, extra: [gqlEntry({ root: "posts", view: "userPosts", terms: { userId: EY, sortedBy: "top" } }, { results: rows, totalCount: 1000 }, "user scan")] });
    const res = (await h.call("list_posts", { user: "eliezer_yudkowsky", sort: "top" }));
    expect(res.isError).toBe(false);
    const out = res.text;

    expect(out).not.toContain("anonMain");
    expect(out).not.toMatch(/None found among the \d+ checked/);
  });
});

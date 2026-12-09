import { describe, it, expect, vi } from "vitest";
import { createHarness } from "../support/harness";
import { renderFullRecords } from "../support/renderFullRecords";
import { ANON_AUTHOR, gqlEntry, rawPostCard, rawUserCard, rawUserRef, searchEntry } from "../support/builders";
import type { FixtureEntry } from "../support/fixtures";

// A compact post record never outgrows a page, so the test of a hit cut across pages renders its records in full form.
vi.mock("../../src/render/records", async (orig) => (await import("../support/renderFullRecords")).recordsWithSwitch(orig));

const FAMS = ["posts", "comments", "joins", "users", "tags", "sequences", "search"] as const;
const H = (extra: FixtureEntry[] = []) => createHarness({ families: FAMS, extra });

// Under `user`, the forum's match count is left out because it would count the person's anonymous items.
// The server's own "k of the first m hits" counts them just the same.
describe("search under user: no own count tells of the person's anonymous hits", () => {
  const owner = gqlEntry({ root: "GetUserBySlug", args: { slug: ANON_AUTHOR.slug } }, rawUserCard({ ...ANON_AUTHOR, groups: [] }), "search.user_counts");
  const hit = (id: string, title: string) => ({ objectID: id, _id: id, title, userId: ANON_AUTHOR._id, postedAt: "2025-03-01T00:00:00.000Z", body: "On Node.js here." });
  const run = (anonymous: boolean) => H([
    owner,
    searchEntry({ index: "posts", query: "Node.js", facetFilters: [["userId:anonAuthorUser001"]] },
      { hits: [hit("ownPublic00000001", "Public One"), hit("ownAnonymous00001", "Anonymous One")], nbHits: 2 }, "search.user_counts"),
    gqlEntry({ root: "posts", view: "default", terms: { exactPostIds: ["ownPublic00000001", "ownAnonymous00001"] } },
      { results: [
        rawPostCard({ _id: "ownPublic00000001", title: "Public One", userId: ANON_AUTHOR._id, user: ANON_AUTHOR }),
        rawPostCard({ _id: "ownAnonymous00001", title: "Anonymous One", hideAuthor: anonymous, userId: ANON_AUTHOR._id, user: ANON_AUTHOR }),
      ] }, "search.user_counts"),
  ]).call("search", { phrases: ["Node.js"], user: ANON_AUTHOR.slug });
  it("the reply with one anonymous hit reads differently from one without it only in what is shown, not in a count", async () => {
    const withAnon = await run(true);
    const plain = await run(false);
    expect(withAnon.text).not.toContain("ownAnonymous00001");
    expect(plain.text).toContain("ownAnonymous00001");
    // Right behaviour: no own count that includes the hidden (anonymous) hit under an author filter.
    expect(withAnon.text).not.toMatch(/of the first 2 hits contain the exact phrase/);
  });
  it("counts only what the page shows: the hits shown that hold the phrase, and on the last page the hits listed in all", async () => {
    const withAnon = (await run(true)).text;
    expect(withAnon).toContain("\n1 of the 1 hit shown here contains the exact phrase\n");
    expect(withAnon).toContain("\n1 post hit listed in all\n");
    expect(withAnon).not.toContain("2 post hits");
    const plain = (await run(false)).text;
    expect(plain).toContain("\n2 of the 2 hits shown here contain the exact phrase\n");
    expect(plain).toContain("\n2 post hits listed in all\n");
  });
  it("a page with more to come prints no total; the last page prints the hits listed over every page", async () => {
    const ids = ["ownPublic00000001", "ownPublic00000002", "ownPublic00000003"];
    const h = H([
      owner,
      searchEntry({ index: "posts", query: "Node.js", facetFilters: [["userId:anonAuthorUser001"]] },
        { hits: ids.map((id, i) => hit(id, `Public ${i}`)), nbHits: 3 }, "search.user_counts"),
      gqlEntry({ root: "posts", view: "default", terms: { exactPostIds: ids } },
        { results: ids.map((id, i) => rawPostCard({ _id: id, title: `Public ${i}`, userId: ANON_AUTHOR._id, user: ANON_AUTHOR })) }, "search.user_counts"),
      gqlEntry({ root: "posts", view: "default", terms: { exactPostIds: [ids[2]!] }, limit: 1 },
        { results: [rawPostCard({ _id: ids[2]!, title: "Public 2", userId: ANON_AUTHOR._id, user: ANON_AUTHOR })] }, "search.user_counts"),
    ]);
    const p1 = (await h.call("search", { phrases: ["Node.js"], user: ANON_AUTHOR.slug, limit: 2 })).text;
    expect(p1).toContain("\n2 of the 2 hits shown here contain the exact phrase\n");
    expect(p1).not.toContain("listed in all");
    const cursor = /cursor "(c_[A-Za-z0-9_-]+)"/.exec(p1)![1];
    const p2 = (await h.call("search", { cursor })).text;
    expect(p2).toContain("\n1 of the 1 hit shown here contains the exact phrase\n");
    expect(p2).toContain("\n3 post hits listed in all\n");
  });
  it("no total where the forum's search depth ends the result", async () => {
    const h = H([
      owner,
      searchEntry({ index: "posts", query: "Node.js", facetFilters: [["userId:anonAuthorUser001"]] },
        { hits: [hit("ownPublic00000001", "Public One"), hit("ownPublic00000002", "Public Two")], nbHits: 50 }, "search.user_counts"),
      gqlEntry({ root: "posts", view: "default", terms: { exactPostIds: ["ownPublic00000001", "ownPublic00000002"] } },
        { results: [1, 2].map((i) => rawPostCard({ _id: `ownPublic0000000${i}`, title: `Public ${i}`, userId: ANON_AUTHOR._id, user: ANON_AUTHOR })) }, "search.user_counts"),
    ]);
    h.forum.inject({ endpoint: "search", when: (b) => b.includes('"page":1'), status: 400,
      body: "search_phase_execution_exception: Result window is too large, from + size must be less than or equal to: [10000]" });
    const out = (await h.call("search", { phrases: ["Node.js"], user: ANON_AUTHOR.slug, limit: 5 })).text;
    expect(out).toMatch(/End of reachable results: the forum's search stops at 10,000 results/);
    expect(out).not.toContain("listed in all");
  });
  it("no total on a page whose last hit goes on to the next page", async () => {
    const many = Array.from({ length: 400 }, (_, i) => rawUserRef({ _id: `coauthor${String(i).padStart(9, "0")}`, slug: `coauthor-${i}`, displayName: `Coauthor Number ${i}` }));
    const h = H([
      owner,
      searchEntry({ index: "posts", query: "Node.js", facetFilters: [["userId:anonAuthorUser001"]] }, { hits: [hit("ownPublic00000001", "Public One")], nbHits: 1 }, "search.user_counts"),
      gqlEntry({ root: "posts", view: "default", terms: { exactPostIds: ["ownPublic00000001"] } },
        { results: [rawPostCard({ _id: "ownPublic00000001", title: "Public One", userId: ANON_AUTHOR._id, user: ANON_AUTHOR, coauthors: many })] }, "search.user_counts"),
    ]);
    const out = (await renderFullRecords(() => h.call("search", { phrases: ["Node.js"], user: ANON_AUTHOR.slug, max_tokens: 2000 }))).text;
    expect(out).toMatch(/^More available: /m);
    expect(out).not.toContain("listed in all");
  });
});

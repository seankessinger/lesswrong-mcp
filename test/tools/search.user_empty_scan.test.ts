import { describe, it, expect } from "vitest";
import { createHarness } from "../support/harness";
import { ANON_AUTHOR, gqlEntry, rawUserCard, searchEntry } from "../support/builders";
import type { FixtureEntry } from "../support/fixtures";

const FAMS = ["posts", "comments", "joins", "users", "tags", "sequences", "search"] as const;
const H = (extra: FixtureEntry[] = []) => createHarness({ families: FAMS, extra });

// Under `user`, a page whose walked hits all failed the phrase check has no head line at all.
describe("search under user, a page with no hits shown but a cursor", () => {
  const owner = gqlEntry({ root: "GetUserBySlug", args: { slug: ANON_AUTHOR.slug } }, rawUserCard({ ...ANON_AUTHOR, groups: [] }), "search.user_empty_scan");
  const hit = (n: number) => {
    const id = `ownNoPhrase${String(n).padStart(6, "0")}`;
    return { objectID: id, _id: id, title: `Post ${n}`, userId: ANON_AUTHOR._id, postedAt: "2025-03-01T00:00:00.000Z", body: "About Node and js, separately." };
  };
  const hits = Array.from({ length: 200 }, (_, i) => hit(i));
  const run = (args: Record<string, unknown>) => H([
    owner,
    searchEntry({ index: "posts", query: "Node.js", facetFilters: [["userId:anonAuthorUser001"]] }, { hits, nbHits: 2000 }, "search.user_empty_scan"),
  ]).call("search", args);
  it("says that nothing was found on this page", async () => {
    const r = await run({ phrases: ["Node.js"], user: ANON_AUTHOR.slug });
    console.log(r.text);
    const r2 = await run({ phrases: ["Node.js"] });
    console.log("---- without user ----\n" + r2.text);
    expect(r.text).toMatch(/More available/);
    expect(r.text).toMatch(/None found|no .*hits/i);
  });
});

import { describe, it, expect } from "vitest";
import { createHarness } from "../support/harness";
import { gqlEntry, searchEntry, rawPostCard } from "../support/builders";
import type { RawPostCard } from "../../src/types";

const INTERP = "56yXXrcxRjrQs6z9R";
const EY = "nmk3nLpQE89dMRzzN";
const card = (id: string, o: Partial<RawPostCard> = {}) => rawPostCard({ _id: id, title: `Title ${id}`, slug: id.toLowerCase(), userId: EY,
  user: { _id: EY, slug: "eliezer_yudkowsky", displayName: "Eliezer Yudkowsky", deleted: false, deleteContent: false }, postedAt: "2024-05-01T00:00:00.000Z", contents: { plaintextDescription: "x" }, ...o });

describe("list_posts tag+query, the untagged section could not start on page 1", () => {
  it("a full tagged page past the 40 s mark: page 1 must say the untagged section was not read (not omit it silently)", async () => {
    const tagged = Array.from({ length: 20 }, (_, i) => card(`taggedPost${String(i).padStart(7, "0")}`, { tagRelevance: { [INTERP]: 3 }, baseScore: 200 - i }));
    const ids = ["moreUntagged00000", "moreUntagged00001"];
    const h = createHarness({ families: ["posts", "lists", "users", "tags"], extra: [
      gqlEntry({ root: "posts", view: "tagRelevance", terms: { tagId: INTERP, sortedBy: "top" }, limit: 20, offset: 0, enableTotal: true }, { results: tagged, totalCount: 50 }, "probe"),
      searchEntry({ index: "posts_karma", query: "interpretability", page: 0, hitsPerPage: 10, facetFilters: [[`tags._id:-${INTERP}`]] },
        { hits: ids.map((id) => ({ objectID: id, _id: id })), nbHits: 2, nbPages: 1 }, "probe"),
    ] });
    h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("tagRelevance"), delayMs: 41_000, times: 1 });
    const out = (await h.call("list_posts", { tag: "interpretability-ml-and-ai", query: "interpretability", limit: 2 })).text;
    expect(h.forum.requests.some((r) => r.endpoint === "search")).toBe(false);
    // Right behaviour: the page says the section was not read (a Stopped early footer, or a line naming it).
    expect(out).toMatch(/Stopped early \(time limit\); call list_posts with cursor "c_/);
  });
});

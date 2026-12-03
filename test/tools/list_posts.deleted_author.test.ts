import { describe, it, expect } from "vitest";
import { createHarness } from "../support/harness";
import { gqlEntry, searchEntry, rawPostCard } from "../support/builders";
import type { RawPostCard } from "../../src/types";

// README (Privacy): "An item by a deleted or purged account is treated the same way there" — "there" names list_posts'
// untagged query section among search/find. list_posts keeps such a post when only its author name matched.
const FAMS = ["posts", "lists", "users", "tags"] as const;
const INTERP = "56yXXrcxRjrQs6z9R";
const GONE = { _id: "goneAuthorUser001", slug: "zebulon-quartermain", displayName: "Zebulon Quartermain", deleted: true, deleteContent: false };
const hydrate = (docs: RawPostCard[]) => gqlEntry({ root: "posts", view: "default", terms: { exactPostIds: docs.map((d) => d._id) }, limit: docs.length }, { results: docs }, "deleted author");

describe("list_posts untagged section, post by a deleted account matched on its name only", () => {
  it("is left out, as the README says (like an anonymous one)", async () => {
    const tagList = gqlEntry({ root: "posts", view: "tagRelevance", terms: { tagId: INTERP, sortedBy: "top" }, limit: 20, offset: 0, enableTotal: true }, { results: [], totalCount: 0 }, "deleted author");
    const h = createHarness({ families: FAMS, extra: [tagList,
      searchEntry({ index: "posts_karma", query: "Zebulon Quartermain", page: 0, hitsPerPage: 10, facetFilters: [[`tags._id:-${INTERP}`]] },
        { hits: [{ objectID: "goneByNameOnly001", _id: "goneByNameOnly001", title: "Some thoughts on gradients", body: "Gradients and loss curves." }], nbHits: 1, nbPages: 1 }, "deleted author"),
      hydrate([rawPostCard({ _id: "goneByNameOnly001", title: "Some thoughts on gradients", slug: "some-thoughts", userId: GONE._id, user: GONE, tagRelevance: {}, postedAt: "2024-05-01T00:00:00.000Z", contents: { plaintextDescription: "x" } } as Partial<RawPostCard>)])] });
    const out = (await h.call("list_posts", { tag: "interpretability-ml-and-ai", query: "Zebulon Quartermain" })).text;
    expect(out).not.toContain("goneByNameOnly001");
  });
});

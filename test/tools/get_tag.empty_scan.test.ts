import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";
import { gqlEntry, rawPostCard } from "../support/builders";

const FAMILIES = ["tags", "lists", "joins", "posts", "users"] as const;
const TAG = "56yXXrcxRjrQs6z9R";

describe("get_tag: page 1 posts all dropped by the re-check", () => {
  it("prints what it checked and how to continue", async () => {
    const rows = Array.from({ length: 15 }, (_, i) => rawPostCard({ _id: `ZeroRelPost${String(i).padStart(7, "0")}`, af: true, tagRelevance: { [TAG]: 0 } }));
    const h = createHarness({ families: FAMILIES, extra: [gqlEntry({ root: "posts", view: "tagRelevance", terms: { tagId: TAG, sortedBy: "top", af: true }, limit: 15 }, { results: rows, totalCount: 40 }, "get_tag.empty_scan")] });
    const out = await h.call("get_tag", { tag: "interpretability-ml-and-ai", af_only: true, max_tokens: 2000 });
    expect(out.isError).toBe(false);
    // The forum's count is labelled as the forum's; the page's own count is of the rows it checked, and the hand-off follows at once.
    expect(out.text).toContain("about 40 AF posts (the forum's count)");
    expect(out.text).toMatch(/None found among the 15 checked on this page; continue with the cursor\.\nMore posts: list_posts \{tag: "interpretability-ml-and-ai", sort: "top", af_only: true, cursor: "c_[A-Za-z0-9_-]{22}"\}/);
  });
});

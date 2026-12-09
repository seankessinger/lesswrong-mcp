import { describe, it, expect } from "vitest";
import { feed, h0 } from "../support/feeds";
import { gqlEntry, rawCommentList, rawPostCard } from "../support/builders";

// popular_comments is ranked (the forum's mix of karma and age) and re-read when its cache expires, so a continuation can skip
// or repeat a comment: its footer says rankings can shift. The date-ordered list feeds do not.
describe("get_feed: the ranking caveat on list feeds", () => {
  it("popular_comments carries it; dialogues does not", async () => {
    const rows = Array.from({ length: 30 }, (_, i) => rawCommentList({ _id: `popDrift${String(i).padStart(9, "0")}`, af: false, baseScore: 200 - i, postedAt: "2026-10-21T00:00:00.000Z" }));
    const p1 = await feed(h0([gqlEntry({ root: "PopularComments" }, { results: rows }, "get_feed.popular_drift")]), { feed: "popular_comments", limit: 10 });
    expect(p1).toContain("Order can shift between pages as votes arrive.");
    const dl = Array.from({ length: 30 }, (_, i) => rawPostCard({ _id: `dlgDrift${String(i).padStart(9, "0")}`, collabEditorDialogue: true }));
    const d1 = await feed(h0([gqlEntry({ root: "RecentlyActiveDialogues" }, { results: dl }, "get_feed.popular_drift")]), { feed: "dialogues", limit: 10 });
    expect(d1).toContain("next:");
    expect(d1).not.toContain("Order can shift between pages as votes");
  });
});

import { expect, it } from "vitest";
import { createHarness } from "../support/harness";
import { gqlEntry, rawCommentLight, rawCommentList } from "../support/builders";

const EY = "nmk3nLpQE89dMRzzN";
const FAMILIES = ["users", "posts", "comments", "lists", "joins"] as const;

it("list_comments a person's top: the next range ends at the comments left in the light set", async () => {
  const ids = ["SetNextA000000001", "SetNextB000000001", "SetNextC000000001"];
  const light = ids.map((_id, i) => rawCommentLight({ _id, baseScore: 90 - i * 10, userId: EY, postedAt: `2025-01-0${i + 1}T00:00:00.000Z` }));
  const h = createHarness({ families: FAMILIES, extra: [
    gqlEntry({ root: "comments", view: "allRecentComments", terms: { userId: EY, sortBy: "new" }, limit: 2000 }, { results: light, totalCount: 3 }, "list_comments.set_next_range"),
    gqlEntry({ root: "comments", view: "default", terms: { commentIds: ids.slice(0, 2) } }, { results: ids.slice(0, 2).map((_id, i) => rawCommentList({ _id, userId: EY, baseScore: 90 - i * 10 })) }, "list_comments.set_next_range"),
  ] });
  const out = await h.call("list_comments", { user: "eliezer_yudkowsky", sort: "top", limit: 2 });
  console.log(out.text);
  // Only one comment is left in the set read: "items 3–4" promises one that is not there.
  expect(out.text).toContain("(next: items 3–3)");
});

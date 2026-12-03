import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";
import { SAMPLE_PERSON, gqlEntry, rawCommentLight, rawCommentList, samplePersonEntry } from "../support/builders";

const FAMILIES = ["users", "posts", "comments", "lists", "joins"] as const;
const scanRows = (page: number, af: number[]) => Array.from({ length: 500 }, (_, i) => rawCommentLight({
  _id: `Scan${page}${String(i).padStart(12, "0")}`, af: af.includes(i), userId: SAMPLE_PERSON._id,
  postedAt: new Date(Date.parse("2026-10-20T00:00:00.000Z") - (page * 500 + i) * 60_000).toISOString(),
}));

describe("list_comments user+af_only kept-count note", () => {
  it("does not print a kept count that includes the person's anonymous AF comment", async () => {
    const pages = [scanRows(0, [1]), scanRows(1, [2]), scanRows(2, [])];
    const extra = [2, 1, 0].map((i) => gqlEntry(
      { root: "comments", view: "allRecentComments", terms: { userId: SAMPLE_PERSON._id, sortBy: "new" }, limit: 500, ...(i > 0 ? { offset: i * 500 } : {}) },
      { results: pages[i] }, `scan${i}`));
    const kept = [pages[0][1]._id, pages[1][2]._id];
    extra.unshift(gqlEntry({ root: "comments", view: "default", terms: { commentIds: kept } }, { results: [
      rawCommentList({ _id: kept[0], af: true, afBaseScore: 3, userId: SAMPLE_PERSON._id, user: SAMPLE_PERSON }),
      rawCommentList({ _id: kept[1], af: true, afBaseScore: 3, userId: SAMPLE_PERSON._id, user: SAMPLE_PERSON, hideAuthor: true }),
    ] }, "hydrate"));
    const h = createHarness({ families: FAMILIES, extra: [samplePersonEntry(), ...extra] });
    const out = await h.call("list_comments", { user: SAMPLE_PERSON.slug, af_only: true });
    expect(out.isError).toBe(false);
    expect(out.text).toContain(`comment_id ${kept[0]}`);
    expect(out.text).not.toContain(kept[1]);
    expect(out.text).not.toContain("hidden from logged-out visitors");
    // 1 comment shown, none counted hidden: "kept 2" says one more AF comment by this person exists but is anonymous.
    expect(out.text).not.toMatch(/af_only kept 2 of/);
  });
});

// On a person's page (list_comments user + sort top, a light set), the `next:` range is clamped to the light rows left in
// the set. Light rows carry hideAuthor, so the re-check drops the person's anonymous comments and the reply reads the same
// with or without one, except in what is shown (9c: no count on a person's page that could include their anonymous items).
import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";
import { SAMPLE_PERSON, gqlEntry, rawCommentLight, rawCommentList, samplePersonEntry } from "../support/builders";

const FAMILIES = ["users", "posts", "comments", "lists", "joins"] as const;
const visible = [100, 90, 80, 70, 60, 50, 40].map((score, i) => ({ _id: `PersonTopVis${String(i).padStart(5, "0")}`, score }));
const anon = { _id: "PersonTopAnon0001", score: 45 };

async function footer(withAnon: boolean): Promise<string> {
  const rows = [...visible, ...(withAnon ? [anon] : [])];
  const light = rows.map((r, i) => rawCommentLight({ _id: r._id, baseScore: r.score, userId: SAMPLE_PERSON._id, hideAuthor: r === anon, postedAt: `2025-01-${String(i + 1).padStart(2, "0")}T00:00:00.000Z` }));
  const top5 = visible.slice(0, 5).map((r) => r._id);
  const h = createHarness({ families: FAMILIES, extra: [
    samplePersonEntry(),
    gqlEntry({ root: "comments", view: "allRecentComments", terms: { userId: SAMPLE_PERSON._id, sortBy: "new" }, limit: 2000 }, { results: light, totalCount: light.length }, "light set"),
    gqlEntry({ root: "comments", view: "default", terms: { commentIds: top5 } }, { results: top5.map((_id, i) => rawCommentList({ _id, userId: SAMPLE_PERSON._id, user: SAMPLE_PERSON, baseScore: 100 - i * 10 })) }, "hydrate"),
  ] });
  const out = await h.call("list_comments", { user: SAMPLE_PERSON.slug, sort: "top", limit: 5 });
  expect(out.isError).toBe(false);
  return /\(next: [^)]*\)/.exec(out.text)?.[0] ?? "(no next)";
}

describe("list_comments a person's top: next range", () => {
  it("does not count the person's anonymous comment left in the light set", async () => {
    const without = await footer(false);
    const withAnon = await footer(true);
    expect(without).toBe("(next: items 6–7)");
    expect(withAnon).toBe(without);
  });
});

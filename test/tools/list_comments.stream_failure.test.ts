// list_comments, the streamed modes: a refill raw page the forum fails (the date lists' and site-wide top's pages, the af_only
// scan's pages) keeps the rows already read, as a light set's refill does: a Partial line, no short-page or kept-count note, the
// hidden-comments count of the rows read, and a cursor that reads the failed raw page again. The line is printed only when the
// page shows every row it read.
import { describe, expect, it } from "vitest";
import { SHORT_PAGE_NOTE } from "../../src/render/messages";
import { createHarness } from "../support/harness";
import { gqlTexts, printedCursor } from "../support/requests";
import { SAMPLE_PERSON, gqlEntry, rawCommentLight, rawCommentList, samplePersonEntry } from "../support/builders";

const FAMILIES = ["users", "posts", "comments", "lists", "joins"] as const;
const MORE = /^More available: call list_comments with cursor "c_[A-Za-z0-9_-]{22}" \(next: items \d+–\d+\)\.$/;

const id = (n: number, i: number): string => `Pg${n}${String(i).padStart(14, "0")}`;

/** A person's raw page of 20 at `offset`: `visible` public comments, then rejected ones. */
function personPage(n: number, visible: number, words = 30) {
  const rows = Array.from({ length: 20 }, (_, i) => rawCommentList({
    _id: id(n, i), userId: SAMPLE_PERSON._id, user: SAMPLE_PERSON, rejected: i >= visible,
    postedAt: new Date(Date.parse("2026-10-20T00:00:00.000Z") - (n * 20 + i) * 60_000).toISOString(),
    contents: { markdown: "word ".repeat(words), wordCount: words },
  }));
  return gqlEntry({ root: "comments", view: "allRecentComments", terms: { userId: SAMPLE_PERSON._id, sortBy: "new" }, offset: n * 20 || undefined, limit: 20 },
    { results: rows, totalCount: 500 }, "test");
}

describe("list_comments: a streamed list's refill failing", () => {
  it("a date list keeps the rows read, says the rest is unavailable, and the cursor reads the failed page again", async () => {
    const h = createHarness({ families: FAMILIES, extra: [samplePersonEntry(), personPage(1, 20), personPage(0, 3)] });
    h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("allRecentComments") && b.includes("offset: 20"), status: 500, times: 2 });
    const out = await h.call("list_comments", { user: SAMPLE_PERSON.slug });
    expect(out.isError).toBe(false);
    expect([...out.text.matchAll(/comment_id (Pg\d+)/g)].map((m) => m[1])).toEqual([0, 1, 2].map((i) => id(0, i)));
    expect(out.text).toMatch(/^Partial: comments after 3 unavailable \(forum_error: /m);
    expect(out.text).not.toContain(SHORT_PAGE_NOTE);
    expect(out.text.split("\n").at(-1)).toMatch(MORE);
    const sent = gqlTexts(h.forum).length;
    const next = await h.call("list_comments", { cursor: printedCursor(out.text) });
    expect(gqlTexts(h.forum)[sent]).toContain("offset: 20");
    expect(next.text).toContain(`comment_id ${id(1, 0)}`);
    expect(next.text).not.toContain(id(0, 2));
    expect(next.text).not.toContain("Partial:");
  });

  it("the Partial line is printed exactly when the page shows every row it read, whatever max_tokens cuts", async () => {
    const seen = { with: 0, without: 0 };
    for (let mt = 2000; mt <= 6000; mt += 100) {
      const h = createHarness({ families: FAMILIES, extra: [samplePersonEntry(), personPage(0, 3, 700)] });
      h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("allRecentComments") && b.includes("offset: 20"), status: 500, times: 2 });
      const out = (await h.call("list_comments", { user: SAMPLE_PERSON.slug, max_tokens: mt })).text;
      const all = out.includes("Position: items 1–3");
      expect(out.includes("Partial: comments after 3 unavailable"), `max_tokens ${mt}`).toBe(all);
      expect(out).not.toContain(SHORT_PAGE_NOTE);
      expect(out.split("\n").at(-1)).toMatch(/^More available: call list_comments with cursor /);
      if (all) seen.with += 1;
      else seen.without += 1;
    }
    expect(seen.with).toBeGreaterThan(0);
    expect(seen.without).toBeGreaterThan(0);
  });

  it("an af_only scan keeps the AF comments read and their hidden count, with no kept-count note", async () => {
    const scanRows = (page: number, af: number[]) => Array.from({ length: 500 }, (_, i) => rawCommentLight({
      _id: `Scan${page}${String(i).padStart(12, "0")}`, af: af.includes(i),
      postedAt: new Date(Date.parse("2026-10-20T00:00:00.000Z") - (page * 500 + i) * 60_000).toISOString(),
    }));
    const pages = [scanRows(0, [1, 5]), scanRows(1, [2]), scanRows(2, [3]), scanRows(3, [])];
    const kept = [pages[0]![1]!, pages[0]![5]!].map((r) => r._id);
    const later = [pages[1]![2]!, pages[2]![3]!].map((r) => r._id);
    const extra = [
      ...[3, 2, 1, 0].map((i) => gqlEntry(
        { root: "comments", view: "allRecentComments", terms: { sortBy: "new" }, limit: 500, ...(i > 0 ? { offset: i * 500 } : {}) },
        { results: pages[i] }, "scan")),
      gqlEntry({ root: "comments", view: "default", terms: { commentIds: kept } },
        { results: [rawCommentList({ _id: kept[0]!, af: true, afBaseScore: 3 }), rawCommentList({ _id: kept[1]!, af: true, afBaseScore: 3, rejected: true })] }, "hydrate"),
      gqlEntry({ root: "comments", view: "default", terms: { commentIds: later } },
        { results: later.map((id) => rawCommentList({ _id: id, af: true, afBaseScore: 3 })) }, "hydrate"),
    ];
    const h = createHarness({ families: FAMILIES, extra });
    h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("allRecentComments") && b.includes("offset: 500"), status: 500, times: 2 });
    const out = await h.call("list_comments", { af_only: true });
    expect(out.isError).toBe(false);
    expect(out.text).toContain(`comment_id ${kept[0]}`);
    expect(out.text).not.toContain(kept[1]!);
    expect(out.text).toContain("1 AF comment read for this page is hidden from logged-out visitors and not shown.");
    expect(out.text).toMatch(/^Partial: comments after 1 unavailable \(forum_error: /m);
    expect(out.text).not.toContain("af_only kept");
    expect(out.text).not.toContain(SHORT_PAGE_NOTE);
    expect(out.text.split("\n").at(-1)).toMatch(MORE);
    const sent = gqlTexts(h.forum).length;
    const next = await h.call("list_comments", { cursor: printedCursor(out.text) });
    expect(gqlTexts(h.forum)[sent]).toContain("offset: 500");
    for (const id of later) expect(next.text).toContain(`comment_id ${id}`);
    expect(next.text).not.toContain("Partial:");
  });

  it("an af_only page max_tokens cuts prints the Partial line and the hidden count only for the rows it shows", async () => {
    const scanRows = Array.from({ length: 500 }, (_, i) => rawCommentLight({
      _id: `Scan0${String(i).padStart(12, "0")}`, af: [1, 5, 7].includes(i),
      postedAt: new Date(Date.parse("2026-10-20T00:00:00.000Z") - i * 60_000).toISOString(),
    }));
    const kept = [1, 5, 7].map((i) => scanRows[i]!._id);
    const doc = (id: string) => rawCommentList({ _id: id, af: true, afBaseScore: 3, contents: { markdown: "word ".repeat(700), wordCount: 700 }, ...(id === kept[1] && { rejected: true }) });
    const seen = { with: 0, without: 0 };
    for (let mt = 2000; mt <= 5000; mt += 50) {
      const h = createHarness({ families: FAMILIES, extra: [
        gqlEntry({ root: "comments", view: "allRecentComments", terms: { sortBy: "new" }, limit: 500 }, { results: scanRows }, "scan"),
        gqlEntry({ root: "comments", view: "default", terms: { commentIds: kept } }, { results: kept.map(doc) }, "hydrate"),
      ] });
      h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("allRecentComments") && b.includes("offset: 500"), status: 500, times: 2 });
      const out = (await h.call("list_comments", { af_only: true, max_tokens: mt })).text;
      const both = out.includes("Position: items 1–2");
      expect(out.includes("Partial: comments after 2 unavailable"), `max_tokens ${mt}`).toBe(both);
      expect(out.includes("1 AF comment read for this page is hidden"), `max_tokens ${mt}`).toBe(both);
      expect(out).not.toContain("af_only kept");
      expect(out.split("\n").at(-1)).toMatch(/^More available: call list_comments with cursor /);
      if (both) seen.with += 1;
      else seen.without += 1;
    }
    expect(seen.with).toBeGreaterThan(0);
    expect(seen.without).toBeGreaterThan(0);
  });

  it("a caller's mistake or a bug in a refill is still the call's error", async () => {
    const h = createHarness({ families: FAMILIES, extra: [samplePersonEntry(), personPage(0, 3)] });
    h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("allRecentComments") && b.includes("offset: 20"), status: 400, body: '{"errors":[{"message":"Bad request"}]}' });
    const out = await h.call("list_comments", { user: SAMPLE_PERSON.slug });
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/^Error \(internal\)/);
  });
});

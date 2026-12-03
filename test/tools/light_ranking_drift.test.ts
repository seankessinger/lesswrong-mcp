// S4a-1: a light set or light scan in a ranking order (karma, AF karma, tag relevance) is read again once its scan cache
// expires, so a row whose score moved across a page boundary can be skipped or repeated. Like the offset streams, its
// continuation footers carry C-DRIFT; light sets in a date order (new, old, curated date) do not.
import { describe, expect, it } from "vitest";
import { CAVEAT } from "../../src/render/messages";
import { createHarness } from "../support/harness";
import { printedCursor } from "../support/requests";
import { SAMPLE_PERSON, gqlEntry, rawCommentLight, rawCommentList, rawPostCard, rawPostLight, rawPostRef, samplePersonEntry } from "../support/builders";
import type { RawPostCard, RawPostLight } from "../../src/types";

const DRIFT = CAVEAT["C-DRIFT"];
const footerOf = (text: string): string => text.split("\n").at(-1)!;

describe("list_comments light sets", () => {
  const FAMILIES = ["users", "posts", "comments", "lists", "joins"] as const;
  const id = (c: string): string => `ReorderTop${c}000000`;

  it("a person's top: the page whose continuation can skip a reordered comment carries C-DRIFT", async () => {
    const scores: Record<string, number> = { A: 100, B: 90, C: 80, D: 70 };
    const light = (s: Record<string, number>) => Object.entries(s).map(([c, score], i) =>
      rawCommentLight({ _id: id(c), baseScore: score, userId: SAMPLE_PERSON._id, postedAt: `2025-01-0${i + 1}T00:00:00.000Z` }));
    const full = (c: string) => rawCommentList({ _id: id(c), userId: SAMPLE_PERSON._id, user: SAMPLE_PERSON, baseScore: scores[c]! });
    const h = createHarness({ families: FAMILIES, extra: [
      samplePersonEntry(),
      gqlEntry({ root: "comments", view: "allRecentComments", terms: { userId: SAMPLE_PERSON._id, sortBy: "new" }, limit: 2000 }, { results: light(scores), totalCount: 4 }, "light set"),
      gqlEntry({ root: "comments", view: "default", terms: { commentIds: [id("A"), id("B")] } }, { results: [full("A"), full("B")] }, "hydrate 1"),
      gqlEntry({ root: "comments", view: "default", terms: { commentIds: [id("D")] } }, { results: [full("D")] }, "hydrate 2 (C skipped)"),
      gqlEntry({ root: "comments", view: "default", terms: { commentIds: [id("C"), id("D")] } }, { results: [full("C"), full("D")] }, "hydrate 2"),
    ] });
    const p1 = await h.call("list_comments", { user: SAMPLE_PERSON.slug, sort: "top", limit: 2 });
    expect(footerOf(p1.text)).toContain("(next: items 3–4)");
    expect(footerOf(p1.text)).toContain(DRIFT);
    h.clock.advance(11 * 60_000);
    // C now ranks above the page boundary: the continuation, after B, never reaches it (the known limit page 1 warned of).
    h.forum.inject({ endpoint: "graphql", when: (b: string) => b.includes("allRecentComments") && b.includes("limit: 2000"), times: 5,
      body: JSON.stringify({ data: { pl: { results: light({ ...scores, C: 95 }), totalCount: 4 } } }) });
    const p2 = await h.call("list_comments", { cursor: printedCursor(p1.text)! });
    expect(p2.text).not.toContain(id("C"));
    expect(footerOf(p2.text)).toBe("End of results.");
  });

  it("quick takes by date: no drift sentence (a date order cannot reorder)", async () => {
    const container = rawPostRef({ _id: "quickTakesBox0001", title: "Shortform", shortform: true });
    const ids = ["QuickTakeNew00001", "QuickTakeMid00001", "QuickTakeOld00001"];
    const light = ids.map((_id, i) => rawCommentLight({ _id, postedAt: `2026-01-0${3 - i}T00:00:00.000Z`, baseScore: 10 * (i + 1), userId: SAMPLE_PERSON._id }));
    const full = (_id: string) => rawCommentList({ _id, userId: SAMPLE_PERSON._id, user: SAMPLE_PERSON, shortform: true, postId: container._id, post: container, parentCommentId: null, topLevelCommentId: null });
    const h = createHarness({ families: FAMILIES, extra: [
      samplePersonEntry(),
      gqlEntry({ root: "comments", view: "topShortform", terms: { userId: SAMPLE_PERSON._id }, limit: 2000 }, { results: light, totalCount: 3 }, "quick set"),
      gqlEntry({ root: "comments", view: "default", terms: { commentIds: ids.slice(0, 2) } }, { results: ids.slice(0, 2).map(full) }, "hydrate new"),
      gqlEntry({ root: "comments", view: "default", terms: { commentIds: [ids[2]!, ids[1]!] } }, { results: [ids[2]!, ids[1]!].map(full) }, "hydrate top"),
    ] });
    for (const sort of ["new", "top"] as const) {
      const out = await h.call("list_comments", { user: SAMPLE_PERSON.slug, quick_takes_only: true, sort, limit: 2 });
      expect(footerOf(out.text)).toContain("More available");
      if (sort === "new") expect(out.text).not.toContain(DRIFT);
      else expect(footerOf(out.text)).toContain(DRIFT);
    }
  });
});

describe("list_posts light scans", () => {
  const FAMS = ["posts", "lists", "users", "tags"] as const;
  const EY = "nmk3nLpQE89dMRzzN", INTERP = "56yXXrcxRjrQs6z9R";
  const light = (id: string, o: Partial<RawPostLight> = {}) => rawPostLight({ _id: id, userId: EY, postedAt: "2024-05-01T00:00:00.000Z", ...o });
  const card = (id: string, o: Partial<RawPostCard> = {}) => rawPostCard({ _id: id, title: `Title ${id}`, slug: id.toLowerCase(), userId: EY,
    user: { _id: EY, slug: "eliezer_yudkowsky", displayName: "Eliezer Yudkowsky", deleted: false, deleteContent: false }, postedAt: "2024-05-01T00:00:00.000Z", contents: { plaintextDescription: "x" }, ...o });
  const scan = (view: string, terms: Record<string, unknown>, rows: RawPostLight[]) =>
    gqlEntry({ root: "posts", view, terms, limit: 2000, enableTotal: true }, { results: rows, totalCount: rows.length }, "scan");
  const hydrate = (docs: RawPostCard[]) => gqlEntry({ root: "posts", view: "default", terms: { exactPostIds: docs.map((d) => d._id) }, limit: docs.length }, { results: [...docs].reverse() }, "hydrate");
  const rowId = (p: string, i: number): string => `${p}${String(i).padStart(17 - p.length, "0")}`;

  it("af_top and tag_relevance (with user) carry C-DRIFT; curated_date does not", async () => {
    const af = [0, 1, 2].map((i) => light(rowId("afRow", i), { af: true, afBaseScore: 100 - i }));
    const rel = [0, 1, 2].map((i) => light(rowId("relRow", i), { tagRelevance: { [INTERP]: 30 - i } }));
    const cur = [0, 1, 2].map((i) => light(rowId("curRow", i), { curatedDate: `2025-01-0${3 - i}T00:00:00.000Z`, userId: "habrykaNamesake01" }));
    const h = createHarness({ families: FAMS, extra: [
      // The tagged scan first: the untagged entry's terms are a subset of its terms.
      scan("userPosts", { userId: EY, sortedBy: "top", filterSettings: { tags: [{ tagId: INTERP, filterMode: "Required" }] } }, rel),
      hydrate(rel.slice(0, 2).map((r) => card(r._id))),
      scan("userPosts", { userId: EY, sortedBy: "top" }, af), hydrate(af.slice(0, 2).map((r) => card(r._id, { af: true }))),
      scan("curated", {}, cur), hydrate(cur.slice(0, 2).map((r, i) => card(r._id, { curatedDate: `2025-01-0${3 - i}T00:00:00.000Z` }))),
    ] });
    const afOut = await h.call("list_posts", { user: "eliezer_yudkowsky", sort: "af_top", limit: 2 });
    expect(footerOf(afOut.text)).toContain("More available");
    expect(footerOf(afOut.text)).toContain(DRIFT);
    const relOut = await h.call("list_posts", { user: "eliezer_yudkowsky", tag: "interpretability-ml-and-ai", sort: "tag_relevance", limit: 2 });
    expect(footerOf(relOut.text)).toContain("More available");
    expect(footerOf(relOut.text)).toContain(DRIFT);
    const curOut = await h.call("list_posts", { curated_only: true, sort: "curated_date", limit: 2 });
    expect(footerOf(curOut.text)).toContain("More available");
    expect(curOut.text).not.toContain(DRIFT);
  });
});

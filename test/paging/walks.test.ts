// Walk every page of several tools on stable data and check the paging arithmetic of every page:
// each Position range and `next:` range runs forwards, stays within its total and 100 %, and the next page's Position starts
// where the previous `next:` said; no page repeats the one before it.
import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";
import { printedCursor } from "../support/requests";
import { gqlEntry, longWikiPageEntries, manyReactionsEntries, rawPostCard, rawPostFull, rawPostRef, rawSeqCard, seqLightRows, sequenceSetEntry, smallAgiRuinForest, tagCatalogue, deepThread30, forestEntries } from "../support/builders";
import type { FixtureEntry } from "../support/fixtures";
import type { ToolName } from "../../src/types";

const ALL = ["posts", "comments", "joins", "users", "tags", "lists", "sequences", "revisions"] as const;
type H = ReturnType<typeof createHarness>;

async function walk(h: H, tool: ToolName, args: Record<string, unknown>, max = 40): Promise<string[]> {
  const pages = [(await h.call(tool, args)).text];
  for (let c = printedCursor(pages[0]!); c !== undefined && pages.length < max; c = printedCursor(pages.at(-1)!)) {
    pages.push((await h.call(tool, { cursor: c })).text);
  }
  return pages;
}

const RANGE = /([a-z][a-z ]*?) (\d[\d,]*)–(\d[\d,]*)(?: of (\d[\d,]*))?( %)?/g;
const num = (s: string): number => Number(s.replace(/,/g, ""));
interface R { unit: string; a: number; b: number; t?: number; pct: boolean }
function ranges(line: string | undefined): R[] {
  if (line === undefined) return [];
  return [...line.matchAll(RANGE)].map((m) => ({ unit: m[1]!.trim().replace(/^(?:and )/, ""), a: num(m[2]!), b: num(m[3]!), ...(m[4] !== undefined && { t: num(m[4]) }), pct: m[5] !== undefined }));
}
const positionOf = (p: string): string | undefined => /^Position: (.*)$/m.exec(p)?.[1];
const nextOf = (p: string): string | undefined => /\(next: (.*)\)\.$/m.exec(p)?.[1];
const fromPct = (p: string): Array<{ unit: string; n: number }> => [...(nextOf(p) ?? "").matchAll(/([a-z][a-z ]*?) from (\d+) %/g)].map((m) => ({ unit: m[1]!.trim(), n: Number(m[2]) }));

function check(pages: readonly string[]): string[] {
  const bad: string[] = [];
  pages.forEach((p, i) => {
    for (const r of ranges(positionOf(p))) {
      if (r.a > r.b) bad.push(`page ${i + 1} Position backwards: ${positionOf(p)}`);
      if (r.t !== undefined && r.b > r.t) bad.push(`page ${i + 1} Position past total: ${positionOf(p)}`);
      if (r.pct && r.b > 100) bad.push(`page ${i + 1} Position over 100 %: ${positionOf(p)}`);
    }
    for (const r of ranges(nextOf(p))) if (r.a > r.b) bad.push(`page ${i + 1} next backwards: ${nextOf(p)}`);
    const q = pages[i + 1];
    if (q === undefined) return;
    if (q.replace(/c_[A-Za-z0-9_-]{22}/g, "") === p.replace(/c_[A-Za-z0-9_-]{22}/g, "")) bad.push(`page ${i + 2} repeats page ${i + 1}`);
    const pos = ranges(positionOf(q));
    for (const r of ranges(nextOf(p))) {
      const at = pos.find((x) => x.unit.endsWith(r.unit) || r.unit.endsWith(x.unit));
      if (at !== undefined && at.a !== r.a) bad.push(`page ${i + 2} Position ${positionOf(q)} after next ${nextOf(p)}`);
    }
    for (const f of fromPct(p)) {
      const at = pos.find((x) => x.pct);
      if (at !== undefined && at.a !== f.n && at.a !== Math.max(1, f.n)) bad.push(`page ${i + 2} Position ${positionOf(q)} after next ${nextOf(p)}`);
    }
  });
  return bad;
}

const BIG = "BigLinksPost00001";
const EY = { _id: "nmk3nLpQE89dMRzzN", slug: "eliezer_yudkowsky", displayName: "Eliezer Yudkowsky", deleted: false, deleteContent: false };
function linksEntries(): FixtureEntry[] {
  const sites = Array.from({ length: 150 }, (_, i) => `https://site${i}.example.org/page-${i}`);
  const rows = Array.from({ length: 25 }, (_, i) =>
    rawPostCard({ _id: `Linker${String(i + 1).padStart(11, "0")}`, title: i % 4 === 3 ? `T${i + 1} ${"word ".repeat(120)}`.trim() : `Short ${i + 1}`, slug: `linker-${i + 1}`, af: false, baseScore: 100 - i }));
  return [
    gqlEntry({ root: "post", id: BIG }, { result: { ...rawPostRef({ _id: BIG, title: "Many links", slug: "many-links", af: false }), postedAt: "2023-01-01T00:00:00.000Z", user: EY, debate: false, contents: { version: "1.0.0", markdown: sites.join("\n") } } }, "test"),
    ...[0, 20, 40].map((offset) => gqlEntry({ root: "posts", view: "pingbackPosts", terms: { postId: BIG }, limit: 20, offset }, { results: rows.slice(offset, offset + 20), totalCount: 25 }, "test")),
  ];
}

function seqEntries(n: number): FixtureEntry[] {
  const t0 = Date.parse("2022-01-01T00:00:00.000Z");
  const rows = seqLightRows("SeqWalkA", n).map((row, i) => ({ ...row, createdAt: new Date(t0 + (n - i) * 86_400_000).toISOString() }));
  const all = rows.map((r) => r._id);
  const description = "A long description of what this sequence is about. ".repeat(6);
  const hydrates = all.flatMap((_, from) => all.slice(from).map((__, k) => all.slice(from, from + k + 1))).map((ids) => gqlEntry(
    { root: "sequences", view: "default", terms: { sequenceIds: ids } },
    { results: ids.map((id) => rawSeqCard({ _id: id, title: id, contents: { plaintextDescription: description } })) }, "test",
  ));
  return [sequenceSetEntry(rows, 0, n), ...hydrates];
}

const cases: Array<[string, () => H, ToolName, Record<string, unknown>]> = [
  ["get_post long text 2,000", () => createHarness({ families: ALL, extra: [{ source: "test", match: { root: "post", id: "longPost000000001" }, result: { result: rawPostFull({ _id: "longPost000000001", title: "Long", slug: "long", contents: { version: "1.0.0", editedAt: "2024-01-01T00:00:00.000Z", html: Array.from({ length: 600 }, (_, i) => `<p>Paragraph ${i} of a long post with some words in it.</p>`).join("") } }) } }] }), "get_post", { post: "longPost000000001", max_tokens: 2000 }],
  ["get_tag long wiki 2,000", () => createHarness({ families: ALL, extra: longWikiPageEntries() }), "get_tag", { tag: "long-wiki-page", max_tokens: 2000 }],
  ["get_history versions limit 1", () => createHarness({ families: ALL }), "get_history", { post: "zHhGa3iQBQcdSifFL", limit: 1 }],
  ["get_history versions limit 2 old", () => createHarness({ families: ALL }), "get_history", { post: "zHhGa3iQBQcdSifFL", limit: 2, sort: "old" }],
  ["get_links both 2,000", () => createHarness({ families: ALL, extra: linksEntries() }), "get_links", { post: BIG, max_tokens: 2000 }],
  ["get_links both limit 3", () => createHarness({ families: ALL, extra: linksEntries() }), "get_links", { post: BIG, limit: 3, max_tokens: 2000 }],
  ["get_links outgoing 2,000", () => createHarness({ families: ALL, extra: linksEntries() }), "get_links", { post: BIG, direction: "outgoing", max_tokens: 2000 }],
  ["list_tags limit 1", () => createHarness({ families: ["tags"], extra: [tagCatalogue(5)] }), "list_tags", { limit: 1 }],
  ["list_tags 2,000", () => createHarness({ families: ["tags"], extra: [tagCatalogue(300)] }), "list_tags", { limit: 50, max_tokens: 2000 }],
  ["list_sequences limit 1", () => createHarness({ families: ["sequences"], extra: seqEntries(6) }), "list_sequences", { limit: 1 }],
  ["list_sequences 2,000", () => createHarness({ families: ["sequences"], extra: seqEntries(40) }), "list_sequences", { limit: 40, max_tokens: 2000 }],
  ["get_sequence limit 1", () => createHarness({ families: ALL }), "get_sequence", { sequence: "BiasesSequence001", limit: 1 }],
  ["get_comments limit 1", () => createHarness({ families: ALL, extra: smallAgiRuinForest() }), "get_comments", { post: "uMQ3cqWDPHhjtiesc", limit: 1 }],
  ["get_comments 2,000", () => createHarness({ families: ALL, extra: smallAgiRuinForest() }), "get_comments", { post: "uMQ3cqWDPHhjtiesc", max_tokens: 2000 }],
  ["get_comments match", () => createHarness({ families: ALL, extra: smallAgiRuinForest() }), "get_comments", { post: "uMQ3cqWDPHhjtiesc", match: "the", limit: 1, max_tokens: 2000 }],
  ["get_comments deep thread 2,000", () => createHarness({ families: ["posts", "comments", "joins", "users", "tags"], extra: forestEntries({ post: "R5g8YT25G9DXJJ48n" }, deepThread30()) }), "get_comments", { post: "R5g8YT25G9DXJJ48n", max_tokens: 2000 }],
  ["get_comments deep thread match 2,000", () => createHarness({ families: ["posts", "comments", "joins", "users", "tags"], extra: forestEntries({ post: "R5g8YT25G9DXJJ48n" }, deepThread30()) }), "get_comments", { post: "R5g8YT25G9DXJJ48n", match: "w3", limit: 4, max_tokens: 2000 }],
  ["get_reactions 2,000", () => createHarness({ families: ["posts", "comments", "tags", "users"], extra: manyReactionsEntries() }), "get_reactions", { comment: "manyReactsCmnt001", max_tokens: 2000 }],
];

describe("paging arithmetic over whole walks", () => {
  for (const [name, make, tool, args] of cases) {
    it(name, async () => {
      const pages = await walk(make(), tool, args);
      expect(pages[0]).not.toMatch(/^Error/);

      expect(check(pages)).toEqual([]);
    });
  }
});

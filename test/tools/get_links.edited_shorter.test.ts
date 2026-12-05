// get_links direction both, the text edited shorter between pages, and a page 2 whose incoming items do not all fit
// (S4b-2): the outgoing part carried past the page is not carried past the text's new end, so `next:` never names a
// backwards outgoing range ("outgoing 22–3"); an offset past the end of a block that still exists is not resumed inside it;
// and a carried outgoing part takes the text's current version, so the changed-text note is not repeated.
import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";
import { printedCursor } from "../support/requests";
import { gqlEntry, rawPostCard, rawPostRef } from "../support/builders";

const BIG = "BigLinksPost00001";
const FAMILIES = ["posts", "lists", "tags", "sequences", "comments", "users", "revisions"] as const;
/** A title of the 300 characters a title keeps, most of them non-ASCII (a token each), so that ten such posts do not fit one page. */
const longTitle = (i: number): string => `T${i + 1} ${"wörd ".repeat(120)}`.trim();
const EY = { _id: "nmk3nLpQE89dMRzzN", slug: "eliezer_yudkowsky", displayName: "Eliezer Yudkowsky", deleted: false, deleteContent: false };

describe("get_links: the outgoing text edited shorter than the cursor's place", () => {
  it("ends the outgoing part instead of naming a backwards range", async () => {
    const sites = Array.from({ length: 150 }, (_, i) => `https://site${i}.example.org/page-${i}`);
    const rows = Array.from({ length: 20 }, (_, i) =>
      rawPostCard({ _id: `Linker${String(i + 1).padStart(11, "0")}`, title: i < 10 ? `Short ${i + 1}` : longTitle(i), slug: `linker-${i + 1}`, af: false, baseScore: 100 - i }));
    const post = gqlEntry({ root: "post", id: BIG }, {
      result: { ...rawPostRef({ _id: BIG, title: "Many links", slug: "many-links", af: false }), postedAt: "2023-01-01T00:00:00.000Z", user: EY, debate: false, contents: { version: "1.0.0", markdown: sites.join("\n") } },
    }, "test");
    const incoming = gqlEntry({ root: "posts", view: "pingbackPosts", terms: { postId: BIG }, limit: 20, offset: 0 }, { results: rows, totalCount: 20 }, "test");
    const h = createHarness({ families: FAMILIES, extra: [post, incoming] });
    const first = await h.call("get_links", { post: BIG, max_tokens: 2000 });
    expect(first.text).toMatch(/Position: incoming 1–10 · outgoing 1–\d+ of 150/);
    h.clock.advance(6 * 60_000);
    const edited = JSON.stringify({ data: { pb: { result: { _id: BIG, contents: { version: "1.1.0", html: `<p>${sites.slice(0, 3).map((u) => `<a href="${u}">${u}</a>`).join(" ")}</p>` } } } } });
    h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("get_links_body"), body: edited });
    const second = await h.call("get_links", { cursor: printedCursor(first.text), max_tokens: 2000 });
    expect(second.isError).toBe(false);
    expect(second.text).toContain("The text changed since the previous page (now v1.1.0); the outgoing list may have shifted.");
    expect(second.text).toMatch(/^Position: incoming 11–\d+$/m);
    const next = /\(next: ([^)]*)\)/.exec(second.text)![1]!;
    expect(next).toMatch(/^incoming \d+–\d+$/);
    expect(next).not.toContain("outgoing");
  });

  const html = (us: readonly string[]): string => `<p>${us.map((u) => `<a href="${u}">${u}</a>`).join(" ")}</p>`;
  function harness(sites: readonly string[], nIn: number) {
    const rows = Array.from({ length: nIn }, (_, i) =>
      rawPostCard({ _id: `Linker${String(i + 1).padStart(11, "0")}`, title: i < 10 ? `Short ${i + 1}` : longTitle(i), slug: `linker-${i + 1}`, af: false, baseScore: 100 - i }));
    const post = gqlEntry({ root: "post", id: BIG }, {
      result: { ...rawPostRef({ _id: BIG, title: "Many links", slug: "many-links", af: false }), postedAt: "2023-01-01T00:00:00.000Z", user: EY, debate: false, contents: { version: "1.0.0", markdown: sites.join("\n") } },
    }, "test");
    const incoming = gqlEntry({ root: "posts", view: "pingbackPosts", terms: { postId: BIG }, limit: 20, offset: 0 }, { results: rows, totalCount: nIn }, "test");
    return createHarness({ families: FAMILIES, extra: [post, incoming] });
  }
  const editTo = (h: ReturnType<typeof harness>, sites: readonly string[]): void => {
    h.clock.advance(6 * 60_000);
    h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("get_links_body"), body: JSON.stringify({ data: { pb: { result: { _id: BIG, contents: { version: "1.1.0", html: html(sites) } } } } }) });
  };

  it("an offset past the end of a block that still exists ends the outgoing part, with no empty continued block", async () => {
    const sites = Array.from({ length: 400 }, (_, i) => `https://one.example.org/page-${i}`);
    const h = harness(sites, 0);
    const p1 = (await h.call("get_links", { post: BIG, direction: "outgoing", max_tokens: 2000 })).text;
    expect(p1).toMatch(/\[… continues: about [\d,]+ more words; use the cursor\]/);
    editTo(h, sites.slice(0, 2));
    const p2 = (await h.call("get_links", { cursor: printedCursor(p1), max_tokens: 2000 })).text;
    expect(p2).toContain("The text changed since the previous page (now v1.1.0); the outgoing list may have shifted.");
    expect(p2).not.toContain("Outgoing (continued):");
    expect(p2).not.toMatch(/^Position: outgoing/m);
    expect(p2).toMatch(/End of results\.$/);
  });

  it("a carried outgoing part takes the current version: the changed-text note is printed once", async () => {
    const sites = Array.from({ length: 150 }, (_, i) => `https://site${i}.example.org/page-${i}`);
    const h = harness(sites, 20);
    const p1 = (await h.call("get_links", { post: BIG, max_tokens: 2000 })).text;
    expect(p1).toMatch(/^Position: incoming 1–10 · outgoing 1–29 of 150$/m);
    editTo(h, sites.slice(0, 140));
    const p2 = (await h.call("get_links", { cursor: printedCursor(p1), max_tokens: 2000 })).text;
    expect(p2).toContain("The text changed since the previous page (now v1.1.0)");
    expect(p2).toMatch(/next: incoming \d+–\d+, outgoing 30–140\)/);
    const p3 = (await h.call("get_links", { cursor: printedCursor(p2), max_tokens: 2000 })).text;
    expect(p3).toMatch(/^Position: incoming 18–20 · outgoing 30–\d+ of 140$/m);
    expect(p3).not.toContain("The text changed since the previous page");
  });
});

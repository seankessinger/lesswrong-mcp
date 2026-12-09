// A slice continuation after the text was edited shorter than the cursor's offset: the page never passes
// 100 %, prints no empty text fence, and says whether it goes on with the next part or nothing more of the text is shown.
import { describe, expect, it } from "vitest";
import type { RawTagFull } from "../../src/types";
import { createHarness } from "../support/harness";
import { printedCursor } from "../support/requests";
import { longWikiPageEntries, rawPostFull } from "../support/builders";

describe("slice continuation after the text was edited shorter", () => {
  it("get_tag: Position text 100–100 %, no empty fence, the shorter-text note, End of results", async () => {
    const entries = longWikiPageEntries();
    const h = createHarness({ families: ["tags", "lists", "joins", "posts", "users"], extra: entries });
    const first = await h.call("get_tag", { tag: "long-wiki-page", max_tokens: 4000 });
    const cursor = printedCursor(first.text)!;
    const page = (entries[0]!.result as { results: RawTagFull[] }).results[0]!;
    const edited = { ...page, description: { ...page.description!, markdown: "Now short.", version: "1.1.0", editedAt: "2025-02-01T00:00:00.000Z" } };
    h.clock.advance(300_001);
    h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("long-wiki-page"), body: JSON.stringify({ data: { a: { results: [edited] }, b: { tag: edited, lens: null, summaries: [] } } }) });
    const second = await h.call("get_tag", { cursor, max_tokens: 4000 });
    expect(second.isError).toBe(false);
    expect(second.text).toMatch(/^Position: text 100–100 %$/m);
    expect(second.text).toContain("The wiki text was edited since the previous page (now v1.1.0); the text now ends before the previous page's position, so nothing more of it is shown.");
    expect(second.text).not.toMatch(/--- begin text/);
    expect(second.text).toMatch(/End of results\.$/);
  });

  it("get_tag: text shorter with no new version is not called a summary change", async () => {
    const entries = longWikiPageEntries();
    const h = createHarness({ families: ["tags", "lists", "joins", "posts", "users"], extra: entries });
    const first = await h.call("get_tag", { tag: "long-wiki-page", max_tokens: 4000 });
    const cursor = printedCursor(first.text)!;
    const page = (entries[0]!.result as { results: RawTagFull[] }).results[0]!;
    const same = { ...page, description: { ...page.description!, markdown: "Now short." } };
    h.clock.advance(300_001);
    h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("long-wiki-page"), body: JSON.stringify({ data: { a: { results: [same] }, b: { tag: same, lens: null, summaries: [] } } }) });
    const second = (await h.call("get_tag", { cursor, max_tokens: 4000 })).text;
    expect(second).toContain("The tag page's text changed since the previous page; the text now ends before the previous page's position, so nothing more of it is shown.");
    expect(second).not.toContain("summaries");
  });

  it("get_post: the same", async () => {
    const long = Array.from({ length: 600 }, (_, i) => `<p>Paragraph ${i} of a long post with some words in it.</p>`).join("");
    const doc = (version: string, html: string) => rawPostFull({ _id: "longPost000000001", title: "Long", slug: "long", contents: { version, editedAt: "2024-01-01T00:00:00.000Z", html } });
    const h = createHarness({ families: ["posts", "comments", "sequences", "users", "tags"], extra: [{ source: "slice.edited_shorter", match: { root: "post", id: "longPost000000001" }, result: { result: doc("1.0.0", long) } }] });
    const p1 = await h.call("get_post", { post: "longPost000000001", max_tokens: 2000 });
    const cursor = printedCursor(p1.text)!;
    h.clock.advance(300_001);
    h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("longPost000000001"), body: JSON.stringify({ data: { p: { result: doc("1.1.0", "<p>Now short.</p>") } } }) });
    const p2 = await h.call("get_post", { cursor, max_tokens: 2000 });
    expect(p2.isError).toBe(false);
    expect(p2.text).toMatch(/^Position: text 100–100 %$/m);
    expect(p2.text).toContain("This post was edited since the previous page (now v1.1.0); its text now ends before the previous page's position, so nothing more of it is shown.");
    expect(p2.text).not.toMatch(/--- begin text/);
    expect(p2.text).toMatch(/End of results\.$/);
  });

  // get_tag with `match`: the items are the matching paragraphs, so a shrunk one is followed by the rest.
  const huge = (n: number): string => `Zebra paragraph ${n} ${Array.from({ length: 3000 }, (_, i) => `w${i}`).join(" ")}.`;
  async function matchPages(md: string, editedMd: string, before: number): Promise<string[]> {
    const entries = longWikiPageEntries();
    const page = (entries[0]!.result as { results: RawTagFull[] }).results[0]!;
    page.description = { ...page.description!, markdown: md };
    const h = createHarness({ families: ["tags", "lists", "joins", "posts", "users"], extra: entries });
    const pages = [(await h.call("get_tag", { tag: "long-wiki-page", match: "zebra", max_tokens: 2000 })).text];
    for (let i = 1; i < before; i++) pages.push((await h.call("get_tag", { cursor: printedCursor(pages.at(-1)!)!, max_tokens: 2000 })).text);
    const edited = { ...page, description: { ...page.description!, markdown: editedMd, version: "1.1.0", editedAt: "2025-02-01T00:00:00.000Z" } };
    h.clock.advance(300_001);
    h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("long-wiki-page"), body: JSON.stringify({ data: { a: { results: [edited] }, b: { tag: edited, lens: null, summaries: [] } } }) });
    pages.push((await h.call("get_tag", { cursor: printedCursor(pages.at(-1)!)!, max_tokens: 2000 })).text);
    return pages;
  }

  it("get_tag match: a hit cut on page 1, then shortened, goes on with the next hits and says so", async () => {
    const [p1, p2] = await matchPages([1, 2, 3, 4].map(huge).join("\n\n"), ["Zebra one.", "Zebra two.", "Zebra three."].join("\n\n"), 1);
    expect(p1).toMatch(/^Position: text 1–\d+ %$/m);
    expect(p2).toContain("The wiki text was edited since the previous page (now v1.1.0); the part the previous page stopped in now ends before that position, so this page goes on with the next part.");
    expect(p2).not.toContain("nothing more");
    expect(p2).toContain("> Zebra two.");
    expect(p2).toContain("> Zebra three.");
    expect(p2).toMatch(/^Position: text \d+–100 %$/m);
    expect(p2).toMatch(/End of results\.$/);
  });

  it("get_tag match: a cursor in a hit that is gone (block past the new end) reads 100–100 % and ends", async () => {
    const pages = await matchPages(["Zebra one.", "Zebra two.", huge(3)].join("\n\n"), "Zebra one.", 2);
    expect(pages[1]).toMatch(/Zebra paragraph 3/);
    const last = pages.at(-1)!;
    expect(last).toMatch(/^Position: text 100–100 %$/m);
    expect(last).toContain("The wiki text was edited since the previous page (now v1.1.0); the text now ends before the previous page's position, so nothing more of it is shown.");
    expect(last).not.toContain("continuing at the same position");
    expect(last).toMatch(/End of results\.$/);
  });
});

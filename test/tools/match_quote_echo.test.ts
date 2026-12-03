import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";
import { smallAgiRuinForest } from "../support/builders";
import { matchLine } from "../../src/render/messages";

// A match holding a double quote is echoed escaped, as every other quoted echo is (`inQuotes`).
describe("match echoes escape a double quote in the needle", () => {
  it("get_comments", async () => {
    const h = createHarness({ families: ["posts", "comments", "joins", "users", "tags"], extra: smallAgiRuinForest() });
    const out = (await h.call("get_comments", { post: "uMQ3cqWDPHhjtiesc", match: 'root "comment' })).text;
    expect(out).toContain('match "root \\"comment"');
  });
  it("get_tag", async () => {
    const h = createHarness({ families: ["tags", "lists", "joins", "posts", "users"] });
    const out = (await h.call("get_tag", { tag: "interpretability-ml-and-ai", match: 'lets "a model' })).text;
    expect(out).toContain('match "lets \\"a model"');
  });
  it("get_post and get_history", async () => {
    const h = createHarness({ families: ["posts", "comments", "tags", "revisions", "users"] });
    const post = (await h.call("get_post", { post: "zHhGa3iQBQcdSifFL", match: 'a "b' })).text;
    expect(post).toContain('match "a \\"b"');
    const history = (await h.call("get_history", { post: "zHhGa3iQBQcdSifFL", revision: "current", match: 'a "b' })).text;
    expect(history).toContain('match "a \\"b"');
  });
  it("get_history's phrases echo and verdict lines: a backslash is escaped, as in every other quoted echo", async () => {
    const h = createHarness({ families: ["posts", "comments", "tags", "revisions", "users"] });
    const out = (await h.call("get_history", { post: "zHhGa3iQBQcdSifFL", phrases: ["c\\d"] })).text;
    expect(out).toContain('· phrases "c\\\\d"');
    // The verdict line names the phrase as the echo does.
    expect(out).toMatch(/^"c\\\\d": /m);
  });
  it("search's subject: a query holding a quoted phrase is echoed with its quotes escaped", async () => {
    const h = createHarness({ families: ["posts", "comments", "joins", "users", "tags", "sequences", "search"] });
    const out = (await h.call("search", { query: 'kernel "proof assistant"' })).text;
    expect(out.split("\n")[0]).toBe('search — post hits for "kernel \\"proof assistant\\""');
  });
  it("the match line", () => {
    expect(matchLine(1, 2, "comments", 'a "b')).toBe('1 of 2 comments contain "a \\"b".');
  });
});

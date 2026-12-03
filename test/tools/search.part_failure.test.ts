// search: a search request or hydrate the forum fails after the first round, or one hit's part of any hydrate, keeps the hits already read; the
// page says which part failed (a Partial line) and its cursor reads that part again (S5a-1). A refusal at the 40 s mark of a
// later round's hydrate stops the page the same way, without the Partial line.
import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";
import { searchEntry } from "../support/builders";
import { printedCursor } from "../support/requests";

const FAMS = ["posts", "comments", "joins", "users", "tags", "sequences", "search"] as const;
const CURSOR_LINE = /^More available: call search with cursor "c_[A-Za-z0-9_-]{22}" \(next: hits 2–\d+\)\.$/;

describe("search: a later part failing", () => {
  it("a round-2 hydrate refused at the 40 s mark stops the page with round 1's hits and a cursor that reads round 2", async () => {
    const h = createHarness({ families: FAMS });
    h.forum.inject({ endpoint: "search", when: (b) => b.includes('"page":1'), delayMs: 41_000 });
    const out = await h.call("search", { phrases: ["inner alignment"], limit: 3 });
    expect(out.isError).toBe(false);
    expect(out.text).toContain("post_id uMQ3cqWDPHhjtiesc");
    expect(out.text).not.toContain("innerAlignPost001");
    expect(out.text.split("\n").at(-1)).toMatch(/^Stopped early \(time limit\); call search with cursor "c_[A-Za-z0-9_-]{22}" to continue\.$/);
    expect(out.text).not.toContain("fewer than limit");
    const next = await h.call("search", { cursor: printedCursor(out.text) });
    expect(next.text).toContain("innerAlignPost001");
    expect(next.text).not.toContain("post_id uMQ3cqWDPHhjtiesc");
  });

  it("a round-2 hydrate the forum fails keeps round 1's hits, says so, and its cursor reads round 2", async () => {
    const h = createHarness({ families: FAMS });
    h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("innerAlignPost001"), status: 500, times: 2 });
    const out = await h.call("search", { phrases: ["inner alignment"], limit: 3 });
    expect(out.isError).toBe(false);
    expect(out.text).toContain("post_id uMQ3cqWDPHhjtiesc");
    expect(out.text).not.toContain("innerAlignPost001");
    expect(out.text).toMatch(/^Partial: hits after 1 unavailable \(forum_error: /m);
    expect(out.text).not.toContain("fewer than limit");
    expect(out.text.split("\n").at(-1)).toMatch(CURSOR_LINE);
    const next = await h.call("search", { cursor: printedCursor(out.text) });
    expect(next.text).toContain("innerAlignPost001");
    expect(next.text).not.toContain("post_id uMQ3cqWDPHhjtiesc");
    expect(next.text).not.toContain("Partial:");
  });

  it("a round-2 search request the forum fails keeps round 1's hits, says so, and its cursor reads round 2", async () => {
    const h = createHarness({ families: FAMS });
    h.forum.inject({ endpoint: "search", when: (b) => b.includes('"page":1'), status: 500, times: 2 });
    const out = await h.call("search", { phrases: ["inner alignment"], limit: 3 });
    expect(out.isError).toBe(false);
    expect(h.forum.requests.map((r) => r.endpoint)).toEqual(["search", "graphql", "search", "search"]);
    expect(out.text).toContain("post_id uMQ3cqWDPHhjtiesc");
    expect(out.text).not.toContain("innerAlignPost001");
    expect(out.text).toMatch(/^Partial: hits after 1 unavailable \(forum_error: /m);
    expect(out.text).not.toContain("fewer than limit");
    expect(out.text).not.toContain("listed in all");
    expect(out.text.split("\n").at(-1)).toMatch(CURSOR_LINE);
    const next = await h.call("search", { cursor: printedCursor(out.text) });
    expect(next.text).toContain("innerAlignPost001");
    expect(next.text).not.toContain("post_id uMQ3cqWDPHhjtiesc");
    expect(next.text).not.toContain("Partial:");
  });

  it("one tag hit's alias failing in the first round: the hits before it are shown, the page ends there, and the cursor starts at it", async () => {
    const extra = [searchEntry({ index: "tags", query: "superposition", page: 0, hitsPerPage: 10, facetFilters: [] }, {
      hits: [
        { objectID: "56yXXrcxRjrQs6z9R", _id: "56yXXrcxRjrQs6z9R", name: "Interpretability (ML & AI)", description: "Superposition lets a model store more features." },
        { objectID: "compInSupTag00001", _id: "compInSupTag00001", name: "Comp-In-Sup", description: "Computation in superposition." },
        { objectID: "sYm3HiWcfZvrGu3ui", _id: "sYm3HiWcfZvrGu3ui", name: "AI", description: "Superposition and more." },
      ],
      nbHits: 3,
    }, "S5a"), { source: "S5a", match: { root: "tag", id: "compInSupTag00001" }, error: { message: "Internal server error" } }];
    const h = createHarness({ families: FAMS, extra: extra as never });
    const out = await h.call("search", { kind: "tag", query: "superposition" });
    expect(out.isError).toBe(false);
    expect(out.text).toContain("tag_id 56yXXrcxRjrQs6z9R");
    expect(out.text).not.toContain("compInSupTag00001");
    expect(out.text).not.toContain("sYm3HiWcfZvrGu3ui");
    expect(out.text).toContain("Partial: hits after 1 unavailable (forum_error: The forum returned an error while reading the search hits (Internal server error)");
    expect(out.text.split("\n").at(-1)).toMatch(CURSOR_LINE);
    // The cursor reads the failed hit again (still failing here): nothing is skipped, and no hit is shown twice.
    const next = await h.call("search", { cursor: printedCursor(out.text) });
    const hydrate = JSON.parse(h.forum.requests.at(-1)!.body).query as string;
    expect(hydrate).toContain("compInSupTag00001");
    expect(next.text).not.toContain("56yXXrcxRjrQs6z9R");
    expect(next.text).toContain("Partial: hits after 1 unavailable");
  });
});

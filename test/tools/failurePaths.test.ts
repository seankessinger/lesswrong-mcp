import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";
import { smallAgiRuinForest } from "../support/builders";

// What the caller sees when one forum request of these tools fails or stops.
const POST_FAMS = ["posts", "comments", "sequences", "users", "tags"] as const;
const HIST_FAMS = ["posts", "comments", "tags", "revisions", "users"] as const;
const STOPPED = (tool: string): RegExp => new RegExp(`Stopped early \\(time limit\\); call ${tool} with cursor "c_[A-Za-z0-9_-]{22}" to continue\\.$`);
const cursorOf = (t: string): string => /cursor "(c_[A-Za-z0-9_-]{22})"/.exec(t)![1]!;

describe("get_post failure paths", () => {
  it("request 2 failing whole (500 after its retry) is a Partial line for the part asked; the post stays", async () => {
    const h = createHarness({ families: POST_FAMS });
    h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("ch: chapters"), status: 500, times: 2 });
    const out = await h.call("get_post", { post: "pwLastPost0000001", include_body: false });
    expect(out.isError).toBe(false);
    expect(out.text).toContain('Canonical sequence: "Predictably Wrong" (sequence_id 5g5TkQTe9rmPS5vvM)\n');
    expect(out.text).toContain("Partial: canonical sequence unavailable (forum_error: The forum returned an error while reading the post's reviews, turns and sequence (HTTP 500). Try again later).");
    expect(out.text.split("\n").at(-1)).toBe("End of results.");
  });
  it("request 2 rate-limited past the in-call retry is a Partial line with rate_limited", async () => {
    const h = createHarness({ families: POST_FAMS });
    h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("ch: chapters"), status: 429, headers: { "retry-after": "120" } });
    const out = await h.call("get_post", { post: "pwLastPost0000001", include_body: false });
    expect(out.isError).toBe(false);
    expect(out.text).toMatch(/^Partial: canonical sequence unavailable \(rate_limited: The forum is limiting requests \(HTTP 429\)\./m);
  });
  it("the collections listing alias failing when the boundary neighbour needs it is a Partial line; the inner neighbour stays", async () => {
    const h = createHarness({ families: POST_FAMS, extra: [{ source: "test", match: { root: "collections", view: "default" }, error: { message: "Something went wrong" } } as never] });
    const out = await h.call("get_post", { post: "pwLastPost0000001", include_body: false });
    expect(out.text).toContain('Canonical sequence: "Predictably Wrong" (sequence_id 5g5TkQTe9rmPS5vvM) · previous: "Preface" (post_id pwFirstPost000001, LW only)\n');
    expect(out.text).toContain("Partial: neighbouring sequence unavailable (forum_error: Something went wrong).");
  });
  it("request 3 answered 503 with a long Retry-After is a Partial line", async () => {
    const h = createHarness({ families: POST_FAMS });
    h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("SequenceChapters") && !b.includes("ch: chapters"), status: 503, headers: { "retry-after": "300" } });
    const out = await h.call("get_post", { post: "pwLastPost0000001", include_body: false });
    expect(out.isError).toBe(false);
    expect(out.text).toMatch(/^Partial: neighbouring sequence unavailable \(rate_limited: The forum is unavailable or limiting requests \(HTTP 503\)\./m);
  });
});

describe("get_tag failure paths", () => {
  it("request 2 rate-limited: one Partial line per part asked, the page and its text kept", async () => {
    const h = createHarness({ families: ["tags", "lists", "joins", "posts", "users"] });
    h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("Required"), status: 429, headers: { "retry-after": "120" } });
    const out = await h.call("get_tag", { tag: "bayes-rule" });
    expect(out.isError).toBe(false);
    const partials = out.text.split("\n").filter((l) => l.startsWith("Partial: "));
    expect(partials.map((l) => l.slice(0, l.indexOf(" unavailable")))).toEqual(["Partial: tagged posts", "Partial: discussion count", "Partial: related Arbital pages"]);
    expect(partials.every((l) => l.includes("(rate_limited: "))).toBe(true);
    expect(out.text).toContain("Bayes' rule relates conditional probabilities.");
  });
});

describe("get_history failure paths", () => {
  it("revision mode: a list read past the 40 s mark stops before the text request, and the cursor shows the text", async () => {
    const h = createHarness({ families: HIST_FAMS });
    h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("revisionsOnDocument"), delayMs: 41_000 });
    const out = await h.call("get_history", { post: "zHhGa3iQBQcdSifFL", revision: "original" });
    expect(out.isError).toBe(false);
    expect(out.text).toMatch(STOPPED("get_history"));
    const next = await h.call("get_history", { cursor: cursorOf(out.text) });
    expect(next.text).toContain("Lean4 is a proof assistant.");
    expect(next.text.split("\n").at(-1)).toBe("End of results.");
  });
  it("diff mode: the same stop before the two texts", async () => {
    const h = createHarness({ families: HIST_FAMS });
    h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("revisionsOnDocument"), delayMs: 41_000 });
    const out = await h.call("get_history", { post: "zHhGa3iQBQcdSifFL", revision: "original", compare_to: "current" });
    expect(out.text).toMatch(STOPPED("get_history"));
  });
  it("a version-list page answered 503 is the call's rate_limited error", async () => {
    const h = createHarness({ families: HIST_FAMS });
    h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("revisionsOnDocument"), status: 503, headers: { "retry-after": "120" } });
    expect((await h.call("get_history", { post: "zHhGa3iQBQcdSifFL" })).text).toMatch(/^Error \(rate_limited\): The forum is unavailable or limiting requests \(HTTP 503\)\./);
  });
  it("user mode: a resolution past the 40 s mark stops before the wiki edits, and the cursor lists them", async () => {
    const h = createHarness({ families: HIST_FAMS });
    h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("GetUserBySlug"), delayMs: 41_000 });
    const out = await h.call("get_history", { user: "eliezer_yudkowsky" });
    expect(out.isError).toBe(false);
    expect(out.text).toMatch(STOPPED("get_history"));
    const next = await h.call("get_history", { cursor: cursorOf(out.text) });
    expect(next.text).toContain("Position: items 1–4 of 4");
  });
  it("user mode: the wiki-edit set failing is the call's forum_error, named by what it was reading", async () => {
    const h = createHarness({ families: HIST_FAMS });
    h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("revisionsByUser"), status: 500, times: 2 });
    expect((await h.call("get_history", { user: "eliezer_yudkowsky" })).text)
      .toBe("Error (forum_error): The forum returned an error while reading the wiki edits (HTTP 500). Try again later.");
  });
});

describe("mandatory later requests failing", () => {
  it("list_sequences: the hydrate failing is the call's forum_error", async () => {
    const h = createHarness();
    h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("SEQ_CARD") || b.includes("sequenceIds"), status: 500, times: 2 });
    expect((await h.call("list_sequences", { limit: 5 })).text)
      .toBe("Error (forum_error): The forum returned an error while reading the sequences shown (HTTP 500). Try again later.");
  });
  it("get_comments: phase B rate-limited is the call's rate_limited error", async () => {
    const h = createHarness({ families: ["posts", "comments", "joins", "users", "tags"], extra: smallAgiRuinForest() });
    h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("commentIds"), status: 429, headers: { "retry-after": "120" } });
    expect((await h.call("get_comments", { post: "uMQ3cqWDPHhjtiesc" })).text).toMatch(/^Error \(rate_limited\): /);
  });
  it("get_sequence: request 2 that cannot start after the 40 s mark is the timeout error", async () => {
    const h = createHarness();
    h.forum.inject({ endpoint: "graphql", delayMs: 41_000 });
    expect((await h.call("get_sequence", { sequence: "5g5TkQTe9rmPS5vvM" })).text).toMatch(/^Error \(timeout\): get_sequence ran out of time before its next forum request could go out/);
  });
  it("list_tags: a grouping still 429 after the in-call retries is rate_limited", async () => {
    const h = createHarness();
    h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("TagsByCoreTagId"), status: 429, headers: { "retry-after": "5" }, times: 3 });
    expect((await h.call("list_tags", { tag: "ai" })).text).toMatch(/^Error \(rate_limited\): The forum is limiting requests \(HTTP 429\)\./);
  });
  it("get_reactions: the naming request answered 503 is the call's error", async () => {
    const h = createHarness();
    h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("userIds"), status: 503, headers: { "retry-after": "120" } });
    expect((await h.call("get_reactions", { comment: "reactsCmnt0000001" })).text).toMatch(/^Error \(rate_limited\): /);
  });
});

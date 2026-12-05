// test/tools/people_full.test.ts — people always print in full (spec §4): every mention of a person, on every page and in every
// item, is the name with its labelled id, as the first mention prints it. Name-once (a short quoted name after an earlier
// labelled form) is for tags only (titles: titles_full.test.ts). Regression for the 1.1.0 review's "Important 1": a look-alike display
// name (a Cyrillic letter, a zero-width space) between a person's full form and their short form captured the short form.
import { describe, expect, it } from "vitest";
import { createHarness, expectClean } from "../support/harness";
import { gqlEntry, rawCommentList, rawCommentRef, rawPostFull, rawPostRef, rawUserRef, smallAgiRuinForest } from "../support/builders";

const ALICE = rawUserRef({ _id: "aliceUser00000001", slug: "alice", displayName: "Alice", deleted: false, deleteContent: false });
const BOB = rawUserRef({ _id: "bobUser0000000001", slug: "bob", displayName: "Bob", deleted: false, deleteContent: false });
const ALICE_FULL = '"Alice" (user_slug alice)';

describe("list_comments: a person repeated in list-form comments prints in full every time", () => {
  const POST = "uMQ3cqWDPHhjtiesc";
  const mk = (i: number, user: ReturnType<typeof rawUserRef>) => rawCommentList({
    _id: `PeopleFull${String(i).padStart(7, "0")}`, postedAt: `2024-03-1${9 - i}T00:00:00.000Z`, baseScore: 10,
    userId: user._id, user, post: { ...rawPostRef({ _id: POST }), debate: false }, postId: POST,
    contents: { markdown: `Comment ${i}.`, wordCount: 2 } as never,
  });
  const isNew = (b: string) => b.includes("allRecentComments") && b.includes("new");
  async function page(middle: ReturnType<typeof rawUserRef>): Promise<string> {
    const h = createHarness({ families: ["users", "posts", "comments", "lists", "joins"] });
    h.forum.inject({ endpoint: "graphql", when: isNew, times: 1, body: JSON.stringify({ data: { l: { results: [mk(1, ALICE), mk(2, middle), mk(3, ALICE)] } } }) });
    const out = (await h.call("list_comments", { date_from: "2024-03-01", date_to: "2024-03-31", limit: 3 })).text;
    expectClean(h);
    return out;
  }
  const headerOf = (out: string, i: number): string => out.split("\n").find((l) => l.startsWith("▶ ") && l.includes(`comment_id PeopleFull${String(i).padStart(7, "0")}`))!;

  for (const [what, name] of [["a Cyrillic с", "Aliсe"], ["a zero-width space", "Alice​"]] as const) {
    it(`probe 3, ${what}: c1 by Alice, c2 by a look-alike (mallory), c3 by Alice prints Alice's full labelled form`, async () => {
      const mallory = rawUserRef({ _id: "malloryUser000001", slug: "mallory", displayName: name, deleted: false, deleteContent: false });
      const out = await page(mallory);
      expect(headerOf(out, 1)).toContain(`▶ ${ALICE_FULL} · `);
      expect(headerOf(out, 2)).toContain("(user_slug mallory)");
      expect(headerOf(out, 3)).toContain(`▶ ${ALICE_FULL} · `);
    });
  }

  it("with no look-alike between them: c3 by Alice still prints in full", async () => {
    const out = await page(BOB);
    expect(headerOf(out, 3)).toContain(`▶ ${ALICE_FULL} · `);
    expect(headerOf(out, 2)).toContain('▶ "Bob" (user_slug bob) · ');
  });
});

describe("get_comments: a person repeated in a discussion prints in full every time", () => {
  it("T1.1.1 by Paul, after T1 by Paul, names him with his label", async () => {
    const h = createHarness({ families: ["posts", "comments", "joins", "users", "tags"], extra: smallAgiRuinForest() });
    const page = (await h.call("get_comments", { post: "uMQ3cqWDPHhjtiesc" })).text;
    expect(page).toMatch(/^▶ T1 · "paulfchristiano" \(user_slug paulfchristiano\) · /m);
    expect(page).toMatch(/^▶ T1\.1\.1 · "paulfchristiano" \(user_slug paulfchristiano\) · 2022-06-21 09:00Z · /m);
    // Ann wrote T2 and T3.1: both full.
    expect(page).toMatch(/^▶ T3\.1 · "Ann" \(user_slug /m);
    expectClean(h);
  });
});

describe("get_post: a person repeated in debate turns prints in full every time", () => {
  it("turns 1 and 3 by Alice, turn 2 by Bob: each turn names its author with the label", async () => {
    const id = "peopleFullDebate1";
    const turn = (n: number, user: ReturnType<typeof rawUserRef>) => ({
      ...rawCommentRef({ _id: `peopleFullTurn${String(n).padStart(3, "0")}`, postId: id, af: false, debateResponse: true, postedAt: `2023-09-0${n}T14:00:00.000Z`, userId: user._id, user }),
      contents: { markdown: `Turn ${n}.` },
    });
    const h = createHarness({ families: ["posts", "comments", "sequences", "users", "tags"], extra: [
      gqlEntry({ root: "post", id }, { result: rawPostFull({ _id: id, title: "A Made-Up Debate", slug: "a-made-up-debate", debate: true }) }, "test"),
      gqlEntry({ root: "comments", view: "debateResponses", terms: { postId: id } }, { results: [turn(1, ALICE), turn(2, BOB), turn(3, ALICE)] }, "test"),
    ] });
    const out = (await h.call("get_post", { post: id })).text;
    const turns = out.split("\n").filter((l) => l.startsWith("▶ turn "));
    expect(turns).toHaveLength(3);
    expect(turns[0]).toContain(`▶ turn 1 · ${ALICE_FULL} · `);
    expect(turns[1]).toContain('▶ turn 2 · "Bob" (user_slug bob) · ');
    expect(turns[2]).toContain(`▶ turn 3 · ${ALICE_FULL} · `);
    expectClean(h);
  });
});

describe("the Request line's post echo and the debate-turn flag label the person", () => {
  it("get_comments: the Request line names the post's author with their label", async () => {
    const h = createHarness({ families: ["posts", "comments", "joins", "users", "tags"], extra: smallAgiRuinForest() });
    const page = (await h.call("get_comments", { post: "uMQ3cqWDPHhjtiesc" })).text;
    expect(page).toMatch(/^Request: post → "AGI Ruin: A List of Lethalities" \(post_id uMQ3cqWDPHhjtiesc\) by "Eliezer Yudkowsky" \(user_slug [^)]+\) · /m);
    expectClean(h);
  });
  it("get_history: a post whose author is hidden keeps its wording and gains no id", async () => {
    const h = createHarness({ families: ["posts", "comments", "tags", "revisions", "users"] });
    const page = (await h.call("get_history", { post: "AnonPostHistory01" })).text;
    const request = page.split("\n").find((l) => l.startsWith("Request: "))!;
    expect(request).toContain("(post_id AnonPostHistory01) by author not publicly visible · ");
    expect(request).not.toMatch(/user_slug|user_id/);
  });
});

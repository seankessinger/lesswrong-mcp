// test/tools/get_comments.names.test.ts — names once per page in a discussion (spec §4), and the thread header that drops
// what its root line repeats (spec §5). Item 0 of every page prints full forms; later items shorten a person an earlier whole
// item printed in full; a resumed thread's `header` keeps its full form; the trailing outline shortens only names that items
// shown whole introduced.
import { describe, expect, it } from "vitest";
import { GOLDEN } from "../support/goldenCases";
import { createHarness, expectClean } from "../support/harness";
import { checkNamesOnce } from "../support/namesOnce";
import { forestEntries, gqlEntry, rawCommentTree, rawUserRef, smallAgiRuinForest } from "../support/builders";
import type { FixtureEntry } from "../support/fixtures";

const FAMS = ["posts", "comments", "joins", "users", "tags"] as const;
const H = (extra: FixtureEntry[] = smallAgiRuinForest()) => createHarness({ families: FAMS, extra });
const AGI = "uMQ3cqWDPHhjtiesc";
const GLM = "R5g8YT25G9DXJJ48n";
const cursorOf = (text: string) => /cursor "(c_[A-Za-z0-9_-]{22})"/.exec(text)?.[1];

/** The Request line's post echo names the post's author without an id (it introduces the post only); it is set aside. */
const failures = (page: string): string[] =>
  checkNamesOnce(page.replace(/^(Request: .*?\(post_id [A-Za-z0-9]+\)) by "(?:[^"\\\n]|\\.)*"/m, "$1"));

async function walk(h: ReturnType<typeof H>, args: Record<string, unknown>): Promise<string[]> {
  const size = args.max_tokens === undefined ? {} : { max_tokens: args.max_tokens };
  const pages = [(await h.call("get_comments", args)).text];
  for (let c = cursorOf(pages[0]!); c && pages.length < 60; c = cursorOf(pages.at(-1)!)) pages.push((await h.call("get_comments", { cursor: c, ...size })).text);
  return pages;
}

/** The outline lines of a page (after `Other threads (…):`). */
function outlineOf(page: string): string[] {
  const lines = page.split("\n");
  const at = lines.findIndex((l) => l.startsWith("Other threads ("));
  return at < 0 ? [] : lines.slice(at + 1).filter((l) => /^[TA]\d+ · /.test(l));
}

/** The names a page's `▶` comment headers print in full, from the items shown whole (a cut item, the page's only one, left out). */
function wholeItemFullNames(page: string): Set<string> {
  if (page.includes("[… continues")) return new Set();
  const names = new Set<string>();
  for (const l of page.split("\n")) {
    if (!l.startsWith("▶ ")) continue;
    const m = /"((?:[^"\\\n]|\\.)*)" \((?:user_slug|user_id) /.exec(l);
    if (m) names.add(m[1]!);
  }
  return names;
}

describe("get_comments: names once per page", () => {
  it("get_comments top: T1 names its author in full, T1.1.1 by name only; the thread header drops what its root line repeats", async () => {
    const h = H();
    const page = (await h.call("get_comments", { post: AGI })).text;
    expect(page).toMatch(/^▶ T1 · "paulfchristiano" \(user_slug paulfchristiano\) · /m);
    expect(page).toMatch(/^▶ T1\.1\.1 · "paulfchristiano" · 2022-06-21 09:00Z · /m);
    expect(page.split("\n")).toContain("## T1 · 3 comments · 2 people · newest 2022-06-21");
    expect(page.split("\n")).toContain("## T3 · 2 comments · 2 people · contested 3 · newest 2022-06-08");
    // T3.1's Ann was introduced by T2's whole item.
    expect(page).toMatch(/^▶ T3\.1 · "Ann" · /m);
    expect(failures(page)).toEqual([]);
    expectClean(h);
  });

  it("a thread resumed mid-thread keeps the full header as the cut comment's header", async () => {
    const body = Array.from({ length: 1700 }, (_, i) => `Sentence number ${i} is here.`).join(" ") + " Final sentence.";
    const author = rawUserRef({ _id: "hugeAuthor0000001", slug: "huge-author", displayName: "Huge Author" });
    const h = H(forestEntries({ post: GLM }, [rawCommentTree({
      _id: "glmHugeCmnt000001", postId: GLM, userId: author._id, user: author, baseScore: 40, voteCount: 9, extendedScore: null, contents: { wordCount: 8500, markdown: body },
    })]));
    const p1 = (await h.call("get_comments", { post: GLM, max_tokens: 8000 })).text;
    expect(p1.split("\n")).toContain("## T1 · 1 comment · 1 person · newest 2022-06-19");
    const p2 = (await h.call("get_comments", { cursor: cursorOf(p1)!, max_tokens: 15000 })).text;
    expect(p2.split("\n")).toContain('## T1 · root by "Huge Author" (user_slug huge-author) · comment_id glmHugeCmnt000001 · karma 40 · AF karma 5 · 1 comment · 1 person · newest 2022-06-19 (continued)');
    expect(failures(p2)).toEqual([]);
    expectClean(h);
  });

  it("the trailing outline names a person short only when an item shown whole printed them in full", async () => {
    const c = GOLDEN.find((g) => g.name === "get_comments many signals 5000")!;
    let shortSeen = 0;
    for (const max of [2000, 3000, 5000]) {
      const h = createHarness({ families: c.families, extra: c.extra?.() });
      const page = (await h.call("get_comments", { ...c.args, max_tokens: max })).text;
      const whole = wholeItemFullNames(page);
      for (const line of outlineOf(page)) {
        const m = /^[TA][\d.]+ · "((?:[^"\\\n]|\\.)*)"( \(user_slug )?/.exec(line);
        if (m === null || m[2] !== undefined) continue;
        shortSeen += 1;
        expect(whole.has(m[1]!), `${max}: ${line}`).toBe(true);
      }
      expectClean(h);
    }
    expect(shortSeen).toBeGreaterThan(0);
  });

  it("an item cut to a slice introduces nothing: the outline names its author in full", async () => {
    const author = rawUserRef({ _id: "hugeAuthor0000001", slug: "huge-author", displayName: "Huge Author" });
    const body = Array.from({ length: 1700 }, (_, i) => `Sentence number ${i} is here.`).join(" ");
    const rows = [
      rawCommentTree({ _id: "glmHugeCmnt000001", postId: GLM, userId: author._id, user: author, baseScore: 40, voteCount: 9, extendedScore: null, contents: { wordCount: 8500, markdown: body } }),
      rawCommentTree({ _id: "glmSmallCmnt00001", postId: GLM, userId: author._id, user: author, baseScore: 5, voteCount: 2, extendedScore: null, contents: { wordCount: 3, markdown: "A small one." } }),
    ];
    const h = H(forestEntries({ post: GLM }, rows));
    const page = (await h.call("get_comments", { post: GLM, max_tokens: 3000 })).text;
    expect(page).toContain("[… continues");
    expect(outlineOf(page)).toEqual([expect.stringMatching(/^T2 · "Huge Author" \(user_slug huge-author\) · comment_id glmSmallCmnt00001 · /)]);
    expectClean(h);
  });

  it("the outline does not count the Request line's names: a person the items name only short prints in full there", async () => {
    const u = rawUserRef({ _id: "outlineUser000001", slug: "outline-user", displayName: "Outline User" });
    const w = rawUserRef({ _id: "otherWriter000001", slug: "other-writer", displayName: "Other Writer" });
    const row = (id: string, who: typeof u, score: number, day: number, parent?: string) => rawCommentTree({
      _id: id, postId: GLM, userId: who._id, user: who, baseScore: score, voteCount: 3, extendedScore: null, af: false,
      postedAt: `2025-01-0${day}T00:00:00.000Z`, ...(parent !== undefined && { parentCommentId: parent, topLevelCommentId: parent }),
      contents: { wordCount: 3, markdown: `Comment ${id}.` },
    });
    const rows = [row("outRootOther00001", w, 50, 1), row("outReplyUser00001", u, 5, 2, "outRootOther00001"), row("outRootUser000001", u, 20, 3), row("outRootUser000002", u, 10, 4)];
    const lookup = gqlEntry({ root: "GetUserBySlug", args: { slug: "outline-user" } }, { ...u, karma: 100 }, "test");
    const h = H([lookup, ...forestEntries({ post: GLM }, rows)]);
    const page = (await h.call("get_comments", { post: GLM, user: "outline-user", limit: 1 })).text;
    // Item 1 names the person short: the Request line labels them.
    expect(page).toMatch(/^▶ ★ T1\.1 · "Outline User" · /m);
    expect(outlineOf(page)).toEqual([
      expect.stringMatching(/^T2 · "Outline User" \(user_slug outline-user\) · comment_id outRootUser000001 · /),
      expect.stringMatching(/^T3 · "Outline User" \(user_slug outline-user\) · comment_id outRootUser000002 · /),
    ]);
    expect(failures(page)).toEqual([]);
    expectClean(h);
  });

  it("Review Focus 2: every page of the many-signals discussion, at 2,000, 3,000 and 5,000 tokens, names each person in full first", async () => {
    const c = GOLDEN.find((g) => g.name === "get_comments many signals 5000")!;
    for (const max of [2000, 3000, 5000]) {
      const h = createHarness({ families: c.families, extra: c.extra?.() });
      const pages = await walk(h, { ...c.args, max_tokens: max });
      expect(pages.length).toBeGreaterThan(1);
      for (const page of pages) expect(failures(page), `${max}\n${page}`).toEqual([]);
      expectClean(h);
    }
  });

  it("every golden get_comments page names each person in full first", async () => {
    for (const c of GOLDEN.filter((g) => g.tool === "get_comments")) {
      const h = createHarness({ families: c.families, extra: c.extra?.() });
      const first = await h.call("get_comments", c.args);
      const pages = [first.text];
      const m = c.follow ? cursorOf(first.text) : undefined;
      if (m !== undefined) pages.push((await h.call("get_comments", { cursor: m, ...(c.args.max_tokens === undefined ? {} : { max_tokens: c.args.max_tokens }) })).text);
      for (const page of pages) expect(failures(page), `${c.name}\n${page}`).toEqual([]);
    }
  });

  it("a page of matching comments names each person in full first and shortens later mentions", async () => {
    const h = H();
    const page = (await h.call("get_comments", { post: AGI, match: "reply" })).text;
    expect(failures(page)).toEqual([]);
    expectClean(h);
  });
});

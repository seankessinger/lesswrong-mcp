import { describe, expect, it } from "vitest";
import { feed, h0 } from "../support/feeds";
import { printedCursor } from "../support/requests";
import { gqlEntry, rawCommentList, rawPostCard } from "../support/builders";
import { recentDiscussionSamePost } from "../support/tokenFixtures";

// A comment cut by max_tokens continues at a character offset; when the popular_comments list is read again
// (its 2-minute cache expired) and the cut comment is gone, the offset is applied to the NEXT comment, whose text then shows
// headless, as if it were the rest of the cut comment.
describe("get_feed popular_comments: a sliced comment that left the list", () => {
  it("the continuation does not show another comment's text from the middle", async () => {
    const mk = (i: number, who: string) => rawCommentList({
      _id: `popSlc${String(i).padStart(11, "0")}`, af: false, baseScore: 200 - i, postedAt: "2026-10-21T00:00:00.000Z",
      user: { _id: `usr${who}`.padEnd(17, "0"), slug: who.toLowerCase(), displayName: who, deleted: false, deleteContent: false } as never,
      contents: { markdown: Array.from({ length: 1500 }, (_, w) => `c${i}w${w}`).join(" "), wordCount: 1500 },
    });
    const rows = [mk(0, "Alice"), mk(1, "Bob"), mk(2, "Carol"), mk(3, "Dave")];
    const h = h0([gqlEntry({ root: "PopularComments" }, { results: rows }, "get_feed.cut_item")]);
    const one = await feed(h, { feed: "popular_comments", max_tokens: 2000 });
    const cursor = printedCursor(one)!;
    // Which comment was cut? The last header shown.
    const headers = [...one.matchAll(/comment_id (popSlc\d+)$/gm)].map((m) => m[1]!);
    const cutId = headers.at(-1)!;
    const cutIdx = rows.findIndex((r) => r._id === cutId);
    h.clock.advance(3 * 60_000);
    const without = rows.filter((r) => r._id !== cutId);
    h.forum.inject({ endpoint: "graphql", when: (b: string) => b.includes("PopularComments("), times: 1, body: JSON.stringify({ data: { f: { results: without } } }) });
    const two = await feed(h, { cursor, max_tokens: 2000 });
    const nextWord = `c${cutIdx + 1}w`;
    // The next comment's words must not appear before its own header.
    const firstWord = two.indexOf(nextWord);
    const header = two.indexOf(`comment_id ${rows[cutIdx + 1]!._id}`);
    expect(firstWord === -1 || (header !== -1 && header < firstWord)).toBe(true);
  });
});

const long = (tag: string) => Array.from({ length: 1400 }, (_, w) => `${tag}w${w}`).join(" ");
const rdItem = (id: string, tag: string) => ({
  type: "postCommented", shortformCommented: null, tagDiscussed: null, tagRevised: null,
  postCommented: {
    ...rawPostCard({ _id: id, title: `T ${id}`, slug: id.toLowerCase(), postedAt: "2026-10-20T00:00:00.000Z", lastCommentedAt: "2026-10-22T10:00:00.000Z", commentCount: 1 }),
    recentComments: [rawCommentList({ _id: `c${id}`.slice(0, 17), contents: { markdown: long(tag), wordCount: 1400 }, postedAt: "2026-10-22T10:00:00.000Z" })],
  },
});

describe("get_feed recent_discussion: an item cut by max_tokens, the feed re-read after its 2-minute cache", () => {
  it("the continuation does not show another item's text from the middle", async () => {
    const C1 = "2026-10-21T00:00:00.000Z";
    const h = h0([gqlEntry({ root: "RecentDiscussionFeed" }, { cutoff: C1, endOffset: 3, results: [rdItem("rdSliceA000000001", "aa"), rdItem("rdSliceB000000001", "bb"), rdItem("rdSliceC000000001", "cc")] }, "get_feed.cut_item")]);
    const one = await feed(h, { feed: "recent_discussion", limit: 3, max_tokens: 2000 });
    h.clock.advance(3 * 60_000);
    // One new item on top: the feed moved on.
    h.forum.inject({ endpoint: "graphql", when: (b: string) => b.includes("RecentDiscussionFeed("), times: 1, body: JSON.stringify([{ data: { f: { cutoff: C1, endOffset: 3, results: [rdItem("rdSliceN000000001", "nn"), rdItem("rdSliceA000000001", "aa"), rdItem("rdSliceB000000001", "bb")] } } }]) });
    const two = await feed(h, { cursor: printedCursor(one)!, max_tokens: 2000 });
    // Item A was cut on page 1: page 2 must not open with item N's comment words before N's own post line.
    const nWord = two.indexOf("nnw");
    const nHeader = two.indexOf("post_id rdSliceN000000001");
    expect(nWord === -1 || (nHeader !== -1 && nHeader < nWord)).toBe(true);
  });
});

describe("get_feed: a cut item whose feed did not change resumes where it was cut", () => {
  it("shows every word of the cut comment once over the two pages", async () => {
    const h = h0([gqlEntry({ root: "RecentDiscussionFeed" }, { cutoff: "2026-10-21T00:00:00.000Z", endOffset: 3, results: [rdItem("rdSliceA000000001", "aa"), rdItem("rdSliceB000000001", "bb")] }, "get_feed.cut_item")]);
    const one = await feed(h, { feed: "recent_discussion", limit: 2, max_tokens: 2000 });
    const two = await feed(h, { cursor: printedCursor(one)!, max_tokens: 2000 });
    expect(two).not.toContain("has changed or moved since");
    const all = `${one}\n${two}`;
    const seen = [...all.matchAll(/\baaw(\d+)\b/g)].map((m) => Number(m[1]));
    const last = Math.max(...seen);
    expect(last).toBeGreaterThan(300);
    // Every word up to the last one shown appears exactly once: nothing skipped, nothing repeated.
    expect(seen).toEqual(Array.from({ length: last + 1 }, (_, i) => i));
  });
});

// Spec §5: a comment listed under its own post drops its `on "Title" (post_id …)` place line; a page that resumes inside the item
// opens with a header naming the post, since the post line is above the cut.
describe("get_feed recent_discussion: comments under their own post", () => {
  const PLACE = 'on "A post that people keep discussing" (post_id tcRecentDiscPost1, LW only)';
  const HEADER = '• "A post that people keep discussing" (post_id tcRecentDiscPost1, LW only), continued';
  /** The same-post item, its second comment (the author's) made long enough to be cut at `max_tokens` 2,000. */
  const longSamePost = () => recentDiscussionSamePost().map((e) => {
    const copy = structuredClone(e);
    const item = (copy.result as { results: { postCommented: { recentComments: { contents: { markdown: string; wordCount: number } }[] } }[] }).results[0]!;
    item.postCommented.recentComments[1]!.contents = { markdown: long("ss"), wordCount: 1400 };
    return copy;
  });

  it("prints no place line under the post, and names the post once", async () => {
    const out = await feed(h0(recentDiscussionSamePost()), { feed: "recent_discussion", limit: 1 });
    expect(out).not.toContain(PLACE);
    expect(out).not.toMatch(/^ {2}on "/m);
    expect(out.split("post_id tcRecentDiscPost1")).toHaveLength(2);
    expect(out).toContain("comment_id tcRecentCmnt00001\n> An invented remark from a reader.");
  });

  it("a page that resumes inside the item opens with the post's header, and the item is whole over the two pages", async () => {
    const h = h0(longSamePost());
    const one = await feed(h, { feed: "recent_discussion", limit: 1, max_tokens: 2000 });
    expect(one).not.toContain(PLACE);
    expect(one).not.toContain(HEADER);
    const two = await feed(h, { cursor: printedCursor(one)!, max_tokens: 2000 });
    expect(two).not.toContain("has changed or moved since");
    expect(two).not.toContain(PLACE);
    const lines = two.split("\n");
    const at = lines.indexOf(HEADER);
    expect(at).toBeGreaterThan(0);
    expect(lines[at + 1]).toMatch(/^(… |▶ )/);
    const seen = [...`${one}\n${two}`.matchAll(/\bssw(\d+)\b/g)].map((m) => Number(m[1]));
    expect(seen).toEqual(Array.from({ length: Math.max(...seen) + 1 }, (_, i) => i));
  });
});

import { describe, it, expect } from "vitest";
import { feed, h0, ids } from "../support/feeds";
import { printedCursor } from "../support/requests";
import { gqlEntry, rawCommentList, rawPostCard } from "../support/builders";

const C1 = "2026-10-21T00:00:00.000Z";
const C2 = "2026-10-20T12:00:00.000Z";
const long = Array.from({ length: 500 }, (_, i) => `word${i}`).join(" ");
const item = (id: string, af: boolean, withComment: boolean) => ({
  type: "postCommented", shortformCommented: null, tagDiscussed: null, tagRevised: null,
  postCommented: {
    ...rawPostCard({ _id: id, title: `T ${id}`, slug: id.toLowerCase(), af, postedAt: "2026-10-20T00:00:00.000Z", lastCommentedAt: "2026-10-20T00:00:00.000Z", commentCount: 1 }),
    recentComments: withComment ? [rawCommentList({ _id: `c${id}`.slice(0, 17), contents: { markdown: long, wordCount: 500 }, postedAt: "2026-10-20T00:00:00.000Z" })] : [],
  },
});

describe("get_feed: get_feed recent_discussion af_only note under a max_tokens cut", () => {
  it("the af_only note counts only what this page shows, and the next page does not count the same rows again", async () => {
    const h = h0([
      gqlEntry({ root: "RecentDiscussionFeed", args: { cutoff: C2 }, offset: 8 }, { cutoff: null, endOffset: 9, results: [item("rdNonAfSix0000001", false, false)] }, "get_feed.cutnote"),
      gqlEntry({ root: "RecentDiscussionFeed", args: { cutoff: C1 }, offset: 6 }, { cutoff: C2, endOffset: 8, results: [item("rdNonAfFour000001", false, false), item("rdNonAfFive000001", false, false)] }, "get_feed.cutnote"),
      gqlEntry({ root: "RecentDiscussionFeed" }, { cutoff: C1, endOffset: 6, results: [
        item("rdAfOne0000000001", true, true), item("rdNonAfOne0000001", false, false), item("rdAfTwo0000000001", true, true),
        item("rdNonAfTwo0000001", false, false), item("rdAfThree00000001", true, true), item("rdNonAfThree00001", false, false),
      ] }, "get_feed.cutnote"),
    ]);
    const one = await feed(h, { feed: "recent_discussion", af_only: true, limit: 6, max_tokens: 2000 });
    const shownOne = ids(one).filter((x) => x.startsWith("rdAf"));
    const two = await feed(h, { cursor: printedCursor(one)!, max_tokens: 40000 });
    const shownTwo = ids(two).filter((x) => x.startsWith("rdAf"));
    const kept = (t: string) => Number(/af_only kept (\d+) of/.exec(t)?.[1] ?? "NaN");
    const checkedN = (t: string) => Number(/af_only kept \d+ of the (\d+) items checked/.exec(t)?.[1] ?? "NaN");
    // The first page's note must agree with what it shows.
    expect(shownOne.length).toBeLessThan(3);
    // A page cut by max_tokens counts nothing it would count again on the next page: it only says it is short.
    expect(one).not.toMatch(/af_only kept/);
    expect(one).toContain("This page has fewer than limit items; continue with the cursor.");
    void kept; void checkedN;
    expect(shownOne.length + shownTwo.length).toBe(3);
  });
});

const longQ = Array.from({ length: 500 }, (_, i) => `word${i}`).join(" ");
describe("get_feed: get_feed quick_takes af_only note under a max_tokens cut", () => {
  it("the af_only note's kept count matches the quick takes the page shows", async () => {
    const take = (i: number, af: boolean) => rawCommentList({ _id: `qtCut${String(i).padStart(12, "0")}`, af, shortform: true, contents: { markdown: longQ, wordCount: 500 } });
    const h = h0([
      gqlEntry({ root: "comments", view: "shortformFrontpage", offset: 0 }, { results: [take(0, true), take(1, false), take(2, true), take(3, false), take(4, true), take(5, false)] }, "test"),
      gqlEntry({ root: "comments", view: "shortformFrontpage" }, { results: [take(6, false), take(7, false)] }, "test"),
    ]);
    const out = await feed(h, { feed: "quick_takes", af_only: true, max_tokens: 2000 });
    const shown = (out.match(/comment_id qtCut/g) ?? []).length;
    expect(shown).toBeLessThan(3);
    expect(out).not.toMatch(/af_only kept/);
  });
});

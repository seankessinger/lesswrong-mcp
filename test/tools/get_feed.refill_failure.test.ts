// get_feed, the offset feeds (frontpage, quick_takes): a refill page the forum fails keeps the items already read, as a later
// page of the cutoff feeds does: a Partial line, no note that says why else the page is short, and a cursor that reads the
// failed page again. The line is printed only when the page shows every item it read.
import { describe, expect, it } from "vitest";
import { SHORT_PAGE_NOTE } from "../../src/render/messages";
import { feed, h0 } from "../support/feeds";
import { gqlTexts, printedCursor } from "../support/requests";
import { gqlEntry, rawCommentList } from "../support/builders";

const MORE = /^More available: call get_feed with cursor "c_[A-Za-z0-9_-]{22}" \(next: items 3–12\)\. Rankings can shift between pages as votes arrive\.$/;

describe("get_feed: an offset feed's refill failing", () => {
  it("quick_takes keeps the items read, says the rest is unavailable, and the cursor reads the failed page again", async () => {
    const h = h0();
    h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("offset: 20"), status: 500, times: 2 });
    const out = await feed(h, { feed: "quick_takes" });
    expect([...out.matchAll(/comment_id ([A-Za-z0-9]{17})$/gm)].map((m) => m[1])).toEqual(["quickTakeEy000001", "quickTakePaul0001"]);
    expect(out).toContain("Partial: quick_takes items after 2 unavailable (forum_error: The forum returned an error while reading the quick_takes feed (HTTP 500). Try again later).");
    expect(out).not.toContain(SHORT_PAGE_NOTE);
    expect(out.split("\n").at(-1)).toMatch(MORE);
    const sent = gqlTexts(h.forum).length;
    const next = await feed(h, { cursor: printedCursor(out)! });
    expect(gqlTexts(h.forum)[sent]).toContain("limit: 20, offset: 20)");
    expect(next).not.toContain("Partial:");
  });

  it("frontpage af_only prints no kept-count note beside the Partial line", async () => {
    const h = h0();
    h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("offset: 100"), status: 500, times: 2 });
    const out = await feed(h, { feed: "frontpage", af_only: true, limit: 3 });
    expect(out).toContain("post_id uMQ3cqWDPHhjtiesc");
    expect(out).toContain("post_id SwYBLQvo8MddDcCwz");
    expect(out).toContain("Partial: frontpage items after 2 unavailable (forum_error: ");
    expect(out).not.toContain("af_only kept");
    expect(out).not.toContain(SHORT_PAGE_NOTE);
    expect(out.split("\n").at(-1)).toMatch(/^More available: call get_feed with cursor "c_[A-Za-z0-9_-]{22}" \(next: items 3–5\)\./);
    const sent = gqlTexts(h.forum).length;
    await feed(h, { cursor: printedCursor(out)! });
    expect(gqlTexts(h.forum)[sent]).toContain("limit: 100, offset: 100)");
  });

  it("the first page failing is still the call's error", async () => {
    const h = h0();
    h.forum.inject({ endpoint: "graphql", status: 500, times: 2 });
    const out = await h.call("get_feed", { feed: "quick_takes" });
    expect(out.isError).toBe(true);
    expect(out.text).toBe("Error (forum_error): The forum returned an error while reading the quick_takes feed (HTTP 500). Try again later.");
  });

  it("the Partial line is printed exactly when the page shows every item it read, whatever max_tokens cuts", async () => {
    const long = (id: string) => rawCommentList({ _id: id, shortform: true, contents: { markdown: "word ".repeat(900), wordCount: 900 } });
    const hidden = Array.from({ length: 18 }, (_, i) => rawCommentList({ _id: `qtGone${String(i).padStart(11, "0")}`, shortform: true, rejected: true }));
    const page = gqlEntry({ root: "comments", view: "shortformFrontpage", offset: 0 }, { results: [long("qtLongA0000000001"), long("qtLongB0000000001"), ...hidden] }, "test");
    const seen = { with: 0, without: 0 };
    for (let mt = 2000; mt <= 4000; mt += 50) {
      const h = h0([page]);
      h.forum.inject({ endpoint: "graphql", when: (b) => b.includes("offset: 20"), status: 500, times: 2 });
      const out = await feed(h, { feed: "quick_takes", max_tokens: mt });
      const both = out.includes("Position: items 1–2");
      expect(out.includes("Partial: quick_takes items after 2 unavailable"), `max_tokens ${mt}`).toBe(both);
      expect(out).not.toContain(SHORT_PAGE_NOTE);
      expect(out.split("\n").at(-1)).toMatch(/^More available: call get_feed with cursor /);
      if (both) seen.with += 1;
      else seen.without += 1;
    }
    expect(seen.with).toBeGreaterThan(0);
    expect(seen.without).toBeGreaterThan(0);
  });

  it("a refill that fails as a bad request or a bug stays the call's error, as in the other tools", async () => {
    const bad = '{"errors":[{"message":"Bad request"}]}';
    const q = h0();
    q.forum.inject({ endpoint: "graphql", when: (b) => b.includes("offset: 20"), status: 400, body: bad });
    const qt = await q.call("get_feed", { feed: "quick_takes" });
    expect(qt.isError).toBe(true);
    expect(qt.text).toMatch(/^Error \(internal\)/);
  });
});

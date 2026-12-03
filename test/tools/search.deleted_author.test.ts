import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";
import { gqlEntry, rawPostCard, rawCommentList, searchEntry } from "../support/builders";

// A made-up person who deleted their account: the forum keeps their items, the site shows them with no name, and every tool
// here prints "account not publicly visible" for them. A search for the person's name matches their items on the author
// name the index holds, so listing such an item for that name says who wrote it, as with an anonymous item.
const GONE = { _id: "goneAuthorUser001", slug: "zebulon-quartermain", displayName: "Zebulon Quartermain", deleted: true, deleteContent: false };
const FAMS = ["posts", "comments", "joins", "users", "tags", "sequences", "search"] as const;

describe("an item by a deleted account, matched only on its author's name", () => {
  it("search: a post by a deleted account whose own text holds none of the query words is left out (as an anonymous one is)", async () => {
    const hit = { objectID: "gonePost000000001", _id: "gonePost000000001", title: "An Essay", authorDisplayName: "Zebulon Quartermain", postedAt: "2020-03-01T00:00:00.000Z", body: "On corrigibility." };
    const h = createHarness({ families: FAMS, extra: [
      searchEntry({ index: "posts", query: "Zebulon Quartermain" }, { hits: [hit], nbHits: 1 }, "deleted author"),
      gqlEntry({ root: "posts", view: "default", terms: { exactPostIds: [hit._id] } }, { results: [rawPostCard({ _id: hit._id, title: "An Essay", userId: GONE._id, user: GONE })] }, "deleted author"),
    ] });
    const out = (await h.call("search", { query: "Zebulon Quartermain" })).text;
    expect(out).not.toContain("gonePost000000001");
  });

  it("search kind comment: a comment by a deleted account matched on the name only is left out", async () => {
    const hit = { objectID: "goneComment000001", _id: "goneComment000001", authorDisplayName: "Zebulon Quartermain", postedAt: "2020-03-01T00:00:00.000Z", body: "On corrigibility." };
    const h = createHarness({ families: FAMS, extra: [
      searchEntry({ index: "comments", query: "Zebulon Quartermain" }, { hits: [hit], nbHits: 1 }, "deleted author"),
      gqlEntry({ root: "comment", id: hit._id }, { result: rawCommentList({ _id: hit._id, userId: GONE._id, user: GONE }) }, "deleted author"),
    ] });
    const out = (await h.call("search", { kind: "comment", query: "Zebulon Quartermain" })).text;
    expect(out).not.toContain("goneComment000001");
  });

  it("find post item: a post by a deleted account whose title holds none of the query words is left out (as an anonymous one is)", async () => {
    const h = createHarness({ families: FAMS, extra: [
      searchEntry({ index: "posts", query: "Zebulon Quartermain" }, { hits: [{ objectID: "gonePost000000001", _id: "gonePost000000001", title: "An Essay", authorDisplayName: "Zebulon Quartermain", body: "On corrigibility." }], nbHits: 1 }, "deleted author"),
      gqlEntry({ root: "posts", view: "default", terms: { exactPostIds: ["gonePost000000001"] } }, { results: [rawPostCard({ _id: "gonePost000000001", title: "An Essay", slug: "an-essay", userId: GONE._id, user: GONE })] }, "deleted author"),
      gqlEntry({ root: "posts", view: "slugPost" }, { results: [] }, "deleted author"),
    ] });
    const out = (await h.call("find", { items: [{ kind: "post", query: "Zebulon Quartermain" }] })).text;
    expect(out).not.toContain("gonePost000000001");
  });
});

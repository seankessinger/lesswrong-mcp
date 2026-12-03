import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";
import { gqlEntry, manyTagHitsFor, rawPostCard, searchEntry } from "../support/builders";
import { printedCursor } from "../support/requests";

// a post by a deleted account whose slug is the query's slug and which is also a search hit,
// with a title holding none of the query words. Page 1 keeps it (a slug row is exempt from anonymousOffTitle) under the plain
// search label; a continuation's re-read (stillShown) only exempts rows labelled "found by slug", so it would drop the row.
const GONE = { _id: "goneAuthorUser002", slug: "gone-writer", displayName: "Gone Writer", deleted: true, deleteContent: false };
const FAMS = ["posts", "users", "tags", "sequences", "search", "comments"] as const;
const POST = "renamedPost000001";
const card = rawPostCard({ _id: POST, title: "Mesa Notes Revised", slug: "zorblat-quixote", user: GONE as never, userId: GONE._id });

describe("find: a slug row that is also a search hit, by a deleted account, on a continuation", () => {
  it("is shown on the page that lists its item (page 1 or the continuation)", async () => {
    const h = createHarness({ families: FAMS, extra: [
      ...manyTagHitsFor("alignment", 10),
      searchEntry({ index: "posts", query: "Zorblat Quixote" }, { hits: [{ objectID: POST, _id: POST, title: "Mesa Notes Revised", authorDisplayName: "Gone Writer" }], nbHits: 1 }, "slug"),
      gqlEntry({ root: "posts", view: "default", terms: { exactPostIds: [POST] } }, { results: [card] }, "slug"),
      gqlEntry({ root: "posts", view: "slugPost", terms: { slug: "zorblat-quixote" } }, { results: [card] }, "slug"),
    ] });
    const first = (await h.call("find", { items: [{ kind: "tag", query: "alignment" }, { kind: "post", query: "Zorblat Quixote" }], max_tokens: 2000 })).text;
    let all = first;
    let out = first;
    while (out.includes("More available")) {
      out = (await h.call("find", { cursor: printedCursor(out), max_tokens: 2000 })).text;
      all += "\n=====\n" + out;
    }
    expect(all).toContain(`post_id ${POST}`);
  });

  // Controls (pass today): page 1 keeps the row when it fits there; a continuation keeps it when the author is public.
  it("control: page 1 alone keeps it", async () => {
    const h = createHarness({ families: FAMS, extra: [
      searchEntry({ index: "posts", query: "Zorblat Quixote" }, { hits: [{ objectID: POST, _id: POST, title: "Mesa Notes Revised", authorDisplayName: "Gone Writer" }], nbHits: 1 }, "slug"),
      gqlEntry({ root: "posts", view: "default", terms: { exactPostIds: [POST] } }, { results: [card] }, "slug"),
      gqlEntry({ root: "posts", view: "slugPost", terms: { slug: "zorblat-quixote" } }, { results: [card] }, "slug"),
    ] });
    const out = (await h.call("find", { items: [{ kind: "post", query: "Zorblat Quixote" }] })).text;
    expect(out).toContain(`post_id ${POST}`);
  });

  it("control: a continuation keeps it when the author is publicly visible", async () => {
    const pub = rawPostCard({ _id: POST, title: "Mesa Notes Revised", slug: "zorblat-quixote" });
    const h = createHarness({ families: FAMS, extra: [
      ...manyTagHitsFor("alignment", 10),
      searchEntry({ index: "posts", query: "Zorblat Quixote" }, { hits: [{ objectID: POST, _id: POST, title: "Mesa Notes Revised" }], nbHits: 1 }, "slug"),
      gqlEntry({ root: "posts", view: "default", terms: { exactPostIds: [POST] } }, { results: [pub] }, "slug"),
      gqlEntry({ root: "posts", view: "slugPost", terms: { slug: "zorblat-quixote" } }, { results: [pub] }, "slug"),
    ] });
    let out = (await h.call("find", { items: [{ kind: "tag", query: "alignment" }, { kind: "post", query: "Zorblat Quixote" }], max_tokens: 2000 })).text;
    let all = out;
    while (out.includes("More available")) {
      out = (await h.call("find", { cursor: printedCursor(out), max_tokens: 2000 })).text;
      all += "\n=====\n" + out;
    }
    expect(all).toContain(`post_id ${POST}`);
  });
});

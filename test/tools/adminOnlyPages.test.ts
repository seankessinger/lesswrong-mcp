// An admin-only wiki page opens on the site from its URL (tagBySlug lets admin-only rows through; the access check refuses only
// deleted pages), with its discussion and history; the site leaves it off posts' tags and out of search and recent discussion. These
// are the routes not covered by each tool's own tests: a slug guess in find, and the page's discussion in get_comments.
import { describe, expect, it } from "vitest";
import { createHarness, expectClean } from "../support/harness";
import { forestEntries, manyTagHitsFor, rawCommentTree, searchEntry } from "../support/builders";

const FLAG = "admin-only (left off posts and out of search)";
const ADMIN = "adminOnlyTag00001";

describe("an admin-only page on the routes that open it", () => {
  it("find: a name that search does not know is found by its slug, flagged (the site's search leaves it out, its URL opens it)", async () => {
    const h = createHarness({ families: ["posts", "users", "tags", "sequences", "search", "comments"], extra: [
      searchEntry({ index: "tags", query: "Admin Only Tag", page: 0, hitsPerPage: 10, facetFilters: [] }, { hits: [], nbHits: 0 }, "adminOnlyPages"),
      searchEntry({ index: "tags", query: "Admin Only Tag", page: 0, hitsPerPage: 3, facetFilters: [["wikiOnly:true"]] }, { hits: [], nbHits: 0 }, "adminOnlyPages"),
    ] });
    const out = (await h.call("find", { items: [{ kind: "tag", query: "Admin Only Tag" }] })).text;
    expect(out).toContain(`"Admin Only Tag" · tag_slug admin-only-tag · tag_id ${ADMIN}`);
    expect(out).toContain(FLAG);
    expectClean(h);
  });

  it("get_comments: the page's discussion opens, the page flagged (TagDiscussionPage)", async () => {
    const h = createHarness({ extra: forestEntries({ tag: ADMIN }, [
      rawCommentTree({ _id: "adminDiscuss00001", tagId: ADMIN, postId: null, af: false, contents: { markdown: "A comment on the admin-only page.", wordCount: 6 } }),
    ]) });
    const out = (await h.call("get_comments", { tag: "admin-only-tag" })).text;
    expect(out).toMatch(/^get_comments — /);
    expect(out).toContain("comment_id adminDiscuss00001");
    expect(out).toContain(FLAG);
    expectClean(h);
  });

  it("find: a continuation keeps an admin-only page that page 1 accepted by its id (re-read by the same rule, not dropped as drift)", async () => {
    const h = createHarness({ families: ["posts", "users", "tags", "sequences", "search", "comments"], extra: [
      ...manyTagHitsFor("alignment", 10),
      searchEntry({ index: "tags", query: ADMIN, page: 0, hitsPerPage: 10, facetFilters: [] }, { hits: [], nbHits: 0 }, "adminOnlyPages"),
      searchEntry({ index: "tags", query: ADMIN, page: 0, hitsPerPage: 3, facetFilters: [["wikiOnly:true"]] }, { hits: [], nbHits: 0 }, "adminOnlyPages"),
    ] });
    const first = (await h.call("find", { items: [{ kind: "tag", query: "alignment" }, { kind: "tag", query: ADMIN }], max_tokens: 2000 })).text;
    expect(first).not.toContain(`tag_id ${ADMIN}`);
    let rest = "";
    let cursor = /cursor "(c_[A-Za-z0-9_-]{22})"/.exec(first)?.[1];
    expect(cursor).toBeDefined();
    for (let i = 0; i < 5 && cursor !== undefined; i++) {
      const next = (await h.call("find", { cursor })).text;
      rest += `${next}\n`;
      cursor = /cursor "(c_[A-Za-z0-9_-]{22})"/.exec(next)?.[1];
    }
    expect(rest).toContain(`tag_id ${ADMIN}`);
    expect(rest).not.toContain("The list changed since the previous page");
    expectClean(h);
  });
});

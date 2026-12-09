import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";
import type { ToolName } from "../../src/types";

/**
 * Each argument rule is enforced before any request by a validator whose bad_input error names the fix, so a description can
 * leave the rule's detail to the error. Each case asserts an error carrying the fix clause and that the call reached the forum
 * zero times (list_tags' core-tag check alone needs the tag row, so it spends exactly one request). A get_links sort given
 * with outgoing links is not an error: it is echoed as not applied, and get_links' own test pins that.
 */
interface Case { tool: ToolName; args: Record<string, unknown>; fix: string; requests?: number }
const six = (k: string, q: string) => Array.from({ length: 6 }, () => ({ kind: k, query: q }));
const CASES: readonly Case[] = [
  { tool: "find", args: { items: six("post", "x") }, fix: "Use 1 to 5 items" },
  { tool: "find", args: {}, fix: "find needs items unless a cursor is given" },
  { tool: "find", args: { items: [{ kind: "comment", query: "x" }] }, fix: "Use one of post, user, tag, sequence." },
  { tool: "find", args: { items: [{ kind: "post", query: "x", commented_on: "y" }] }, fix: "Move it to a user item." },
  { tool: "find", args: { items: [{ kind: "user", query: "x", commented_on: "item:5" }] }, fix: "Use item:1 to item:1, counting from 1." },
  { tool: "find", args: { items: [{ kind: "user", query: "x" }, { kind: "user", query: "y", commented_on: "item:1" }] }, fix: "Point it at a post item." },
  { tool: "find", args: { items: [{ kind: "tag", query: "x" }], af_only: true }, fix: "Remove af_only" },
  { tool: "search", args: { query: "x", kind: "foo" }, fix: "Use one of post, comment, user, tag, sequence." },
  { tool: "search", args: { query: "x", exclude: ["a b"] }, fix: "Use 1 to 5 single words of 1 to 40 ASCII letters or digits." },
  { tool: "search", args: { query: "x", post: "abc" }, fix: 'Set kind "comment".' },
  { tool: "search", args: { query: "x", sort: "hot" }, fix: "Use one of relevance, new, old, top." },
  { tool: "search", args: { query: "x", kind: "sequence", sort: "top" }, fix: "Use relevance, new or old." },
  { tool: "search", args: { query: "x", kind: "tag", sort: "top" }, fix: "Use relevance." },
  { tool: "search", args: {}, fix: "Or combine a filter (user, tag, post) with sort new, old or top" },
  { tool: "get_comments", args: {}, fix: "give exactly one of post, comment, tag (got: none)" },
  { tool: "get_comments", args: { post: "abc", tag: "def" }, fix: "give exactly one of post, comment, tag (got: post, tag)" },
  { tool: "get_comments", args: { post: "abc", sort: "hot" }, fix: "Use one of top, af_top, new, old, largest, contested, active." },
  { tool: "get_tag", args: { tag: "not a slug!!" }, fix: 'use find {items: [{kind: "tag", query: "not a slug!!"}]}' },
  { tool: "get_tag", args: { tag: "abc", sort: "hot" }, fix: "Use one of top, tag_relevance, new, old." },
  { tool: "get_tag", args: { tag: "abc", section: 0 }, fix: "Use an integer from 1 to 500." },
  { tool: "get_reactions", args: {}, fix: "give exactly one of post, comment, tag (got: none)" },
  { tool: "get_reactions", args: { post: "abc", comment: "def" }, fix: "give exactly one of post, comment, tag (got: post, comment)" },
  { tool: "list_sequences", args: { sort: "top" }, fix: "Use one of site_order, new, old." },
  { tool: "list_posts", args: { sort: "tag_relevance" }, fix: "Give tag, or use another sort." },
  { tool: "list_posts", args: { query: "agent foundations" }, fix: 'use search. Try search {query: "agent foundations"}.' },
  { tool: "list_posts", args: { sort: "hot" }, fix: "Use one of new, old, top, active, tag_relevance, curated_date, af_top." },
  { tool: "list_comments", args: { sort: "top" }, fix: 'For example date_from "2024-03-01", date_to "2024-03-31" (31 days).' },
  { tool: "list_comments", args: { sort: "active" }, fix: "Use one of new, old, top." },
  { tool: "list_tags", args: { tag: "bayes-rule" }, fix: "list_tags takes one of the 7 core tags: rationality", requests: 1 },
  { tool: "get_user", args: { user: "not a slug!!" }, fix: 'use find {items: [{kind: "user", query: "not a slug!!"}]}' },
  { tool: "get_sequence", args: { sequence: "foo bar!!" }, fix: 'use find {items: [{kind: "sequence", query: "foo bar!!"}]}' },
  { tool: "get_history", args: {}, fix: "give exactly one of post, tag, user (got: none)" },
  { tool: "get_history", args: { post: "abc", tag: "def" }, fix: "give exactly one of post, tag, user (got: post, tag)" },
  { tool: "get_history", args: { user: "abc", revision: "original" }, fix: "Use only sort, limit, cursor and max_tokens with user." },
  { tool: "get_history", args: { post: "abc", revision: "1.2.0" }, fix: "Use a revision_id from get_history's version list, or original or current." },
  { tool: "get_history", args: { post: "abc", compare_to: "current" }, fix: 'Give revision too, e.g. revision: "original", compare_to: "current".' },
  { tool: "get_history", args: { post: "abc", match: "text" }, fix: "Give revision to search one version's text." },
  { tool: "get_history", args: { post: "abc", revision: "original", compare_to: "current", match: "text" }, fix: "Use match with revision alone." },
  { tool: "get_history", args: { post: "abc", revision: "original", phrases: ["ab"] }, fix: "Leave revision out to check phrases." },
  { tool: "first_use", args: { forms: ["aa", "bb", "cc", "dd", "ee", "ff"] }, fix: "Use 1 to 5 forms of 2 to 100 characters each." },
  { tool: "first_use", args: {}, fix: "first_use needs forms unless a cursor is given" },
  { tool: "get_links", args: {}, fix: "give exactly one of post, tag (got: none)" },
  { tool: "get_links", args: { post: "abc", tag: "def" }, fix: "give exactly one of post, tag (got: post, tag)" },
  { tool: "get_links", args: { post: "abc", direction: "in" }, fix: "Use one of incoming, outgoing, both." },
  { tool: "get_feed", args: { feed: "hot" }, fix: "Use one of frontpage, recent_discussion, popular_comments, quick_takes, this_week, wiki_activity, dialogues, best_of, spotlight." },
  { tool: "get_feed", args: {}, fix: "get_feed needs feed unless a cursor is given" },
  { tool: "get_feed", args: { feed: "frontpage", date_from: "2024-01-01" }, fix: "Only best_of takes date_from, date_to and sort." },
  { tool: "get_post", args: { post: "not a slug!!" }, fix: 'use find {items: [{kind: "post", query: "not a slug!!"}]}' },
  { tool: "get_post", args: { post: "abc", section: 501 }, fix: "Use an integer from 1 to 500." },
];

describe("every argument error names its fix", () => {
  for (const c of CASES) {
    it(`${c.tool} ${JSON.stringify(c.args).slice(0, 70)}`, async () => {
      const h = createHarness();
      const out = await h.call(c.tool, c.args);
      expect(out.isError).toBe(true);
      expect(out.text).toContain(c.fix);
      if (c.tool === "list_tags") expect(out.text).toContain("site-meta");
      // Only list_tags needs the tag row to know whether the tag is core, so it spends exactly one lookup before it fires.
      expect(h.forum.requests).toHaveLength(c.requests ?? 0);
    });
  }
});

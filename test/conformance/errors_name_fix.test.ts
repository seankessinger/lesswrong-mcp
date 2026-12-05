import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";
import type { ToolName } from "../../src/types";

/**
 * Every argument rule the tool descriptions once stated (or state) is enforced by a validator whose bad_input error names the
 * fix, so the rule can live in the error instead of the description. One case per rule ID of the argument-rule inventory
 * (.superpowers/sdd/idea1/rule-inventory.md); each asserts an error carrying the fix clause and that the call
 * reached the forum zero times (L1 alone, whose check needs the tag row, exactly once). K3 (get_links sort with outgoing links)
 * is not an error: it is echoed as not applied, and get_links' own test pins that.
 */
interface Case { id: string; tool: ToolName; args: Record<string, unknown>; fix: string; requests?: number }
const six = (k: string, q: string) => Array.from({ length: 6 }, () => ({ kind: k, query: q }));
const CASES: readonly Case[] = [
  { id: "F1 count", tool: "find", args: { items: six("post", "x") }, fix: "Use 1 to 5 items" },
  { id: "F1 required", tool: "find", args: {}, fix: "find needs items unless a cursor is given" },
  { id: "F2", tool: "find", args: { items: [{ kind: "comment", query: "x" }] }, fix: "Use one of post, user, tag, sequence." },
  { id: "F3", tool: "find", args: { items: [{ kind: "post", query: "x", commented_on: "y" }] }, fix: "Move it to a user item." },
  { id: "F4 range", tool: "find", args: { items: [{ kind: "user", query: "x", commented_on: "item:5" }] }, fix: "Use item:1 to item:1, counting from 1." },
  { id: "F4 kind", tool: "find", args: { items: [{ kind: "user", query: "x" }, { kind: "user", query: "y", commented_on: "item:1" }] }, fix: "Point it at a post item." },
  { id: "F5", tool: "find", args: { items: [{ kind: "tag", query: "x" }], af_only: true }, fix: "Remove af_only" },
  { id: "S1", tool: "search", args: { query: "x", kind: "foo" }, fix: "Use one of post, comment, user, tag, sequence." },
  { id: "S2", tool: "search", args: { query: "x", exclude: ["a b"] }, fix: "Use 1 to 5 single words of 1 to 40 ASCII letters or digits." },
  { id: "S3", tool: "search", args: { query: "x", post: "abc" }, fix: 'Set kind "comment".' },
  { id: "S5 value", tool: "search", args: { query: "x", sort: "hot" }, fix: "Use one of relevance, new, old, top." },
  { id: "S5 sequence", tool: "search", args: { query: "x", kind: "sequence", sort: "top" }, fix: "Use relevance, new or old." },
  { id: "S5 tag", tool: "search", args: { query: "x", kind: "tag", sort: "top" }, fix: "Use relevance." },
  { id: "S6", tool: "search", args: {}, fix: "Or combine a filter (user, tag, post) with sort new, old or top" },
  { id: "G1 none", tool: "get_comments", args: {}, fix: "give exactly one of post, comment, tag (got: none)" },
  { id: "G1 two", tool: "get_comments", args: { post: "abc", tag: "def" }, fix: "give exactly one of post, comment, tag (got: post, tag)" },
  { id: "G2", tool: "get_comments", args: { post: "abc", sort: "hot" }, fix: "Use one of top, af_top, new, old, largest, contested, active." },
  { id: "T1", tool: "get_tag", args: { tag: "not a slug!!" }, fix: 'use find {items: [{kind: "tag", query: "not a slug!!"}]}' },
  { id: "T2", tool: "get_tag", args: { tag: "abc", sort: "hot" }, fix: "Use one of top, tag_relevance, new, old." },
  { id: "T3", tool: "get_tag", args: { tag: "abc", section: 0 }, fix: "Use an integer from 1 to 500." },
  { id: "R1 none", tool: "get_reactions", args: {}, fix: "give exactly one of post, comment, tag (got: none)" },
  { id: "R1 two", tool: "get_reactions", args: { post: "abc", comment: "def" }, fix: "give exactly one of post, comment, tag (got: post, comment)" },
  { id: "LS1", tool: "list_sequences", args: { sort: "top" }, fix: "Use one of site_order, new, old." },
  { id: "P1", tool: "list_posts", args: { sort: "tag_relevance" }, fix: "Give tag, or use another sort." },
  { id: "P2", tool: "list_posts", args: { query: "agent foundations" }, fix: 'use search. Try search {query: "agent foundations"}.' },
  { id: "P3", tool: "list_posts", args: { sort: "hot" }, fix: "Use one of new, old, top, active, tag_relevance, curated_date, af_top." },
  { id: "C1", tool: "list_comments", args: { sort: "top" }, fix: 'For example date_from "2024-03-01", date_to "2024-03-31" (31 days).' },
  { id: "C2", tool: "list_comments", args: { sort: "active" }, fix: "Use one of new, old, top." },
  { id: "L1", tool: "list_tags", args: { tag: "bayes-rule" }, fix: "list_tags takes one of the 7 core tags: rationality", requests: 1 },
  { id: "U1", tool: "get_user", args: { user: "not a slug!!" }, fix: 'use find {items: [{kind: "user", query: "not a slug!!"}]}' },
  { id: "Q1", tool: "get_sequence", args: { sequence: "foo bar!!" }, fix: 'use find {items: [{kind: "sequence", query: "foo bar!!"}]}' },
  { id: "H1 none", tool: "get_history", args: {}, fix: "give exactly one of post, tag, user (got: none)" },
  { id: "H1 two", tool: "get_history", args: { post: "abc", tag: "def" }, fix: "give exactly one of post, tag, user (got: post, tag)" },
  { id: "H2", tool: "get_history", args: { user: "abc", revision: "original" }, fix: "Use only sort, limit, cursor and max_tokens with user." },
  { id: "H3", tool: "get_history", args: { post: "abc", revision: "1.2.0" }, fix: "Use a revision_id from get_history's version list, or original or current." },
  { id: "H4", tool: "get_history", args: { post: "abc", compare_to: "current" }, fix: 'Give revision too, e.g. revision: "original", compare_to: "current".' },
  { id: "H5 needs", tool: "get_history", args: { post: "abc", match: "text" }, fix: "Give revision to search one version's text." },
  { id: "H5 compare", tool: "get_history", args: { post: "abc", revision: "original", compare_to: "current", match: "text" }, fix: "Use match with revision alone." },
  { id: "H6", tool: "get_history", args: { post: "abc", revision: "original", phrases: ["ab"] }, fix: "Leave revision out to check phrases." },
  { id: "FU1 count", tool: "first_use", args: { forms: ["aa", "bb", "cc", "dd", "ee", "ff"] }, fix: "Use 1 to 5 forms of 2 to 100 characters each." },
  { id: "FU1 required", tool: "first_use", args: {}, fix: "first_use needs forms unless a cursor is given" },
  { id: "K1 none", tool: "get_links", args: {}, fix: "give exactly one of post, tag (got: none)" },
  { id: "K1 two", tool: "get_links", args: { post: "abc", tag: "def" }, fix: "give exactly one of post, tag (got: post, tag)" },
  { id: "K2", tool: "get_links", args: { post: "abc", direction: "in" }, fix: "Use one of incoming, outgoing, both." },
  { id: "FE1 value", tool: "get_feed", args: { feed: "hot" }, fix: "Use one of frontpage, recent_discussion, popular_comments, quick_takes, this_week, wiki_activity, dialogues, best_of, spotlight." },
  { id: "FE1 required", tool: "get_feed", args: {}, fix: "get_feed needs feed unless a cursor is given" },
  { id: "FE2", tool: "get_feed", args: { feed: "frontpage", date_from: "2024-01-01" }, fix: "Only best_of takes date_from, date_to and sort." },
  { id: "GP1", tool: "get_post", args: { post: "not a slug!!" }, fix: 'use find {items: [{kind: "post", query: "not a slug!!"}]}' },
  { id: "GP2", tool: "get_post", args: { post: "abc", section: 501 }, fix: "Use an integer from 1 to 500." },
];

describe("every argument error names its fix", () => {
  for (const c of CASES) {
    it(`${c.id}: ${c.tool} ${JSON.stringify(c.args).slice(0, 70)}`, async () => {
      const h = createHarness();
      const out = await h.call(c.tool, c.args);
      expect(out.isError).toBe(true);
      expect(out.text).toContain(c.fix);
      if (c.id === "L1") expect(out.text).toContain("site-meta");
      // Only L1 needs the tag row to know whether the tag is core, so it spends exactly one lookup before it fires.
      expect(h.forum.requests).toHaveLength(c.requests ?? 0);
    });
  }
});

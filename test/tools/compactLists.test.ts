// test/tools/compactLists.test.ts — the list tools print compact post records (spec §1) with names once per page (spec §4).
// Over every golden case of these tools: each page passes `checkNamesOnce` (people and titles always in full, tags in full before any short
// mention); a page with a compact post record prints the `Post links:` line exactly once (none without); and the labelled ids of a
// page are a subset of the ids the same call prints when its records are full (`renderFullRecords`): name-once only removes
// labels, it never adds an id.
import { describe, expect, it, vi } from "vitest";
import { GOLDEN } from "../support/goldenCases";
import { createHarness, expectClean } from "../support/harness";
import { checkNamesOnce } from "../support/namesOnce";
import { renderFullRecords } from "../support/renderFullRecords";
import { postLinksLine } from "../../src/render/messages";
import { CAVEAT } from "../../src/render/messages";
import { gqlEntry, rawCommentList, rawPostCard, rawSeqCard, rawTagRef, rawUserRef, SAMPLE_PERSON, samplePersonPage, samplePersonPost } from "../support/builders";
import type { FixtureEntry } from "../support/fixtures";
import type { RawPostCard, ToolName } from "../../src/types";

vi.mock("../../src/render/records", async (orig) => (await import("../support/renderFullRecords")).recordsWithSwitch(orig));

const TOOLS = new Set<ToolName>(["list_posts", "search", "get_tag", "get_user", "get_sequence", "get_feed", "get_links"]);
const CASES = GOLDEN.filter((c) => TOOLS.has(c.tool));
const LINKS = postLinksLine();

/** Forum text is fenced or quoted; neither can hold a record line of the server's own. */
const FENCED = /^--- begin text ([0-9a-f]{6}) [^\n]*$[\s\S]*?(?:^--- end text \1 ---$|(?![\s\S]))/gm;
const own = (page: string): string => page.replace(FENCED, "").replace(/^[ \t]*>.*$/gm, "");
/** A compact post record: a bulleted or numbered title, its authors, then ` · post_id X · ` on the same line. */
const COMPACT = /^[ \t]*(?:→ )?(?:•|\d+\.) "(?:[^"\\\n]|\\.)*"(?: — [^\n]*?)? · post_id [A-Za-z0-9]+ · /m;
const LABELLED = /\b(post_id|user_slug|user_id|tag_slug|tag_id|sequence_id|comment_id|revision_id|lens_slug|summary_id|collection_slug) ([A-Za-z0-9_-]+)/g;
const idsOf = (page: string): Set<string> => new Set([...page.matchAll(LABELLED)].map((m) => `${m[1]} ${m[2]}`));

/**
 * The name-once failures of a page, the Request line's post echo aside: `post → "…" (post_id …) by "Author"` names the post's
 * author without an id (the spec's own example of an echo that introduces the post but not the author), and it predates
 * name-once. The echo's author is cut out before the check, so a later short mention of that name still needs a full form.
 */
function newFailures(page: string): string[] {
  return checkNamesOnce(page.replace(/^(Request: .*?\(post_id [A-Za-z0-9]+\)) by "(?:[^"\\\n]|\\.)*"/m, "$1"));
}

async function pages(c: (typeof CASES)[number], args: Record<string, unknown> = c.args): Promise<string[]> {
  const h = createHarness({ families: c.families, extra: c.extra?.() });
  const first = await h.call(c.tool, args);
  const out = [first.text];
  if (c.follow) {
    const m = /cursor "(c_[A-Za-z0-9_-]{22})"/.exec(first.text);
    if (m !== null) out.push((await h.call(c.tool, c.followMax === undefined ? { cursor: m[1] } : { cursor: m[1], max_tokens: c.followMax })).text);
  }
  expectClean(h);
  return out;
}

describe("compact post records in the list tools", () => {
  it("covers every list tool", () => {
    expect(new Set(CASES.map((c) => c.tool))).toEqual(TOOLS);
  });

  for (const c of CASES) {
    it(`${c.name}: every page names each person and title in full and each tag in full before any short mention, and prints Post links once when it lists posts`, async () => {
      for (const page of await pages(c)) {
        expect(newFailures(page), page).toEqual([]);
        const links = page.split("\n").filter((l) => l === LINKS).length;
        expect(links, page).toBe(COMPACT.test(own(page)) ? 1 : 0);
      }
    });

    it(`${c.name}: small pages also name each person in full and each tag in full first`, async () => {
      for (const max of [2000, 2600]) {
        for (const page of await pages(c, { ...c.args, max_tokens: max })) expect(newFailures(page), page).toEqual([]);
      }
    });

    it(`${c.name}: prints no id the same call with full records would not`, async () => {
      const [compact] = await pages(c);
      const [full] = await renderFullRecords(() => pages(c, { ...c.args, max_tokens: 40000 }));
      const fullIds = idsOf(full!);
      expect([...idsOf(compact!)].filter((id) => !fullIds.has(id))).toEqual([]);
    });
  }

  it("the post echo's unlabelled author is the one failure the check sets aside", async () => {
    const [page] = await pages(CASES.find((c) => c.name === "search empty post filter")!);
    expect(page).toContain('post → "AGI Ruin: A List of Lethalities" (post_id uMQ3cqWDPHhjtiesc) by "Eliezer Yudkowsky"');
    expect(checkNamesOnce(page!)).toEqual(['person "Eliezer Yudkowsky" printed without its label']);
    expect(newFailures(page!)).toEqual([]);
    expect(newFailures(`${page}\n• "T" — "Eliezer Yudkowsky" · post_id X · 2024-01-01`)).toEqual(['person "Eliezer Yudkowsky" printed without its label']);
  });

  it("the full-record switch renders postLine records (the subset test compares against full forms)", async () => {
    const c = CASES.find((x) => x.name === "list_posts ten authors")!;
    const [full] = await renderFullRecords(() => pages(c));
    const [compact] = await pages(c);
    expect(full).toContain("tags (relevance): ");
    expect(compact).not.toContain("tags (relevance): ");
  });

  it("list_posts under a tag filter prints that tag's relevance and keeps it among the three tags shown", async () => {
    const INTERP = "56yXXrcxRjrQs6z9R";
    const tags = [rawTagRef({ _id: "tagAlpha000000001", name: "Alpha", slug: "alpha" }), rawTagRef({ _id: "tagBeta0000000001", name: "Beta", slug: "beta" }),
      rawTagRef({ _id: "tagGamma000000001", name: "Gamma", slug: "gamma" }), rawTagRef({ _id: INTERP, name: "Interpretability (ML & AI)", slug: "interpretability-ml-and-ai" })];
    const card = (id: string, score: number): RawPostCard => rawPostCard({ _id: id, title: `Title ${id}`, slug: id.toLowerCase(), baseScore: score, af: false,
      tags, tagRelevance: { tagAlpha000000001: 9, tagBeta0000000001: 8, tagGamma000000001: 7, [INTERP]: 2 } });
    const extra: FixtureEntry[] = [
      gqlEntry({ root: "posts", view: "tagRelevance", terms: { tagId: INTERP, sortedBy: "top" }, offset: 0 }, { results: [card("tagFilterPost0001", 90), card("tagFilterPost0002", 80)], totalCount: 2 }, "test"),
      gqlEntry({ root: "posts", view: "tagRelevance", terms: { tagId: INTERP, sortedBy: "top" } }, { results: [], totalCount: 0 }, "test"),
    ];
    const h = createHarness({ families: ["posts", "lists", "users", "tags"], extra });
    const out = (await h.call("list_posts", { tag: "interpretability-ml-and-ai" })).text;
    expect(out).toContain(`tags "Alpha" (tag_slug alpha), "Beta" (tag_slug beta), "Interpretability (ML & AI)" 2 (tag_slug interpretability-ml-and-ai)\n`);
    expect(out).toContain(`tags "Alpha", "Beta", "Interpretability (ML & AI)" 2 (tag_slug interpretability-ml-and-ai)\n`);
    expect(out).not.toContain("Gamma");
    expect(checkNamesOnce(out)).toEqual([]);
  });

  it("get_user: every section prints the person in full, a later one too", async () => {
    const extra = samplePersonPage({ pinned: [samplePersonPost("samplePinPost0001", "Pinned one"), samplePersonPost("samplePinPost0002", "Pinned two")],
      top: [samplePersonPost("sampleTopPost0001", "Top one"), samplePersonPost("sampleTopPost0002", "Top two")] });
    const h = createHarness({ families: ["users", "posts", "comments", "lists", "revisions", "tags", "sequences"], extra });
    const out = (await h.call("get_user", { user: SAMPLE_PERSON.slug })).text;
    const full = `"Sample Person" (user_slug sample-person)`;
    expect(out).toContain(`• "Pinned one" — ${full} · post_id samplePinPost0001`);
    expect(out).toContain(`• "Pinned two" — ${full} · post_id samplePinPost0002`);
    expect(out).toContain(`• "Top one" — ${full} · post_id sampleTopPost0001`);
    expect(out).toContain(`• "Top two" — ${full} · post_id sampleTopPost0002`);
    expect(out.split("\n").filter((l) => l === LINKS)).toHaveLength(1);
    expect(checkNamesOnce(out)).toEqual([]);
  });

  // Review Focus 4: the compact record shows neither front-page state nor AF karma on an all-LW, all-frontpaged page.
  it("an all-LW, all-frontpaged list_posts page prints no C-KARMA and no C-FRONTPAGE", async () => {
    const card = (id: string): RawPostCard => rawPostCard({ _id: id, title: `Title ${id}`, slug: id.toLowerCase(), postedAt: "2024-05-01T00:00:00.000Z",
      baseScore: 50, af: false, frontpageDate: "2024-05-02T00:00:00.000Z", contents: { plaintextDescription: "An excerpt." } });
    const extra: FixtureEntry[] = [
      gqlEntry({ root: "posts", view: "new", terms: { sortedBy: "new" }, offset: 0 }, { results: [card("lwFrontPost000001"), card("lwFrontPost000002")], totalCount: null }, "§6.2"),
      gqlEntry({ root: "posts", view: "new", terms: { sortedBy: "new" } }, { results: [], totalCount: 0 }, "§4.4"),
    ];
    const h = createHarness({ families: ["posts", "lists", "users", "tags"], extra });
    const out = (await h.call("list_posts", { sort: "new" })).text;
    expect(out).toContain("post_id lwFrontPost000001");
    expect(out).toContain(LINKS);
    expect(out).not.toContain(CAVEAT["C-KARMA"]);
    expect(out).not.toContain(CAVEAT["C-FRONTPAGE"]);
  });
});

// Spec §4: a short form is allowed only while no other id in the same reply has printed the same name. Names printed in full
// outside compact records (head lines, fixed items) count for that too: two ids sharing a name both print in full.
describe("names printed outside compact records count for collisions", () => {
  const ann1 = rawUserRef({ _id: "annOneUser0000001", slug: "ann-one", displayName: "Ann", deleted: false, deleteContent: false });
  const ann2 = rawUserRef({ _id: "annTwoUser0000001", slug: "ann-two", displayName: "Ann", deleted: false, deleteContent: false });
  const ANN2 = '"Ann" (user_slug ann-two)';

  it("get_sequence: the header's author blocks the short form of another author of the same name", async () => {
    const seq = "annSequence000001";
    const post = (id: string) => rawPostCard({ _id: id, title: `Title ${id}`, slug: id.toLowerCase(), af: false, user: ann2, userId: ann2._id });
    const chapters = [{ _id: "annChapter000001", title: null, subtitle: null, number: 1, posts: [post("annSeqPost0000001"), post("annSeqPost0000002")] }];
    const h = createHarness({
      families: ["sequences", "posts", "users", "tags"],
      extra: [
        gqlEntry({ root: "sequence", id: seq }, { result: rawSeqCard({ _id: seq, title: "Ann's", canonicalCollectionSlug: null, user: ann1, contents: { plaintextDescription: "d", markdown: "d" } }) }, "test"),
        gqlEntry({ root: "chapters", view: "SequenceChapters", terms: { sequenceId: seq }, limit: 500 }, { results: chapters }, "test"),
        gqlEntry({ root: "getSequenceStats", args: { sequenceId: seq } }, { totalWordCount: 10, totalReadTime: 1 }, "test"),
      ],
    });
    const out = (await h.call("get_sequence", { sequence: seq })).text;
    expect(out).toContain('"Ann" (user_slug ann-one)');
    expect(out).toContain(`"Title annSeqPost0000001" — ${ANN2} · post_id annSeqPost0000001`);
    expect(out).toContain(`"Title annSeqPost0000002" — ${ANN2} · post_id annSeqPost0000002`);
    expect(checkNamesOnce(out)).toEqual([]);
  });

  it("get_tag: the parent tag in the head blocks the short form of another tag of the same name", async () => {
    const INTERP = "56yXXrcxRjrQs6z9R";
    const other = rawTagRef({ _id: "otherAiTag0000001", name: "AI", slug: "ai-other" });
    const rows = ["tagHeadPost000001", "tagHeadPost000002"].map((id) => rawPostCard({ _id: id, title: `Title ${id}`, slug: id.toLowerCase(), af: false,
      tags: [other], tagRelevance: { [INTERP]: 4, [other._id]: 9 } }));
    const extra = [gqlEntry({ root: "posts", view: "tagRelevance", terms: { tagId: INTERP, sortedBy: "top" }, limit: 15 }, { results: rows, totalCount: 2 }, "test")];
    const out = (await createHarness({ families: ["tags", "lists", "joins", "posts", "users"], extra }).call("get_tag", { tag: "interpretability-ml-and-ai" })).text;
    expect(out).toContain('parent: "AI" (tag_slug ai)');
    expect(out).toContain('post_id tagHeadPost000001');
    expect(out).toContain('post_id tagHeadPost000002');
    expect(out.match(/"AI" \(tag_slug ai-other\)/g)).toHaveLength(2);
    expect(checkNamesOnce(out)).toEqual([]);
  });

  it("get_feed recent_discussion: a comment's author anywhere on the page blocks the short form of another person of the same name", async () => {
    const C1 = "2026-10-21T00:00:00.000Z";
    const item = (id: string, commenter: typeof ann1) => ({
      type: "postCommented", shortformCommented: null, tagDiscussed: null, tagRevised: null,
      postCommented: {
        ...rawPostCard({ _id: id, title: `Title ${id}`, slug: id.toLowerCase(), af: false, user: ann2, userId: ann2._id, postedAt: "2026-10-20T00:00:00.000Z", lastCommentedAt: "2026-10-22T10:00:00.000Z", commentCount: 1 }),
        recentComments: [rawCommentList({ _id: `c${id.slice(-16)}`, user: commenter, userId: commenter._id, postedAt: "2026-10-22T10:00:00.000Z" })],
      },
    });
    const bob = rawUserRef({ _id: "bobUserId00000001", slug: "bob", displayName: "Bob", deleted: false, deleteContent: false });
    const h = createHarness({ families: ["feeds"], extra: [gqlEntry({ root: "RecentDiscussionFeed" }, { cutoff: C1, endOffset: 3, results: [
      item("rdAnnPost00000001", bob), item("rdAnnPost00000002", bob), item("rdAnnPost00000003", ann1),
    ] }, "test")] });
    const out = (await h.call("get_feed", { feed: "recent_discussion", limit: 3 })).text;
    expect(out).toContain('"Ann" (user_slug ann-one)');
    for (const id of ["rdAnnPost00000001", "rdAnnPost00000002", "rdAnnPost00000003"]) expect(out).toContain(`"Title ${id}" — ${ANN2} · post_id ${id}`);
    expect(checkNamesOnce(out)).toEqual([]);
  });
});

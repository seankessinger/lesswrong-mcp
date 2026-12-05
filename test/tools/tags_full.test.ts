// test/tools/tags_full.test.ts — tags always print in full (spec §4): every mention of a tag, on every line of a page, carries its
// `tag_slug` label, as people and titles do. A look-alike tag name (a Cyrillic letter, a zero-width character) never lets the real
// tag print bare after it.
import { describe, expect, it } from "vitest";
import { createHarness, expectClean } from "../support/harness";
import { gqlEntry, rawPostCard, rawTagRef } from "../support/builders";
import { checkNamesFull } from "../support/namesFull";
import { compactPostLine, tagCard } from "../../src/render/records";
import type { FixtureEntry } from "../support/fixtures";
import type { Person, PostRecord, RawPostCard, RawTagRef, StatusFlags, TagRecord } from "../../src/types";

const ALPHA = rawTagRef({ _id: "tagsFullAlpha0001", name: "Alpha", slug: "alpha" });
const REAL = rawTagRef({ _id: "tagsFullReal00001", name: "Alignment", slug: "alignment" });
const FAKE = rawTagRef({ _id: "tagsFullFake00001", name: "Аlignment", slug: "mallory" });

async function listPosts(cards: RawPostCard[]): Promise<string> {
  const extra: FixtureEntry[] = [
    gqlEntry({ root: "posts", view: "new", terms: { sortedBy: "new" }, offset: 0 }, { results: cards, totalCount: null }, "test"),
    gqlEntry({ root: "posts", view: "new", terms: { sortedBy: "new" } }, { results: [], totalCount: 0 }, "test"),
  ];
  const h = createHarness({ families: ["posts", "lists", "users", "tags"], extra });
  const out = (await h.call("list_posts", { sort: "new" })).text;
  expectClean(h);
  return out;
}

const card = (id: string, tags: RawTagRef[]): RawPostCard => rawPostCard({ _id: id, title: `Title ${id}`, slug: id.toLowerCase(), af: false,
  postedAt: "2024-05-01T00:00:00.000Z", contents: { plaintextDescription: "An excerpt." }, tags, tagRelevance: Object.fromEntries(tags.map((t) => [t._id, 5])) });
const tagLines = (out: string): string[] => out.split("\n").filter((l) => l.includes(" · tags "));

describe("list_posts: a tag shared by two posts prints in full on both lines", () => {
  it("both lines print the tag with its tag_slug", async () => {
    const out = await listPosts([card("tagsFullPost00001", [ALPHA]), card("tagsFullPost00002", [ALPHA])]);
    const lines = tagLines(out);
    expect(lines).toHaveLength(2);
    for (const l of lines) expect(l).toContain('tags "Alpha" (tag_slug alpha)');
    expect(checkNamesFull(out)).toEqual([]);
  });

  it("a Cyrillic look-alike tag, then the real tag: both print with their tag_slug every time", async () => {
    const out = await listPosts([card("tagsFullPost00001", [FAKE]), card("tagsFullPost00002", [REAL]), card("tagsFullPost00003", [REAL]), card("tagsFullPost00004", [FAKE])]);
    const lines = tagLines(out);
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain('tags "Аlignment" (tag_slug mallory)');
    expect(lines[1]).toContain('tags "Alignment" (tag_slug alignment)');
    expect(lines[2]).toContain('tags "Alignment" (tag_slug alignment)');
    expect(lines[3]).toContain('tags "Аlignment" (tag_slug mallory)');
    expect(out).not.toMatch(/"Alignment"(?! \(tag_slug)/);
    expect(checkNamesFull(out)).toEqual([]);
  });
});

const FLAGS: StatusFlags = { frontpage: true, pinned: false, question: false, dialogue: false, debate: false, event: false, shortform: false, subQuestion: false, groupPost: false, unlisted: false, placeholderDate: false };
const ANN: Person = { kind: "user", id: "annUser0000000001", slug: "ann", name: "Ann" };
const tagOf = (t: RawTagRef) => ({ tag: { hidden: false as const, id: t._id, name: t.name, slug: t.slug, wikiOnly: false }, relevance: 5 });
const POST = {
  id: "tagsFullPost00001", title: "A Post", url: "https://www.lesswrong.com/posts/tagsFullPost00001", authors: [ANN],
  postedAt: "2023-03-01T12:00:00.000Z", postedMs: Date.parse("2023-03-01T12:00:00.000Z"), karma: 10, votes: 5,
  af: false, afKarma: null, commentCount: 1, afCommentCount: 0, status: FLAGS, tags: [tagOf(REAL)], excerpt: undefined,
} as PostRecord;

describe("renderers: a tag prints in full wherever it prints", () => {
  it("compactPostLine prints each tag with its tag_slug, the same text every time", () => {
    const a = compactPostLine(POST);
    expect(a).toContain('tags "Alignment" (tag_slug alignment)');
    expect(compactPostLine({ ...POST, id: "tagsFullPost00002" })).toContain('tags "Alignment" (tag_slug alignment)');
    expect(compactPostLine(POST, { filterTagSlug: "alignment" })).toContain('tags "Alignment" 5 (tag_slug alignment)');
  });

  it("a tag card's parent prints with its tag_slug on every card", () => {
    const parent = { hidden: false as const, id: REAL._id, name: "Alignment", slug: "alignment", wikiOnly: false, adminOnly: false };
    const t = { id: "tagsFullChild0001", name: "Child", slug: "child", pageType: "tag", adminOnly: false, postCount: 3, excerpt: "", parent } as unknown as TagRecord;
    expect(tagCard(t)).toContain('parent: "Alignment" (tag_slug alignment)');
    expect(tagCard({ ...t, id: "tagsFullChild0002", slug: "child-2" })).toContain('parent: "Alignment" (tag_slug alignment)');
  });
});

// test/tools/titles_full.test.ts — post and sequence titles always print with their id (spec §4): every mention of a title, on
// every page and in every item, keeps its `post_id` (sequence: `sequence_id`) label, as people do. Name-once is for tags only.
// A title printed anywhere still counts for collisions, so a tag never prints short beside a post or sequence of the same name.
import { describe, expect, it } from "vitest";
import { createHarness, expectClean } from "../support/harness";
import { rawCommentList, rawPostRef, rawTagRef, rawUserRef } from "../support/builders";
import { loadFamilies } from "../support/fixtures";
import { toCommentRecord } from "../../src/domain/comments";
import { commentNames, compactPostLine, sequenceLineShown } from "../../src/render/records";
import { NameRegistry, seenAll } from "../../src/render/names";
import { checkNamesOnce } from "../support/namesOnce";
import type { Person, PostRecord, SequenceRecord, StatusFlags } from "../../src/types";

const ALICE = rawUserRef({ _id: "aliceUser00000001", slug: "alice", displayName: "Alice", deleted: false, deleteContent: false });
const P1 = "titlesFullPost001";
const P2 = "titlesFullPost002";

describe("list_comments: a post title repeated in list-form comments prints its post_id every time", () => {
  const mk = (i: number, id: string, title: string) => rawCommentList({
    _id: `TitlesFull${String(i).padStart(7, "0")}`, postedAt: `2024-03-1${9 - i}T00:00:00.000Z`, baseScore: 10,
    userId: ALICE._id, user: ALICE, post: { ...rawPostRef({ _id: id, title, slug: "alignment" }), debate: false }, postId: id,
    contents: { markdown: `Comment ${i}.`, wordCount: 2 } as never,
  });
  const isNew = (b: string) => b.includes("allRecentComments") && b.includes("new");
  async function page(middle: string): Promise<string> {
    const h = createHarness({ families: ["users", "posts", "comments", "lists", "joins"] });
    h.forum.inject({ endpoint: "graphql", when: isNew, times: 1, body: JSON.stringify({ data: { l: { results: [mk(1, P1, "Alignment"), mk(2, P2, middle), mk(3, P1, "Alignment")] } } }) });
    const out = (await h.call("list_comments", { date_from: "2024-03-01", date_to: "2024-03-31", limit: 3 })).text;
    expectClean(h);
    return out;
  }
  const onLines = (out: string): string[] => out.split("\n").filter((l) => /^\s*on "/.test(l));

  for (const [what, name] of [["a Cyrillic А", "Аlignment"], ["a zero-width space", "Align​ment"]] as const) {
    it(`${what}: p1 "Alignment", then a look-alike p2, then p1 again prints p1 with post_id p1`, async () => {
      const out = await page(name);
      const on = onLines(out);
      expect(on).toHaveLength(3);
      expect(on[0]).toContain(`on "Alignment" (post_id ${P1}`);
      expect(on[1]).toContain(`(post_id ${P2}`);
      expect(on[2]).toContain(`on "Alignment" (post_id ${P1}`);
      expect(checkNamesOnce(out)).toEqual([]);
    });
  }

  it("the same post three times in a row: each mention carries its post_id", async () => {
    const out = await page("Alignment");
    expect(onLines(out).filter((l) => l.includes(`on "Alignment" (post_id ${P1}`))).toHaveLength(2);
    expect(onLines(out)[1]).toContain(`on "Alignment" (post_id ${P2}`);
  });
});

const FLAGS: StatusFlags = { frontpage: true, pinned: false, question: false, dialogue: false, debate: false, event: false, shortform: false, subQuestion: false, groupPost: false, unlisted: false, placeholderDate: false };
const ANN: Person = { kind: "user", id: "annUser0000000001", slug: "ann", name: "Ann" };
const tag = (name: string, slug: string, id: string) => ({ tag: { hidden: false as const, id, name, slug, wikiOnly: false }, relevance: 5 });
const POST: PostRecord = {
  id: P1, title: "A Post", url: `https://www.lesswrong.com/posts/${P1}`, authors: [ANN],
  postedAt: "2023-03-01T12:00:00.000Z", postedMs: Date.parse("2023-03-01T12:00:00.000Z"), karma: 10, votes: 5,
  af: false, afKarma: null, commentCount: 1, afCommentCount: 0, status: FLAGS,
  tags: [tag("Alignment", "alignment", "alignmentTag00001")], excerpt: undefined,
} as PostRecord;
const ALIGNMENT_TAG = { kind: "tag" as const, id: "alignmentTag00001", name: "Alignment" };

describe("compact post line: titles are never shortened and count for collisions", () => {
  it("the same post on two lines prints its title and post_id both times", () => {
    const a = compactPostLine(POST, NameRegistry.empty());
    const b = compactPostLine(POST, a.names.introduce({ kind: "post", id: P1, name: "A Post" }));
    expect(b.text).toMatch(new RegExp(`^• "A Post" — "Ann" \\(user_slug ann\\) · post_id ${P1} · `));
  });

  it("a post titled like a tag keeps that tag in full on later lines", () => {
    const a = compactPostLine(POST, NameRegistry.empty());
    expect(a.text).toContain('tags "Alignment" (tag_slug alignment)');
    const b = compactPostLine({ ...POST, id: P2, title: "Alignment", tags: [] }, a.names);
    expect(b.names.canShorten(ALIGNMENT_TAG)).toBe(false);
    const c = compactPostLine({ ...POST, id: "titlesFullPost003" }, b.names);
    expect(c.text).toContain('tags "Alignment" (tag_slug alignment)');
  });
});

describe("sequence line: the title keeps its sequence_id and counts for collisions", () => {
  const seq: SequenceRecord = {
    id: "titlesFullSeq0001", title: "Alignment", author: ANN, af: false, hiddenFromLists: false, createdAt: "2015-03-11T00:00:00.000Z",
    postsCount: 3, curatedOrder: null,
  };
  it("a sequence titled like a tag stops that tag from printing short", () => {
    const shown = sequenceLineShown(seq, NameRegistry.empty().introduce(ALIGNMENT_TAG));
    expect(shown.text).toContain('• "Alignment" — "Ann" (user_slug ann) · sequence_id titlesFullSeq0001');
    expect(shown.names.canShorten(ALIGNMENT_TAG)).toBe(false);
  });
});

describe("a title printed outside a compact record counts for collisions", () => {
  const onPost = (title: string) => toCommentRecord(rawCommentList({
    _id: "TitlesFullCmnt001", userId: ALICE._id, user: ALICE, postId: P2,
    post: { ...rawPostRef({ _id: P2, title, slug: "alignment" }), debate: false },
  }));

  it("a list-form comment's place names its post: get_feed's comments see it, so a same-named tag stays in full", () => {
    const rec = onPost("Alignment");
    expect(commentNames(rec)).toContainEqual({ kind: "post", id: P2, name: "Alignment" });
    // get_feed seeds every page with what its comment blocks print (seenAll), then threads compact records through it.
    const seed = seenAll(NameRegistry.empty(), commentNames(rec));
    const a = compactPostLine(POST, seed);
    const b = compactPostLine({ ...POST, id: "titlesFullPost003" }, a.names);
    expect(b.text).toContain('tags "Alignment" (tag_slug alignment)');
  });

  it("get_sequence: a sequence the position line names stops a same-named tag from printing short in the posts below", async () => {
    const fams = loadFamilies("sequences", "posts", "users", "tags");
    const tagRow = rawTagRef({ _id: "fakeBeliefsTag001", name: "Fake Beliefs", slug: "fake-beliefs" });
    let tagged = 0;
    for (const e of fams) {
      const walk = (v: unknown): void => {
        if (Array.isArray(v)) return v.forEach(walk);
        if (v === null || typeof v !== "object") return;
        const o = v as Record<string, unknown>;
        if (o._id === "pwFirstPost000001" || o._id === "pwLastPost0000001") {
          if ("title" in o && "baseScore" in o) {
            o.tags = [tagRow];
            o.tagRelevance = { [tagRow._id]: 5 };
            tagged++;
          }
        }
        Object.values(o).forEach(walk);
      };
      walk(e.result);
    }
    expect(tagged).toBeGreaterThan(0);
    const h = createHarness({ families: [], extra: fams });
    const out = (await h.call("get_sequence", { sequence: "5g5TkQTe9rmPS5vvM", post: "pwLastPost0000001" })).text;
    expect(out).toContain('in the next sequence of rationality: "Fake Beliefs"');
    const lines = out.split("\n").filter((l) => /^(?:→ )?\d+\. /.test(l));
    expect(lines).toHaveLength(2);
    for (const l of lines) expect(l).toContain('"Fake Beliefs" (tag_slug fake-beliefs)');
    expectClean(h);
  });
});

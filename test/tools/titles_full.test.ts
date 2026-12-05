// test/tools/titles_full.test.ts — post and sequence titles always print with their id (spec §4): every mention of a title, on
// every page and in every item, keeps its `post_id` (sequence: `sequence_id`) label, as people and tags do.
import { describe, expect, it } from "vitest";
import { createHarness, expectClean } from "../support/harness";
import { rawCommentList, rawPostRef, rawTagRef, rawUserRef } from "../support/builders";
import { loadFamilies } from "../support/fixtures";
import { compactPostLine } from "../../src/render/records";
import { checkNamesFull } from "../support/namesFull";
import type { Person, PostRecord, StatusFlags } from "../../src/types";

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
      expect(checkNamesFull(out)).toEqual([]);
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

describe("compact post line: titles are never shortened", () => {
  it("the same post on two lines prints its title and post_id both times", () => {
    const line = new RegExp(`^• "A Post" — "Ann" \\(user_slug ann\\) · post_id ${P1} · `);
    expect(compactPostLine(POST)).toMatch(line);
    expect(compactPostLine(POST)).toMatch(line);
  });

  it("a post titled like a tag leaves that tag in full on later lines", () => {
    expect(compactPostLine({ ...POST, id: P2, title: "Alignment", tags: [] })).toContain('"Alignment" — "Ann" (user_slug ann) · post_id titlesFullPost002');
    expect(compactPostLine({ ...POST, id: "titlesFullPost003" })).toContain('tags "Alignment" (tag_slug alignment)');
  });
});

describe("a title printed outside a compact record", () => {
  it("get_sequence: a sequence the position line names leaves a same-named tag in full in the posts below", async () => {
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

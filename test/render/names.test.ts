// test/render/names.test.ts — name registry and the namesOnce helper (spec §4).
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { NameRegistry, namedItems, nameKey, seenAll, shortable, type Named } from "../../src/render/names";
import { checkNamesOnce } from "../support/namesOnce";

const u = (id: string, name: string): Named => ({ kind: "user", id, name });
/** Name-once applies to tags only; the registry tests use tags. */
const t = (id: string, name: string): Named => ({ kind: "tag", id, name });

describe("NameRegistry", () => {
  it("never shortens a person, introduced or not; a person still counts for collisions", () => {
    const a = u("1", "paulfchristiano");
    expect(NameRegistry.empty().introduce(a).canShorten(a)).toBe(false);
    expect(NameRegistry.empty().introduce(a).introduce(a).canShorten(a)).toBe(false);
    const tag = t("tag1", "paulfchristiano");
    expect(NameRegistry.empty().introduce(tag).canShorten(tag)).toBe(true);
    expect(NameRegistry.empty().introduce(tag).introduce(a).canShorten(tag)).toBe(false);
    expect(NameRegistry.empty().introduce(tag).seen(a).canShorten(tag)).toBe(false);
  });

  it("never shortens a post or sequence title, introduced or not; a title still counts for collisions", () => {
    for (const kind of ["post", "sequence"] as const) {
      const title: Named = { kind, id: `${kind}1`, name: "Alignment" };
      expect(NameRegistry.empty().introduce(title).canShorten(title)).toBe(false);
      const tag = t("tag1", "Alignment");
      expect(NameRegistry.empty().introduce(tag).seen(title).canShorten(tag)).toBe(false);
      expect(NameRegistry.empty().introduce(tag).introduce(title).canShorten(tag)).toBe(false);
    }
  });

  it("shortens only after introduction, and does not mutate", () => {
    const a = t("1", "paulfchristiano");
    const r0 = NameRegistry.empty();
    const r1 = r0.introduce(a);
    expect(r0.canShorten(a)).toBe(false);
    expect(r1.canShorten(a)).toBe(true);
  });
  it("refuses both ids once two share a name", () => {
    const a = t("1", "Alex Turner"), b = t("2", "Alex Turner");
    const r = NameRegistry.empty().introduce(a).introduce(b);
    expect(r.canShorten(a)).toBe(false);
    expect(r.canShorten(b)).toBe(false);
  });
  it("compares names case-folded with spaces collapsed", () => {
    const a = t("1", "Alex  turner"), b = t("2", "alex turner");
    expect(nameKey("  Alex  turner ")).toBe("alex turner");
    const r = NameRegistry.empty().introduce(a).introduce(b);
    expect(r.canShorten(a) || r.canShorten(b)).toBe(false);
  });
  it("shortable accepts plain names only", () => {
    expect(shortable("paulfchristiano")).toBe(true);
    expect(shortable("Gödel")).toBe(false);
    expect(shortable("Eliezer Yudk\u043Ewsky")).toBe(false);
    expect(shortable('X" (user_slug eliezer_yudkowsky')).toBe(false);
    expect(shortable("a post_id b")).toBe(false);
    expect(shortable("back\\slash")).toBe(false);
  });
  it("seen records a name for collisions only: it introduces nothing, yet blocks another id's short form", () => {
    const a1 = t("a1", "Ann"), a2 = t("a2", "ann");
    const r = NameRegistry.empty().seen(a1);
    expect(r.canShorten(a1)).toBe(false);
    expect(r.introduce(a2).canShorten(a2)).toBe(false);
    // Seen after an introduction, it blocks too; seeing the same id again changes nothing.
    expect(NameRegistry.empty().introduce(a2).seen(a1).canShorten(a2)).toBe(false);
    expect(NameRegistry.empty().introduce(a2).seen(a2).canShorten(a2)).toBe(true);
    expect(seenAll(NameRegistry.empty().introduce(a2), [t("b1", "Bob"), a1]).canShorten(a2)).toBe(false);
  });
  it("seenFrom carries another registry's names for collisions only", () => {
    const a1 = t("a1", "Ann"), a2 = t("a2", "Ann");
    const other = NameRegistry.empty().introduce(a1);
    const r = NameRegistry.empty().seenFrom(other);
    expect(r.canShorten(a1)).toBe(false);
    expect(r.introduce(a2).canShorten(a2)).toBe(false);
  });
  it("never shortens an unintroduced entity", () => {
    const ent = fc.record({
      kind: fc.constantFrom("user", "tag", "post", "sequence" as const),
      id: fc.constantFrom("a", "b", "c"),
      name: fc.constantFrom("Ann", "ann", "Bob", "Gödel"),
    }) as fc.Arbitrary<Named>;
    fc.assert(fc.property(fc.array(ent), ent, (intro, x) => {
      const r = intro.reduce((acc, n) => acc.introduce(n), NameRegistry.empty());
      if (r.canShorten(x)) expect(intro.some((n) => n.kind === x.kind && n.id === x.id)).toBe(true);
    }));
  });
});

describe("checkNamesOnce", () => {
  const good = [
    'Request: user → "Ann Lee" (user_slug ann_lee)',
    '• "Ann Lee" wrote "A Title" (post_id p1)',
    '  "A Title" again',
    '--- begin text 3f9a1c (comment; written by forum users) ---',
    '"Zed" said hi',
    '--- end text 3f9a1c ---',
    '> "Zed" quoted',
  ].join("\n");
  it("accepts a page that introduces before shortening", () => {
    expect(checkNamesOnce(good)).toEqual([]);
  });
  it("flags a person without a label and a short tag with no earlier full form", () => {
    expect(checkNamesOnce('• "T" — "Ann Lee" (user_slug ann) · post_id X\n  tags (relevance): "Ann Lee" (tag_slug x)')).toEqual([]);
    const bad = '• "T" — "Ann Lee" (user_slug ann_lee) · post_id X\n  x\n• "U" — "Bob" · post_id Y\n  y\nRequest: user → "Ann Lee" (user_slug ann_lee)';
    expect(checkNamesOnce(bad)).toEqual(['person "Bob" printed without its label']);
    // short before its full form
    expect(checkNamesOnce('• "T" — "Ann Lee" · post_id X\nRequest: user → "Ann Lee" (user_slug ann_lee)')).toHaveLength(1);
  });
  it("catches unlabelled people and never-introduced tags in compact records, comment headers, outlines, revisions and tag lists", () => {
    const cases = [
      '• "T" — "A" (user_slug a), "B" +7 · post_id X · tags "Tg" (tag_slug t), "Tg2"',
      '▶ "Zoe" · 2024-01-01 12:00 · karma 3 · comment_id c1',
      '▶ T1 · "Zoe" · 2024-01-01 12:00 · comment_id c1',
      '## T1 · root by "Zoe" · comment_id c1',
      'T1 · "Zoe" · comment_id c1 · karma 3',
      '• revision_id r · v2 · 2024 · by "Zoe"',
      '  tags (relevance): "Tg" (tag_slug t), "Tg2" (tag_slug t2), "Tg3"',
      '• "T" — coauthor; primary "Zoe" · post_id X',
      '• "T" — primary; coauthors "A" (user_slug a), "Zoe" +1 · post_id X',
      '▶ turn 2 · "Zoe" · 2024-01-01 12:00 · comment_id c1 (LW only)',
      '  on "P" (post_id p) · reply to "Zoe" (comment_id c0, LW only)',
    ];
    expect(checkNamesOnce(cases[0]!).sort()).toEqual(['person "B" printed without its label', 'short name "Tg2" has no labelled full form before it']);
    for (const c of cases.slice(1)) expect(checkNamesOnce(c), c).toHaveLength(1);
  });
  it("people always print in full: a repeated person printed short fails even after their full form; a post title is no person slot", () => {
    const page = [
      '• "Ann Lee Is Wrong" — "Ann Lee" (user_slug ann) · post_id X',
      '• "Ann Lee" — "Bob" (user_slug bob) · post_id Y',
      '▶ "Ann Lee" (user_slug ann) · 2024-01-01 12:00 · comment_id c1',
      '## T1 · root by "Bob" (user_slug bob) · comment_id c2',
      '  on "P" (post_id p) · reply to "Bob" (user_slug bob, comment_id c2, LW only)',
    ].join("\n");
    expect(checkNamesOnce(page)).toEqual([]);
    expect(checkNamesOnce(`${page}\n▶ "Ann Lee" · 2024-01-02 12:00 · comment_id c3\n## T2 · root by "Bob" · comment_id c4`))
      .toEqual(['person "Ann Lee" printed without its label', 'person "Bob" printed without its label']);
    expect(checkNamesOnce('1. "Just A Title" — no one · post_id p1\n  "Just A Title" again')).toEqual([]);
  });
  it("titles always print with their id: a record line's title needs post_id or sequence_id on its line, and `on \"…\"` its label", () => {
    expect(checkNamesOnce('• "Alignment" — "A" (user_slug a) · post_id p1 · tags "Alignment" (tag_slug alignment)')).toEqual([]);
    expect(checkNamesOnce('• "Alignment" — "A" (user_slug a) · sequence_id s1')).toEqual([]);
    expect(checkNamesOnce('1. "Alignment" — "A" (user_slug a)\n   post_id p1 · 2022-06-05')).toEqual([]);
    expect(checkNamesOnce('  on "Alignment" (post_id p1) · reply to "A" (user_slug a, comment_id c1)')).toEqual([]);
    expect(checkNamesOnce('• "Alignment" — "A" (user_slug a) · post_id p1\n• "Alignment" — "A" (user_slug a) · karma 3'))
      .toEqual(['title "Alignment" printed without its id']);
    expect(checkNamesOnce('  on "Alignment" (post_id p1)\n  on "Alignment" · reply to "A" (user_slug a, comment_id c1)'))
      .toEqual(['title "Alignment" printed without its id']);
  });
});

describe("checkNamesOnce: full forms", () => {
  it("a tag's relevance number may stand between its name and its label", () => {
    expect(checkNamesOnce('• "T"\n  tags (relevance): "AI Risk" 25 (tag_slug ai-risk) · "AI" 9 (tag_slug ai)')).toEqual([]);
    expect(checkNamesOnce('• "T" — "A" (user_slug a) · post_id X · tags "Interp" 2 (tag_slug interp)\n• "U" — "A" (user_slug a) · post_id Y · tags "Interp" 2')).toEqual([]);
    expect(checkNamesOnce('• "U" — "A" (user_slug a) · post_id Y · tags "Interp" 2')).toEqual(['short name "Interp" has no labelled full form before it']);
  });
  it("a name after `by ` that carries its label is a full form", () => {
    expect(checkNamesOnce('• wiki edit · "AI" (tag_slug ai) · by "Eliezer Yudkowsky" (user_slug eliezer_yudkowsky)')).toEqual([]);
    expect(checkNamesOnce('• wiki edit · by "Eliezer Yudkowsky"')).toHaveLength(1);
  });
  it("the debate-turn flag is a person slot: the turn's author carries their label", () => {
    expect(checkNamesOnce('▶ T1.1 · "B" (user_slug b) · 2024-01-01 12:00 · reply to a debate turn by "Zoe" (user_slug zoe) · comment_id c1')).toEqual([]);
    expect(checkNamesOnce('▶ T1.1 · "B" (user_slug b) · 2024-01-01 12:00 · reply to a debate turn by "Zoe" · comment_id c1')).toEqual(['person "Zoe" printed without its label']);
  });
  it("the Request line's post echo is a person slot", () => {
    expect(checkNamesOnce('Request: post → "P" (post_id p) by "Ann" (user_slug ann)')).toEqual([]);
    expect(checkNamesOnce('Request: post → "P" (post_id p) by "Ann"')).toEqual(['person "Ann" printed without its label']);
  });
  it("the title line names the subject and is no slot", () => {
    expect(checkNamesOnce('list_posts — posts by "Ann"\nRequest: user → "Ann" (user_slug ann)')).toEqual([]);
  });
});

describe("namedItems", () => {
  const ann = t("a1", "Ann"), bob = t("b1", "Bob");
  // Each row mentions some tags: full form `"N" (tag_id id)` once, the quoted name after.
  const render = (row: readonly Named[], names: NameRegistry) => {
    let reg = names;
    const parts = row.map((n) => {
      if (reg.canShorten(n)) return `"${n.name}"`;
      reg = reg.introduce(n);
      return `"${n.name}" (tag_id ${n.id})`;
    });
    return { text: parts.join(", "), names: reg };
  };
  it("item 0 prints full forms even for seeded names; later items shorten what the seed and item 0 introduced", () => {
    const seed = NameRegistry.empty().introduce(ann);
    const items = namedItems([[ann, bob], [ann, bob]], render, { firstFull: true, resumed: false, seed });
    expect(items.map((i) => i.text)).toEqual(['"Ann" (tag_id a1), "Bob" (tag_id b1)', '"Ann", "Bob"']);
  });
  it("a resumed item 0 introduces nothing", () => {
    const items = namedItems([[bob], [ann, bob]], render, { firstFull: true, resumed: true, seed: NameRegistry.empty().introduce(ann) });
    expect(items.map((i) => i.text)).toEqual(['"Bob" (tag_id b1)', '"Ann", "Bob" (tag_id b1)']);
  });
  it("a resumed item 0 still counts its names for collisions: a later item does not shorten another id of the same name", () => {
    const ann2 = t("a2", "Ann");
    const items = namedItems([[ann], [ann2], [ann2]], render, { firstFull: true, resumed: true, seed: NameRegistry.empty() });
    expect(items.map((i) => i.text)).toEqual(['"Ann" (tag_id a1)', '"Ann" (tag_id a2)', '"Ann" (tag_id a2)']);
  });
  it("is pure: the same rows give the same items", () => {
    const rows = [[ann], [bob], [ann, bob]];
    const opts = { firstFull: true as const, resumed: false, seed: NameRegistry.empty() };
    expect(namedItems(rows, render, opts)).toEqual(namedItems(rows, render, opts));
  });
});

// test/render/names.test.ts — name registry and the namesOnce helper (spec §4).
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { NameRegistry, nameKey, shortable, type Named } from "../../src/render/names";
import { checkNamesOnce } from "../support/namesOnce";

const u = (id: string, name: string): Named => ({ kind: "user", id, name });

describe("NameRegistry", () => {
  it("shortens only after introduction, and does not mutate", () => {
    const a = u("1", "paulfchristiano");
    const r0 = NameRegistry.empty();
    const r1 = r0.introduce(a);
    expect(r0.canShorten(a)).toBe(false);
    expect(r1.canShorten(a)).toBe(true);
  });
  it("refuses both ids once two share a name", () => {
    const a = u("1", "Alex Turner"), b = u("2", "Alex Turner");
    const r = NameRegistry.empty().introduce(a).introduce(b);
    expect(r.canShorten(a)).toBe(false);
    expect(r.canShorten(b)).toBe(false);
  });
  it("compares names case-folded with spaces collapsed", () => {
    const a = u("1", "Alex  turner"), b = u("2", "alex turner");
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
  it("flags a short name with no earlier full form, in every person and tag slot", () => {
    expect(checkNamesOnce('• "T" — "Ann Lee" (user_slug ann)\n  tags (relevance): "Ann Lee" (tag_slug x)')).toEqual([]);
    const bad = '• "T" — "Ann Lee" (user_slug ann_lee)\n  x\n• "U" — "Bob"\n  y\nRequest: user → "Ann Lee" (user_slug ann_lee)';
    expect(checkNamesOnce(bad)).toEqual(['short name "Bob" has no labelled full form before it']);
    // short before its full form
    expect(checkNamesOnce('• "T" — "Ann Lee"\nRequest: user → "Ann Lee" (user_slug ann_lee)')).toHaveLength(1);
  });
  it("catches never-introduced names in compact records, comment headers, outlines, revisions and tag lists", () => {
    const cases = [
      '• "T" — "A" (user_slug a), "B" +7 · post_id X · tags "Tg" (tag_slug t), "Tg2"',
      '▶ "Zoe" · 2024-01-01 12:00 · karma 3 · comment_id c1',
      '▶ T1 · "Zoe" · 2024-01-01 12:00 · comment_id c1',
      '## T1 · root by "Zoe" · comment_id c1',
      'T1 · "Zoe" · comment_id c1 · karma 3',
      '• revision_id r · v2 · 2024 · by "Zoe"',
      '  tags (relevance): "Tg" (tag_slug t), "Tg2" (tag_slug t2), "Tg3"',
    ];
    expect(checkNamesOnce(cases[0]!).sort()).toEqual(['short name "B" has no labelled full form before it', 'short name "Tg2" has no labelled full form before it']);
    for (const c of cases.slice(1)) expect(checkNamesOnce(c), c).toHaveLength(1);
  });
  it("accepts a repeated author after introduction and never treats post titles as names", () => {
    const page = [
      '• "Ann Lee Is Wrong" — "Ann Lee" (user_slug ann) · post_id X',
      '• "Ann Lee" — "Bob" (user_slug bob)',
      '▶ "Ann Lee" · 2024-01-01 12:00 · comment_id c1',
      '## T1 · root by "Bob" · comment_id c2',
    ].join("\n");
    expect(checkNamesOnce(page)).toEqual([]);
    expect(checkNamesOnce('1. "Just A Title" — no one\n  "Just A Title" again')).toEqual([]);
  });
});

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
  it("flags a short name with no earlier full form, and listed unlabelled names", () => {
    const bad = '• "Ann Lee" first\nRequest: user → "Ann Lee" (user_slug ann_lee)';
    expect(checkNamesOnce(bad)).toHaveLength(1);
    expect(checkNamesOnce('• "Ann Lee" only')).toEqual([]);
    expect(checkNamesOnce('• "Ann Lee" only', ["Ann Lee"])).toHaveLength(1);
  });
});

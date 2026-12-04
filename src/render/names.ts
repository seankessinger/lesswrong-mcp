// src/render/names.ts — per-page name registry (spec §4 "Name once per reply").
// Pure and immutable: every `introduce` returns a new registry, because the renderer
// calls some page functions more than once. A name may print short (quoted name only)
// only after a full labelled form of that same id was printed, only if it is plain
// ASCII with no id-label word, and only while no other id has printed the same name.
// Masked people and hidden items have no `Named`; callers print them unchanged.
// A name printed in full outside a compact record (a head line, a fixed item, a resumed item 0) is `seen`: it counts for
// collisions only, so another id of the same name never prints short beside it, and it is never itself shortened.
// `namedItems` threads one registry through a page's items (spec §4): item 0 always prints full forms, a resumed
// item 0 introduces nothing (its names are only seen), and later items start from the seed (the request line's labelled
// names, plus what the tool saw printed elsewhere on the page) and earlier whole items. `namedItemsWith` also returns the
// registry after each item, for a trailing block that may use the names of the items shown whole.
import type { PageItem } from "../types";

export type Named = { kind: "user" | "tag" | "post" | "sequence"; id: string; name: string };

const LABEL_WORDS = [
  "user_slug", "user_id", "post_id", "tag_slug", "tag_id", "sequence_id",
  "comment_id", "revision_id", "lens_slug", "summary_id", "collection_slug",
];

/** True only for printable ASCII with no `(`, `"`, `\` and no id-label word. */
export function shortable(name: string): boolean {
  if (!/^[\x20-\x7e]*$/.test(name)) return false;
  if (/[("\\]/.test(name)) return false;
  return !LABEL_WORDS.some((w) => name.includes(w));
}

/** Lower case, spaces collapsed, trimmed. */
export function nameKey(name: string): string {
  return name.toLowerCase().replace(/\s+/g, " ").trim();
}

const entityKey = (n: Named): string => `${n.kind}\u0000${n.id}`;

export class NameRegistry {
  private constructor(
    private readonly introduced: ReadonlySet<string>,
    private readonly idsByName: ReadonlyMap<string, ReadonlySet<string>>,
  ) {}

  static empty(): NameRegistry {
    return new NameRegistry(new Set(), new Map());
  }

  /** Records that a full labelled form of `n` was printed. */
  introduce(n: Named): NameRegistry {
    const introduced = new Set(this.introduced).add(entityKey(n));
    const idsByName = new Map(this.idsByName);
    const key = nameKey(n.name);
    idsByName.set(key, new Set(idsByName.get(key) ?? []).add(entityKey(n)));
    return new NameRegistry(introduced, idsByName);
  }

  /** Records that `n` was printed in full where it cannot be shortened later: it counts for collisions, and introduces nothing. */
  seen(n: Named): NameRegistry {
    const idsByName = new Map(this.idsByName);
    const key = nameKey(n.name);
    idsByName.set(key, new Set(idsByName.get(key) ?? []).add(entityKey(n)));
    return new NameRegistry(this.introduced, idsByName);
  }

  /** Every name `other` holds, as `seen`: for collisions only. */
  seenFrom(other: NameRegistry): NameRegistry {
    const idsByName = new Map(this.idsByName);
    for (const [key, ids] of other.idsByName) idsByName.set(key, new Set([...(idsByName.get(key) ?? []), ...ids]));
    return new NameRegistry(this.introduced, idsByName);
  }

  canShorten(n: Named): boolean {
    if (!this.introduced.has(entityKey(n)) || !shortable(n.name)) return false;
    return (this.idsByName.get(nameKey(n.name))?.size ?? 0) === 1;
  }
}

/** `names` with each of `printed` seen (`NameRegistry.seen`). */
export function seenAll(names: NameRegistry, printed: Iterable<Named>): NameRegistry {
  let r = names;
  for (const n of printed) r = r.seen(n);
  return r;
}

export interface NamedItemsOpts {
  /** Item 0 is rendered with an empty registry, so it prints full forms throughout and its text is the same on every page. */
  firstFull: true;
  /**
   * Item 0 resumes inside its text (`from > 0`): its full forms may lie before the cut, so it introduces nothing; its names
   * are seen, for collisions.
   */
  resumed: boolean;
  /** The names the Request line printed with a labelled id, and those the page prints in full elsewhere, seen. */
  seed: NameRegistry;
}

/**
 * A page's items, each rendered once in order with the registry its place allows: item 0 with `NameRegistry.empty()`;
 * items 1 and later with `seed` plus what item 0 (when not resumed) and the items between introduced. Pure: the same rows
 * give the same items, so a renderer may build them again. What item 0 introduces is found by rendering it against
 * `seed` too and keeping only the registry (it introduces the same entities whatever it may shorten); a resumed item 0's
 * names, all of them printed in full, are seen.
 */
export function namedItems<T>(
  rows: readonly T[],
  render: (row: T, names: NameRegistry) => { text: string; names: NameRegistry },
  opts: NamedItemsOpts,
): PageItem[] {
  return namedItemsWith(rows, render, opts).items;
}

/**
 * `namedItems`, with the registry after each item: `after[k]` holds what the seed and items 0 to k − 1 introduced (`after[0]` is
 * the seed), so a block printed after the items (a trailing outline) can use the names of the items shown whole.
 */
export function namedItemsWith<T>(
  rows: readonly T[],
  render: (row: T, names: NameRegistry) => { text: string; names: NameRegistry },
  opts: NamedItemsOpts,
): { items: PageItem[]; after: NameRegistry[] } {
  let names = opts.seed;
  const after = [names];
  const items = rows.map((row, i) => {
    if (i > 0) {
      const r = render(row, names);
      names = r.names;
      after.push(names);
      return { text: r.text };
    }
    const full = render(row, NameRegistry.empty());
    names = opts.resumed ? opts.seed.seenFrom(full.names) : render(row, opts.seed).names;
    after.push(names);
    return { text: full.text };
  });
  return { items, after };
}

// src/render/names.ts — per-page name registry (spec §4 "Name once per reply").
// Pure and immutable: every `introduce` returns a new registry, because the renderer
// calls some page functions more than once. A name may print short (quoted name only)
// only after a full labelled form of that same id was printed, only if it is plain
// ASCII with no id-label word, and only while no other id has printed the same name.
// Masked people and hidden items have no `Named`; callers print them unchanged.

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

  canShorten(n: Named): boolean {
    if (!this.introduced.has(entityKey(n)) || !shortable(n.name)) return false;
    return (this.idsByName.get(nameKey(n.name))?.size ?? 0) === 1;
  }
}

import { describe, expect, it } from "vitest";
import type { RawRevRow } from "../../src/types";
import { createHarness } from "../support/harness";
import { gqlEntry, rawPostCard, rawRevRow, searchEntry } from "../support/builders";

function onePost(id: string, postedAt: string, form: string, body: string, rows: { id: string; ms: number; text: string; updateType?: RawRevRow["updateType"] }[]) {
  const posted = Date.parse(postedAt);
  const row = (r: (typeof rows)[number]) => ({ _id: r.id, version: `1.${rows.indexOf(r)}.0`, editedAt: new Date(posted + r.ms).toISOString(), updateType: r.updateType === undefined ? "minor" as const : r.updateType });
  return createHarness({ families: [], extra: [
    searchEntry({ index: "posts_oldest_first", query: `"${form}"` }, { hits: [{ objectID: id, _id: id, title: "A post", postedAt, body }], nbHits: 1 }, "first_use.snapshot_readline"),
    searchEntry({ index: "comments_oldest_first" }, { hits: [], nbHits: 0 }, "first_use.snapshot_readline"),
    gqlEntry({ root: "posts", view: "default" }, { results: [rawPostCard({ _id: id, title: "A post", postedAt, af: false, tags: [] })] }, "first_use.snapshot_readline"),
    gqlEntry({ root: "revisions", view: "revisionsOnDocument", terms: { documentId: id, before: new Date(posted + 5001).toISOString() } }, { results: [row(rows[0]!)], totalCount: 1 }, "first_use.snapshot_readline"),
    gqlEntry({ root: "revisions", view: "revisionsOnDocument", terms: { documentId: id, after: new Date(posted + 5000).toISOString() } },
      { results: rows.slice(1).reverse().map((r) => rawRevRow({ ...row(r), documentId: id, collectionName: "Posts" })), totalCount: rows.length - 1 }, "first_use.snapshot_readline"),
    ...rows.map((r) => gqlEntry({ root: "revision", id: r.id }, { result: { ...row(r), documentId: id, fieldName: "contents", wordCount: 3, markdown: r.text } }, "first_use.snapshot_readline")),
  ] });
}

describe("first_use pointer for a 2019-snapshot verdict", () => {
  it("does not call the 2019 snapshot 'the published text'", async () => {
    const h = onePost("PreImportPost0001", "2010-01-29T12:00:00.000Z", "early phrase", "The early phrase.", [
      { id: "PreImportRev00001", ms: 0, text: "The early phrase.", updateType: null },
    ]);
    const out = await h.call("first_use", { forms: ["early phrase"] });
    console.log(out.text);
    expect(out.text).toContain("Earliest verified:");
    expect(out.text).toContain("original wording not recorded");
    expect(out.text).not.toContain("Read the published text");
  });
});

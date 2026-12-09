// A purged spam account (`deleteContent`) or a deleted one is refused by get_user, so no author line names it either: not as a
// post's author or coauthor, a comment's author or a sequence's owner
// (revision editors and the other lines go through the same `authorOf`, tested in test/domain/visibility.test.ts).
import { describe, expect, it } from "vitest";
import { toCommentRecord } from "../../src/domain/comments";
import { toSequenceRecord } from "../../src/domain/sequences";
import { createHarness, expectClean } from "../support/harness";
import { gqlEntry, rawCommentList, rawPostCard, rawSeqCard, rawUserRef } from "../support/builders";
import type { FixtureEntry } from "../support/fixtures";
import type { RawPostCard } from "../../src/types";

const PURGED = rawUserRef({ _id: "purgedSpammer0001", slug: "purged-spammer", displayName: "PLANTED-purged-name", deleteContent: true });
const DELETED = rawUserRef({ _id: "deletedAccount001", slug: "deleted-account", displayName: "PLANTED-deleted-name", deleted: true });
const LEAK = /purgedSpammer0001|purged-spammer|PLANTED-purged-name|deletedAccount001|deleted-account|PLANTED-deleted-name/;

const card = (id: string, o: Partial<RawPostCard>) => rawPostCard({ _id: id, title: `Title ${id}`, slug: id.toLowerCase(), postedAt: "2024-05-01T00:00:00.000Z",
  baseScore: 50, af: false, frontpageDate: "2024-05-02T00:00:00.000Z", contents: { plaintextDescription: "An excerpt." }, ...o });
const view = (results: RawPostCard[]): FixtureEntry[] => [
  gqlEntry({ root: "posts", view: "new", terms: { sortedBy: "new" }, offset: 0 }, { results, totalCount: null }, "purgedAuthors"),
  gqlEntry({ root: "posts", view: "new", terms: { sortedBy: "new" } }, { results: [], totalCount: 0 }, "purgedAuthors")];

describe("purged and deleted accounts in author lines", () => {
  it("a post line names neither a purged author nor a deleted coauthor; the post itself is listed", async () => {
    const h = createHarness({ families: ["posts", "lists", "users", "tags"], extra: view([
      card("purgedAuthorPost1", { userId: PURGED._id, user: PURGED, coauthors: [DELETED] }),
    ]) });
    const out = (await h.call("list_posts", { sort: "new" })).text;
    expect(out).toContain("post_id purgedAuthorPost1");
    expect(out).toContain("account not publicly visible");
    expect(out).not.toMatch(LEAK);
    expectClean(h);
  });

  it("a comment's author and a sequence's owner are not named", () => {
    const comment = toCommentRecord(rawCommentList({ userId: PURGED._id, user: PURGED }));
    expect(comment.author).toStrictEqual({ kind: "none", why: "account not publicly visible" });
    const seq = toSequenceRecord(rawSeqCard({ user: DELETED }));
    expect(seq.author).toStrictEqual({ kind: "none", why: "account not publicly visible" });
    expect(JSON.stringify([comment, seq])).not.toMatch(LEAK);
  });
});

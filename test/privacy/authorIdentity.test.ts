// Author identity across tools: purged and deleted accounts are never named, whether as a reactor, a user filter or an owner.
import { describe, it, expect } from "vitest";
import { createHarness, expectClean } from "../support/harness";
import { gqlEntry, rawPostFull, rawSeqCard, rawUserCard, rawUserRef, withExtra } from "../support/builders";

const families = ["posts", "comments", "tags", "users"] as const;
const ALICE = rawUserRef({ _id: "aliceUserId000001", slug: "alice", displayName: "Alice", deleted: false, deleteContent: false });

function reactedPost(o: Record<string, unknown>, reacts: { userId: string; displayName: string; reactType: string }[]) {
  return withExtra(rawPostFull({
    _id: "idReactsPost00001", title: "A Reacted Post", slug: "a-reacted-post", af: false,
    baseScore: 8, voteCount: 6, afBaseScore: 0, user: ALICE, userId: ALICE._id,
    extendedScore: { reacts: { insightful: reacts } }, ...o,
  } as never), { afVoteCount: 0 });
}

describe("author identity across tools", () => {
  it("get_reactions names a purged reactor (deleteContent) as account not publicly visible", async () => {
    const post = reactedPost({}, [
      { userId: "purgedSpammer0001", displayName: "PLANTED-purged", reactType: "created" },
      { userId: "bobUserId00000001", displayName: "Bob", reactType: "seconded" },
    ]);
    const purged = rawUserCard({ _id: "purgedSpammer0001", slug: "purged-spammer", displayName: "PLANTED-purged", deleted: false, deleteContent: true });
    const bob = rawUserCard({ _id: "bobUserId00000001", slug: "bob", displayName: "Bob", deleted: false, deleteContent: false });
    const h = createHarness({ families, extra: [
      gqlEntry({ root: "post", id: "idReactsPost00001" }, { result: post }, "authorIdentity"),
      gqlEntry({ root: "users", view: "usersByUserIds", terms: { userIds: ["purgedSpammer0001", "bobUserId00000001"] }, limit: 2 }, { results: [purged, bob] }, "authorIdentity"),
    ] });
    const out = (await h.call("get_reactions", { post: "idReactsPost00001" })).text;
    expect(out).toContain('insightful 2 — added by account not publicly visible; seconded by "Bob" (user_slug bob)');
    expect(out).not.toMatch(/purged/i);
    expectClean(h);
  });

  it("a purged account (deleteContent, not deleted) given as user by slug is refused by get_user and list_comments, unnamed", async () => {
    const purgedSlug = gqlEntry({ root: "GetUserBySlug", args: { slug: "purged-spammer" } },
      rawUserCard({ _id: "purgedSpammer0001", slug: "purged-spammer", displayName: "PLANTED-purged", deleted: false, deleteContent: true }), "authorIdentity");
    for (const [tool, args] of [["get_user", { user: "purged-spammer" }], ["list_comments", { user: "purged-spammer" }], ["list_sequences", { user: "purged-spammer" }], ["get_comments", { post: "uMQ3cqWDPHhjtiesc", user: "purged-spammer" }]] as const) {
      const h = createHarness({ families: ["posts", "comments", "joins", "users", "tags", "lists", "sequences"], extra: [purgedSlug] });
      const out = (await h.call(tool, args)).text;
      expect(out, tool).toMatch(/^Error \(not_found\): No publicly visible user has the slug "purged-spammer"/);
      expect(out, tool).not.toContain("PLANTED");
      expect(out, tool).not.toContain("purgedSpammer0001");
    }
  });

  it("get_sequence's header names a deleted owner as account not publicly visible", async () => {
    const seq = rawSeqCard({ _id: "idSeqDeletedOwn01", title: "Owned by a deleted account",
      user: rawUserRef({ _id: "deletedAccount001", slug: "deleted-account", displayName: "PLANTED-deleted", deleted: true, deleteContent: false }) });
    const h = createHarness({ families: ["posts", "sequences", "users", "tags"], extra: [
      gqlEntry({ root: "sequence", id: "idSeqDeletedOwn01" }, { result: seq }, "authorIdentity"),
      gqlEntry({ root: "chapters", view: "SequenceChapters", terms: { sequenceId: "idSeqDeletedOwn01" }, limit: 500 }, { results: [] }, "authorIdentity"),
      gqlEntry({ root: "getSequenceStats", args: { sequenceId: "idSeqDeletedOwn01" } }, { totalWordCount: 10, totalReadTime: 1 }, "authorIdentity"),
    ] });
    const out = (await h.call("get_sequence", { sequence: "idSeqDeletedOwn01" })).text;
    expect(out).toContain('Sequence "Owned by a deleted account" — account not publicly visible');
    expect(out).not.toMatch(/PLANTED|deleted-account|deletedAccount001/);
  });
});

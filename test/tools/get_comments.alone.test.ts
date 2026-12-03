import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";
import { printedCursor } from "../support/requests";
import { smallAgiRuinForest, gqlEntry, rawCommentList, rawCommentRef, rawCommentTree, rawPostRef } from "../support/builders";

const FAMS = ["posts", "comments", "joins", "users", "tags"] as const;
const POST = "uMQ3cqWDPHhjtiesc";

describe("get_comments: a comment shown alone and cut by max_tokens", () => {
  it("gives a cursor that shows the rest of it, to its last word", async () => {
    const words = Array.from({ length: 4000 }, (_, i) => `w${i}`).join(" ");
    const late = rawCommentTree({ _id: "lateReply00000001", postId: POST, af: false, parentCommentId: "rootAnn0000000001", topLevelCommentId: "rootAnn0000000001",
      postedAt: "2022-07-01T00:00:00.000Z", extendedScore: null, contents: { wordCount: 4000, markdown: words } });
    const h = createHarness({ families: FAMS, extra: [
      gqlEntry({ root: "comment", id: late._id }, { result: rawCommentList({ ...late, post: { ...rawPostRef(), debate: false }, tag: null, parentComment: rawCommentRef({ _id: "rootAnn0000000001" }) }) }, "late"),
      ...smallAgiRuinForest(),
    ] });
    // The discussion is read (and kept) first, so the reply posted since is not in it: it is shown alone.
    await h.call("get_comments", { post: POST });
    let text = (await h.call("get_comments", { comment: late._id, max_tokens: 2000 })).text;
    expect(text).toMatch(/continues: about [\d,]+ more words; use the cursor/);
    const seen = [text];
    for (let i = 0; i < 10; i += 1) {
      const cursor = printedCursor(text);
      if (cursor === undefined) break;
      expect(text).toContain("next: the rest of comment_id lateReply00000001");
      text = (await h.call("get_comments", { cursor, max_tokens: 2000 })).text;
      seen.push(text);
    }
    expect(seen.length).toBeGreaterThan(1);
    expect(seen.at(-1)).toContain("End of results.");
    const all = seen.join("\n");
    for (const w of ["w0 ", "w1000 ", "w2000 ", "w3000 ", "w3999"]) expect(all).toContain(w);
  });
});

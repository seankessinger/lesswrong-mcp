// What the get_comments description says Position and sort active count, checked against what the tool does.
import { describe, expect, it } from "vitest";
import { tool } from "../../src/tools/get_comments";
import { createHarness } from "../support/harness";
import { forestEntries, rawCommentTree, smallAgiRuinForest } from "../support/builders";

const FAMS = ["posts", "comments", "joins", "users", "tags"] as const;
const GLM = "R5g8YT25G9DXJJ48n";

describe("get_comments: the description's Position and active wording", () => {
  it("with match, Position counts the matching comments, and the description says so", async () => {
    const h = createHarness({ families: FAMS, extra: smallAgiRuinForest() });
    const out = (await h.call("get_comments", { post: "uMQ3cqWDPHhjtiesc", match: "reply" })).text;
    expect(out.split("\n").find((l) => l.startsWith("Position: "))).toMatch(/^Position: comments /);
    expect(/Position and ranks count the threads[^.]*\./.exec(tool.description)?.[0]).toContain("with match: the matching comments");
  });

  it("sort active ranks by a thread's newest comment, its root included, as the description says", async () => {
    const rows = [
      rawCommentTree({ _id: "actOldRoot0000001", postId: GLM, af: false, extendedScore: null, postedAt: "2025-01-01T00:00:00.000Z" }),
      rawCommentTree({ _id: "actReply000000001", postId: GLM, af: false, extendedScore: null, parentCommentId: "actOldRoot0000001", topLevelCommentId: "actOldRoot0000001", postedAt: "2025-01-05T00:00:00.000Z" }),
      rawCommentTree({ _id: "actNewLoneRoot001", postId: GLM, af: false, extendedScore: null, postedAt: "2025-01-10T00:00:00.000Z" }),
    ];
    const h = createHarness({ families: FAMS, extra: forestEntries({ post: GLM }, rows) });
    const out = (await h.call("get_comments", { post: GLM, sort: "active" })).text;
    // A thread header is followed by its root's line, which carries the root's id (spec §5).
    const lines = out.split("\n");
    const order = lines.flatMap((l, i) => (l.startsWith("## ") ? [/comment_id (\w{17})/.exec(lines[i + 1]!)![1]] : []));
    expect(order[0]).toBe("actNewLoneRoot001");
    expect(tool.description).toContain("active (its most recent comment)");
  });
});

// get_comments: with `comment` the header gives the thread's rank, not a comment count; a description that speaks of the header must say so.
import { expect, it } from "vitest";
import { tool } from "../../src/tools/get_comments";
import { createHarness } from "../support/harness";
import { smallAgiRuinForest } from "../support/builders";

const FAMS = ["posts", "comments", "joins", "users", "tags"] as const;

it("with comment, the header gives what the description says it gives", async () => {
  const h = createHarness({ families: FAMS, extra: smallAgiRuinForest() });
  const out = (await h.call("get_comments", { comment: "replyC00000000001" })).text;
  const head = out.split("\n## ")[0]!;
  expect(head).toContain("thread 1 of 3 by top");
  const sentence = /The header gives[^.]*\./.exec(tool.description)?.[0] ?? "";
  // The description no longer describes the header (the header states its counts); if it ever does again, the claim must hold.
  if (sentence === "") return;
  // Either the header has a comment count, or the description's sentence leaves comment out.
  const headerCounts = /\bCounted: /.test(head);
  const qualified = /comment/.test(sentence.replace(/comments listed/, "")) && /not with comment|with comment/.test(sentence);
  expect(headerCounts || qualified, `header:\n${head}\nsentence: ${sentence}`).toBe(true);
});

import { describe, expect, it } from "vitest";
import { tool as getComments } from "../../src/tools/get_comments";
import { tool as getTag } from "../../src/tools/get_tag";
import { createHarness } from "../support/harness";
import { forestEntries, glmComments } from "../support/builders";

// match reads punctuation as a space in every tool that has it; each description says so, as get_post's and get_history's do.
describe("match: the descriptions say how it reads punctuation", () => {
  it("get_comments and get_tag state the rule", () => {
    expect(getComments.description).toContain('as whole words (case and accents ignored, punctuation read as a space, so "GPT-4" also finds "GPT-4.5")');
    expect(getTag.description).toContain("as whole words, case and accents ignored, punctuation read as a space)");
  });

  it("get_comments matches as its description says: GPT-4 finds GPT-4.5", async () => {
    const post = "R5g8YT25G9DXJJ48n";
    const rows = glmComments(2).map((c, i) => ({ ...c, contents: { wordCount: 6, markdown: ["GPT-4.5 is better at this.", "Nothing relevant here at all."][i]! } }));
    const h = createHarness({ families: ["posts", "comments", "joins", "users", "tags"], extra: forestEntries({ post }, rows) });
    const out = (await h.call("get_comments", { post, match: "GPT-4" })).text;
    expect(out).toContain('1 of 2 comments contain "GPT-4".');
  });
});

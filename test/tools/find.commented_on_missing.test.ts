import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";
import { paulCommentsOnAgiRuin } from "../support/builders";

const FAMS = ["posts", "users", "tags", "sequences", "search", "comments"] as const;

describe("find commented_on naming no post", () => {
  it("does not say the post exists but is hidden when no post opens by that slug", async () => {
    const h = createHarness({ families: FAMS, extra: paulCommentsOnAgiRuin() });
    const out = (await h.call("find", { items: [{ kind: "user", query: "Paul Christiano", commented_on: "agi-ruin-a-list-of-lethalitiez" }] })).text;
    expect(out).not.toContain("that post is not publicly visible");
    expect(out).toContain("commented_on ignored: no publicly visible post opens by that id or slug");
  });
});

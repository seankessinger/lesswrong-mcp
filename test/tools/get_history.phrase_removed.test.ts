import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";

const LEAN = "zHhGa3iQBQcdSifFL";

describe("get_history phrases: a phrase present at publication and gone from the current text", () => {
  it("the verdict should not leave the caller to assume it is still there", async () => {
    const h = createHarness({ families: ["posts", "comments", "tags", "revisions", "users"] });
    const out = await h.call("get_history", { post: LEAN, phrases: ["small kernel"] });
    // The original holds "It has a small kernel."; the current text holds "It has a small trusted kernel."
    expect(out.text).toContain('"small kernel": present at publication');
    // Right behaviour (the description: "checks each phrase separately in the original and the current text"): say it is not in the current text.
    expect(out.text).toMatch(/"small kernel": present at publication[^\n]*not in the current text/);
  });
});

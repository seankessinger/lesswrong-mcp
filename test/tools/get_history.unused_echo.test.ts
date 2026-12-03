import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";

const FAMILIES = ["posts", "comments", "tags", "revisions", "users"] as const;

describe("get_history: sort and limit given with revision or phrases", () => {
  it("the echo names a given sort and limit and says they are not applied (as get_post's include_body echo does)", async () => {
    const h = createHarness({ families: FAMILIES });
    const out = await h.call("get_history", { post: "zHhGa3iQBQcdSifFL", revision: "current", sort: "old", limit: 3 });
    expect(out.isError).toBe(false);
    const echo = out.text.split("\n")[1]!;
    expect(echo).toContain("sort old (not applied with revision)");
    expect(echo).toContain("limit 3 (not applied with revision)");
  });
  it("without them, the echo leaves sort and limit out", async () => {
    const h = createHarness({ families: FAMILIES });
    const out = await h.call("get_history", { post: "zHhGa3iQBQcdSifFL", revision: "current" });
    expect(out.isError).toBe(false);
    expect(out.text.split("\n")[1]).not.toMatch(/sort|limit/);
  });
});

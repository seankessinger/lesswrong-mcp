import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";

// One Arbital relation lookup fails with a forum error (not a missing or hidden page): the relation cannot be shown, and the
// page says so with a Partial line, and the "Related Arbital pages" line is not silently shortened.
describe("get_tag Arbital lookup error", () => {
  it("a forum error on one ar alias prints a Partial line for that relation", async () => {
    const h = createHarness({
      families: ["tags", "lists", "joins", "posts", "users"],
      extra: [{ source: "arbital alias error", match: { root: "tag", id: "ArbReqPage000001x" }, error: { message: "Something went wrong" } } as never],
    });
    const out = await h.call("get_tag", { tag: "bayes-rule" });
    expect(out.isError).toBe(false);
    expect(out.text).not.toContain('requires "Probability"');   // the lookup failed
    expect(out.text).toContain("Partial: related Arbital pages unavailable");
  });
});

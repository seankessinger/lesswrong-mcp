import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";

// One Arbital relation lookup fails with a forum error (not a missing or hidden page): the relation cannot be shown, and the
// page says so with a Partial line instead of cutting the "Related Arbital pages" line short without a word.
describe("get_tag Arbital lookup error", () => {
  it("a forum error on one ar alias says so (Partial line) instead of dropping the relation silently", async () => {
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

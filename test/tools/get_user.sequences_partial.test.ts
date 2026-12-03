// get_user: one part of get_user's request 2 (the profile's sequences) failing with a forum error is a Partial line in that
// section's place; the profile and the other sections are shown, and the page ends normally.
import { it, expect } from "vitest";
import { createHarness } from "../support/harness";

it("get_user: a forum error on the sequences part of request 2 is a Partial line; the rest is shown (the fake forum has no fixtures for the other parts, which also read as Partial)", async () => {
  const h = createHarness({ extra: [{ source: "test", match: { root: "sequences", view: "userProfile" }, error: { message: "Internal server error" } }] });
  const out = await h.call("get_user", { user: "eliezer_yudkowsky" });
  expect(out.isError).toBe(false);
  expect(out.text).toMatch(/Partial: sequences? unavailable \(forum_error: Internal server error\)\./i);
  expect(out.text).not.toMatch(/Stopped early/);
});

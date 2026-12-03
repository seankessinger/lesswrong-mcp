import { expect, it } from "vitest";
import { createHarness } from "../support/harness";
import { gqlEntry } from "../support/builders";

// An empty result's period text names a timestamp bound as its instant, so a one-hour window does not read as the whole day.
it("empty list_posts over a one-hour window names the window's instants, not a whole day", async () => {
  const h = createHarness({
    families: ["posts", "lists", "users", "tags"],
    extra: [gqlEntry({ root: "posts", view: "new", terms: { sortedBy: "new" } }, { results: [], totalCount: 0 }, "test")],
  });
  const out = (await h.call("list_posts", { sort: "new", date_from: "2024-06-01T10:00:00Z", date_to: "2024-06-01T11:00:00Z" })).text;
  expect(out).toContain("No posts match");
  expect(out).not.toMatch(/posted 2024-06-01 to 2024-06-01 UTC/);
  expect(out).toContain("posted 2024-06-01T10:00:00.000Z to 2024-06-01T11:00:00.000Z UTC");
});

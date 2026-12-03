import { expect, it } from "vitest";
import { createHarness } from "../support/harness";
import { CAVEAT } from "../../src/render/messages";
const FAMILIES = ["users", "posts", "comments", "lists", "revisions", "tags", "sequences"] as const;
// A page cut before the wiki-edit section carries only the caveats of the sections it shows.
it("a page without wiki edits does not carry the change-count caveat", async () => {
  const h = createHarness({ families: FAMILIES });
  const out = await h.call("get_user", { user: "axel-hojmark", limit: 3, max_tokens: 2000 });
  expect(out.text).not.toContain("Recent wiki edits:");
  expect(out.text).not.toContain(CAVEAT["C-CHANGEMETRICS"]);
});

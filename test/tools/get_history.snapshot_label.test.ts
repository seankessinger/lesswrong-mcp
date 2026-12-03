import { expect, it } from "vitest";
import { createHarness } from "../support/harness";
import { gqlEntry, rawRevRow } from "../support/builders";

// get_history's version list labels a pre-2019 post's 2019 import snapshot "Original (as published)", though the
// page's own C-PRE2019 note says earlier wording was not kept, the phrase verdict says "original wording not recorded", and
// first_use does not call that row the published text.
const FAMILIES = ["posts", "comments", "tags", "revisions", "users"] as const;
it("a pre-2019 post's original line does not call its import snapshot the published version", async () => {
  // A real snapshot row: a 24-hex ObjectId, updateType null, dated to the original posting time.
  const snap = rawRevRow({ _id: "5c6a1f2b3d4e5f6a7b8c9d0e", documentId: "PreNineteenPost01", collectionName: "Posts", version: "1.0.0", editedAt: "2010-03-13T12:00:00.000Z", updateType: null, commitMessage: null, changeMetrics: { added: 900, removed: 0 }, wordCount: 150 });
  const h = createHarness({ families: FAMILIES, extra: [
    gqlEntry({ root: "revisions", view: "revisionsOnDocument", terms: { documentId: "PreNineteenPost01", fieldName: "contents" }, offset: 0 }, { results: [snap], totalCount: 1 }, "snapshot"),
  ] });
  const out = await h.call("get_history", { post: "PreNineteenPost01" });
  expect(out.isError).toBe(false);
  expect(out.text).toContain("2019 import snapshot");
  expect(out.text).not.toContain("Original (as published)");
});

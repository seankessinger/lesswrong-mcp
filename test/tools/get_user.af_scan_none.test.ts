import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";
import { axelAfOnlyEntries, gqlEntry, rawCommentLight } from "../support/builders";

const AXEL = "EE3myGHTpvb8h9hb5";
const FAMILIES = ["users", "posts", "comments", "lists", "revisions", "tags", "sequences"] as const;

describe("get_user af_only, full 500-row scan with no AF comment", () => {
  it("the comments section's empty line names the hand-off, not 'the cursor' of this page", async () => {
    const id = (n: number) => `AxelScan${String(n).padStart(9, "0")}`;
    const at = (n: number) => new Date(Date.parse("2026-10-20T00:00:00.000Z") - n * 3_600_000).toISOString();
    const light = (n: number) => rawCommentLight({ _id: id(n), af: false, userId: AXEL, postedAt: at(n) });
    const h = createHarness({ families: FAMILIES, extra: [
      gqlEntry({ root: "comments", view: "allRecentComments", terms: { userId: AXEL, sortBy: "new" }, limit: 500 }, { results: Array.from({ length: 500 }, (_, i) => light(i + 1)) }, "get_user.af_scan_none"),
      ...axelAfOnlyEntries(),
    ] });
    const out = await h.call("get_user", { user: "axel-hojmark", limit: 3, af_only: true });
    const section = out.text.slice(out.text.indexOf("Latest comments:"), out.text.indexOf("Sequences:"));
    expect(section).not.toMatch(/on this page; continue with the cursor/);
    expect(section).toContain("Latest comments: none shown here; continue with the call below");
  });
});

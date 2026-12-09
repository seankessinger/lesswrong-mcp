import { describe, it, expect } from "vitest";
import { feed, h0 } from "../support/feeds";
import { printedCursor } from "../support/requests";
import { gqlEntry, rawPostCard } from "../support/builders";

// A whole-list feed knows its length, so its `next:` range stops at the last item, as every other whole-set tool's does.
describe("get_feed whole-list next range", () => {
  it("dialogues with 13 rows and limit 10: page 1 says next items 11–13, not 11–20", async () => {
    const dl = Array.from({ length: 13 }, (_, i) => rawPostCard({ _id: `dlgProbe${String(i).padStart(9, "0")}`, collabEditorDialogue: true }));
    const h = h0([gqlEntry({ root: "RecentlyActiveDialogues" }, { results: dl }, "get_feed.next_range")]);
    const p1 = await feed(h, { feed: "dialogues", limit: 10 });
    const footer = p1.split("\n").at(-1)!;
    const p2 = await feed(h, { cursor: printedCursor(p1)! });
    const position = p2.split("\n").find((l) => l.startsWith("Position:"));
    expect(position).toContain("items 11–13");
    expect(footer).toContain("(next: items 11–13)");
  });
});

import { describe, it, expect } from "vitest";
import { feed, h0 } from "../support/feeds";
import { printedCursor } from "../support/requests";
import { gqlEntry, rawPostCard } from "../support/builders";

// After the whole list shrank between pages, the clamped `next:` range must not run backwards.
describe("get_feed whole-list next range after the list shrank", () => {
  it("dialogues: 25 rows, limit 5, three pages, 6 earlier rows gone, page 4: next range is not inverted", async () => {
    const dl = Array.from({ length: 25 }, (_, i) => rawPostCard({ _id: `dlgShrnk${String(i).padStart(9, "0")}`, collabEditorDialogue: true }));
    const h = h0([gqlEntry({ root: "RecentlyActiveDialogues" }, { results: dl }, "get_feed.next_range_shrink")]);
    let out = await feed(h, { feed: "dialogues", limit: 5 });
    out = await feed(h, { cursor: printedCursor(out)! });
    out = await feed(h, { cursor: printedCursor(out)! });
    const cursor = printedCursor(out)!;
    h.clock.advance(15 * 60_000);
    h.forum.inject({ endpoint: "graphql", when: (b: string) => b.includes("RecentlyActiveDialogues"), times: 5,
      body: JSON.stringify({ data: { f: { results: dl.slice(6) } } }) });
    const p2 = await feed(h, { cursor });
    const footer = p2.split("\n").at(-1)!;
    const m = /next: items ([\d,]+)–([\d,]+)/.exec(footer);
    console.log(p2.split("\n").filter((l) => /Position|next|changed/.test(l)).join("\n"));
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBeLessThanOrEqual(Number(m![2]));
  });
});

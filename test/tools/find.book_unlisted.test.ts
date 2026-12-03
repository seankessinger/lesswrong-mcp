// find's book line counts the book's sequences hidden from the site's lists, as get_sequence's collection page does.
import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";

const FAMS = ["posts", "users", "tags", "sequences", "search", "comments"] as const;

describe("find book line and hidden-from-lists sequences", () => {
  it("counts the hidden sequence of a book get_sequence also counts, without naming it", async () => {
    const h = createHarness({ families: [...FAMS] });
    const seq = (await h.call("get_sequence", { sequence: "rationality" })).text;
    expect(seq).toContain("Not listed: 1 sequence in these books is hidden");
    const out = (await h.call("find", { items: [{ kind: "sequence", query: "Map and Territory" }] })).text;
    const line = out.split("\n").find((l) => l.includes('book "Map and Territory"'));
    expect(line).toBeDefined();
    // The note ends the line without parentheses, so a row's own label (when it is not the best match) reads apart from it.
    expect(line!.endsWith("; not listed: 1 sequence hidden from the site's sequence lists but opening by id")).toBe(true);
    expect(line).not.toContain("hiddenSeq00000001");
  });
});

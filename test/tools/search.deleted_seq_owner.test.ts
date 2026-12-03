import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";
import { gqlEntry, rawSeqCard, searchEntry } from "../support/builders";

// A sequence owned by a deleted account, found by a search for that person's name (the sequences index holds
// authorDisplayName). README: "An item by a deleted or purged account is treated the same way there" (left out of search/find
// when its own text holds none of the query words).
const GONE = { _id: "goneAuthorUser001", slug: "zebulon-quartermain", displayName: "Zebulon Quartermain", deleted: true, deleteContent: false };
const FAMS = ["posts", "comments", "joins", "users", "tags", "sequences", "search"] as const;
const SEQ = "goneSequence00001";
const hit = { objectID: SEQ, _id: SEQ, title: "Notes on Things", authorDisplayName: "Zebulon Quartermain", plaintextDescription: "Some essays." };
const card = rawSeqCard({ _id: SEQ, title: "Notes on Things", user: GONE as never, contents: { plaintextDescription: "Some essays." } });

describe("sequence by a deleted account matched only on the owner's name", () => {
  it("search kind sequence leaves it out", async () => {
    const h = createHarness({ families: FAMS, extra: [
      searchEntry({ index: "sequences", query: "Zebulon Quartermain" }, { hits: [hit], nbHits: 1 }, "deleted author"),
      gqlEntry({ root: "sequences", view: "default", terms: { sequenceIds: [SEQ] } }, { results: [card] }, "deleted author"),
    ] });
    const out = (await h.call("search", { kind: "sequence", query: "Zebulon Quartermain" })).text;
    console.log(out);
    expect(out).not.toContain(SEQ);
  });
  it("find sequence item leaves it out", async () => {
    const h = createHarness({ families: FAMS, extra: [
      searchEntry({ index: "sequences", query: "Zebulon Quartermain" }, { hits: [hit], nbHits: 1 }, "deleted author"),
      gqlEntry({ root: "sequences", view: "default", terms: { sequenceIds: [SEQ] } }, { results: [card] }, "deleted author"),
    ] });
    const out = (await h.call("find", { items: [{ kind: "sequence", query: "Zebulon Quartermain" }] })).text;
    console.log(out);
    expect(out).not.toContain(SEQ);
  });
});

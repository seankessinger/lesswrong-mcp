import { describe, expect, it } from "vitest";
import { createHarness } from "../support/harness";
import { gqlEntry, rawSeqCard, searchEntry } from "../support/builders";

// A sequence by a deleted account found by find's abbreviation long-form query ("LLM" -> "large language models"): its title
// holds the long form's words, so it matched on its own title, not on the owner's name, and find keeps it. The README rule (left
// out when its title holds none of the query words) is for name matches; the long form's words count as query words here.
const GONE = { _id: "goneAuthorUser001", slug: "zebulon-quartermain", displayName: "Zebulon Quartermain", deleted: true, deleteContent: false };
const FAMS = ["posts", "comments", "joins", "users", "tags", "sequences", "search"] as const;
const SEQ = "goneSequence00001";
const hit = { objectID: SEQ, _id: SEQ, title: "Notes on Large Language Models", authorDisplayName: "Zebulon Quartermain", plaintextDescription: "Essays." };
const card = rawSeqCard({ _id: SEQ, title: "Notes on Large Language Models", user: GONE as never, contents: { plaintextDescription: "Essays." } });

describe("find sequence alias hit by a deleted account", () => {
  it("is kept when its title holds the long form's words", async () => {
    const h = createHarness({ families: FAMS, extra: [
      searchEntry({ index: "sequences", query: "LLM" }, { hits: [], nbHits: 0 }, "deleted author"),
      searchEntry({ index: "sequences", query: "large language models" }, { hits: [hit], nbHits: 1 }, "deleted author"),
      gqlEntry({ root: "sequences", view: "default", terms: { sequenceIds: [SEQ] } }, { results: [card] }, "deleted author"),
    ] });
    const out = (await h.call("find", { items: [{ kind: "sequence", query: "LLM" }] })).text;
    expect(out).toContain(SEQ);
  });
});

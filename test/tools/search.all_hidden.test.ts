import { describe, it, expect } from "vitest";
import { createHarness } from "../support/harness";
import { gqlEntry, rawUserCard, searchEntry } from "../support/builders";

const FAMS = ["posts", "comments", "joins", "users", "tags", "sequences", "search"] as const;

describe("search: every hit hidden", () => {
  it("prints what the page says when the forum's only hit is not publicly visible", async () => {
    const hit = { objectID: "hiddenCmt00000001", _id: "hiddenCmt00000001", postedAt: "2025-03-01T00:00:00.000Z", body: "On xyzzyplugh." };
    const h = createHarness({ families: FAMS, extra: [
      searchEntry({ index: "comments", query: "xyzzyplugh" }, { hits: [hit], nbHits: 1 }, "hidden hit"),
      gqlEntry({ root: "comment", id: "hiddenCmt00000001" }, { result: null }, "hidden hit"),
    ] });
    const out = await h.call("search", { kind: "comment", query: "xyzzyplugh" });
    // The right behaviour: the empty line does not contradict the forum's count shown above it.
    expect(out.text).not.toMatch(/about 1 match \(the forum's loose count\)[\s\S]*No comment hits match/);
    expect(out.text).toContain("No publicly visible comment hits match: xyzzyplugh.");
  });

  it("a person hidden by the privacy rules: the line speaks of publicly visible hits", async () => {
    const id = "deletedUserHit001";
    const gone = { ...rawUserCard({ _id: id, slug: "gone-person", displayName: "Gone Person", karma: 5, deleted: true, deleteContent: false }), howOthersCanHelpMe: null, howICanHelpOthers: null };
    const h = createHarness({ families: FAMS, extra: [
      searchEntry({ index: "users", query: "Gone Person", page: 0, hitsPerPage: 10 }, { hits: [{ objectID: id, _id: id, displayName: "Gone Person" }], nbHits: 1 }, "hidden person"),
      gqlEntry({ root: "users", view: "usersByUserIds", terms: { userIds: [id] }, limit: 1 }, { results: [gone] }, "hidden person"),
    ] });
    const out = await h.call("search", { kind: "user", query: "Gone Person" });
    expect(out.text).toContain("No publicly visible user hits match: Gone Person.");
  });
});

// A hit dropped only by the name or phrase rules gets the same "publicly visible" line as a hidden one, so the line never tells
// whether a privacy-hidden hit (an anonymous item, say) matched the query.
describe("search: every hit dropped by the name or phrase rules", () => {
  it("every person name-dropped", async () => {
    const near = rawUserCard({ _id: "christianNearUsr1", slug: "christiankl", displayName: "ChristianKl", karma: 37_000, howOthersCanHelpMe: null, howICanHelpOthers: null, deleted: false, deleteContent: false });
    const h = createHarness({ families: FAMS, extra: [
      searchEntry({ index: "users", query: "Paul Christiano", page: 0, hitsPerPage: 10 }, { hits: [{ objectID: near._id, _id: near._id, displayName: near.displayName }], nbHits: 1 }, "name drop"),
      gqlEntry({ root: "users", view: "usersByUserIds", terms: { userIds: [near._id] }, limit: 1 }, { results: [near] }, "name drop"),
    ] });
    const out = (await h.call("search", { kind: "user", query: "Paul Christiano" })).text;
    expect(out).toContain("1 person the forum matched was dropped");
    expect(out).toContain("No publicly visible user hits match: Paul Christiano.");
  });
  it("every hit phrase-dropped", async () => {
    const id = "phraseDropPost001";
    const h = createHarness({ families: FAMS, extra: [
      searchEntry({ index: "posts", query: '"zorblax quux"' }, { hits: [{ objectID: id, _id: id, title: "T", postedAt: "2024-01-01T00:00:00.000Z", body: "zorblax and quux apart" }], nbHits: 1 }, "phrase drop"),
    ] });
    const out = (await h.call("search", { phrases: ["zorblax quux"] })).text;
    expect(out).toContain("1 hit matched the search but not the phrase in its own text and was dropped");
    expect(out).toContain('No publicly visible post hits match: "zorblax quux".');
  });
});

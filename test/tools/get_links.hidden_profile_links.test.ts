import { describe, it, expect } from "vitest";
import { createHarness } from "../support/harness";
import { gqlEntry, rawPostRef } from "../support/builders";

// get_links: an outgoing link to the profile of a deleted or purged account is not named.
const FAMILIES = ["posts", "lists", "tags", "sequences", "comments", "users", "revisions"] as const;
const ID = "UserLinksPost0001";
const EY = { _id: "nmk3nLpQE89dMRzzN", slug: "eliezer_yudkowsky", displayName: "Eliezer Yudkowsky", deleted: false, deleteContent: false };
const html = '<p><a href="https://www.lesswrong.com/users/gone-person">a</a> <a href="https://www.lesswrong.com/users/purged-person">b</a> <a href="https://www.lesswrong.com/users/eliezer_yudkowsky">c</a></p>';
const post = gqlEntry({ root: "post", id: ID }, { result: { ...rawPostRef({ _id: ID, title: "Profile links", slug: "profile-links", af: false }), postedAt: "2023-01-01T00:00:00.000Z", user: EY, debate: false, contents: { version: "1.0.0", html } } }, "test");
const user = (slug: string, u: Record<string, unknown>) => gqlEntry({ root: "GetUserBySlug", args: { slug } }, u, "test");

describe("get_links: outgoing profile links", () => {
  it("a deleted or purged account's profile link reads as a user link that can't be shown", async () => {
    const h = createHarness({ families: FAMILIES, extra: [post,
      user("gone-person", { _id: "goneAccount000001", slug: "gone-person", displayName: "PLANTED-gone", deleted: true, deleteContent: false }),
      user("purged-person", { _id: "purgedAccount0001", slug: "purged-person", displayName: "PLANTED-purged", deleted: false, deleteContent: true }),
      user("eliezer_yudkowsky", EY)] });
    const out = await h.call("get_links", { post: ID, direction: "outgoing" });

    expect(out.isError).toBe(false);
    expect(out.text).toContain('"Eliezer Yudkowsky" (user_slug eliezer_yudkowsky)');
    expect(out.text.split("a user link that can't be shown").length - 1).toBe(2);
    expect(out.text).not.toMatch(/PLANTED|goneAccount|purgedAccount|gone-person|purged-person/);
  });
});

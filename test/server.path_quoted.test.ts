import { expect, it } from "vitest";
import { z } from "zod";
import { P } from "../src/params/vocabulary";
import { createHarness } from "./support/harness";
import type { ToolDef } from "../src/types";

const make = (msg: string): ToolDef<{ post?: string; max_tokens: number }> => ({
  name: "get_post", title: "Stub", description: "Stub tool.",
  schema: z.strictObject({ post: P.post().optional(), max_tokens: P.maxTokens() }),
  required: ["post"],
  async run() { throw new Error(msg); },
});

it.each([
  ["ENOENT: no such file or directory, open '/Users/alice/secret/a.json'"],
  ['Cannot find module "/home/alice/lesswrong-mcp/dist/x.js"'],
  ["failed at [/Users/alice/x.ts:3:7]"],
  ["EACCES:/home/alice/x"],
  ["open ../../home/alice/x.json"],
])("a path after a quote, bracket or colon, or a relative one, is still redacted: %s", async (msg) => {
  const h = createHarness({ families: ["posts"], tools: [make(msg)] });
  const out = await h.call("get_post", { post: "uMQ3cqWDPHhjtiesc" });
  expect(out.text).not.toMatch(/alice/);
});

it("a URL and a word with a slash stay: only a single slash after a colon starts a path", async () => {
  const h = createHarness({ families: ["posts"], tools: [make("fetch https://www.lesswrong.com/posts/abc/def failed and/or EACCES:/home/alice/x")] });
  const out = await h.call("get_post", { post: "uMQ3cqWDPHhjtiesc" });
  expect(out.text).toBe("Error (internal): Unexpected failure in get_post (fetch https://www.lesswrong.com/posts/abc/def failed and/or EACCES:<path>). Please report this.");
});

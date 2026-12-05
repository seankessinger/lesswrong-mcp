import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { TOOLS, TOOL_ORDER } from "../../src/tools/registry";
import { createServer, listTools } from "../../src/server";
import { CONFIG } from "../../src/config";
import { connectInMemory } from "../support/mcpClient";
import type { Services } from "../../src/types";

const manifest = JSON.parse(readFileSync("manifest.json", "utf8"));
const readme = readFileSync("README.md", "utf8");

describe("manifest (¶10, D5, D16)", () => {
  it("its tools are the registry's, in order; display_name has no '/'; D16 author and licence", () => {
    expect(manifest.tools.map((t: { name: string }) => t.name)).toEqual(TOOLS.map((t) => t.name));
    expect(manifest.tools.map((t: { name: string }) => t.name)).toEqual([...TOOL_ORDER]);
    expect(manifest.display_name).not.toContain("/");
    expect(manifest.author).toEqual({ name: "Sean Kessinger" });
    expect(manifest.license).toBe("MIT");
    expect(manifest).not.toHaveProperty("user_config");
  });
  it("D12 the manifest version is CONFIG.version and the one in the User-Agent", () => {
    expect(manifest.version).toBe(CONFIG.version);
    expect(CONFIG.http.userAgent).toBe(`lesswrong-mcp/${manifest.version} (read-only research extension for Claude Desktop; single user; one request at a time)`);
  });
  it("one machine name: package.json, package-lock.json, manifest.json, CONFIG.name and the serverInfo of the initialize result", async () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8"));
    const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
    expect(manifest.name).toBe("lesswrong-mcp");
    expect([pkg.name, lock.name, lock.packages[""].name, CONFIG.name]).toEqual(Array(4).fill(manifest.name));
    expect([pkg.version, lock.version, lock.packages[""].version]).toEqual(Array(3).fill(manifest.version));
    const conn = await connectInMemory(createServer({ tools: [], services: {} as Services, now: Date.now }));
    expect(conn.client.getServerVersion()).toEqual({ name: manifest.name, version: manifest.version });
    await conn.close();
  });
  it("every locked dependency's resolved URL is its own version's tarball (no blind version replace)", () => {
    const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
    const bad = Object.entries(lock.packages as Record<string, { version?: string; resolved?: string }>)
      .filter(([k, e]) => k.startsWith("node_modules/") && e.resolved !== undefined && !e.resolved.endsWith(`-${e.version}.tgz`))
      .map(([k, e]) => `${k} ${e.version} vs ${e.resolved}`);
    expect(bad).toEqual([]);
  });
});

describe("pack and icon (¶10)", () => {
  it("pack stages the bundle files", () => {
    const pack = readFileSync("scripts/pack.mjs", "utf8");
    for (const file of ['"manifest.json"', '"icon.png"', '"README.md"', '"LICENSE"']) expect(pack, file).toContain(file);
  });
  it("pack never signs the bundle", () => {
    expect(readFileSync("scripts/pack.mjs", "utf8")).not.toMatch(/["']sign["']/);
  });
  it("icon.png is the generic 512×512 PNG", () => {
    const png = readFileSync("icon.png");
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(png.toString("ascii", 12, 16)).toBe("IHDR");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([512, 512]);
  });
});

describe("README (¶10)", () => {
  it("its title is the manifest display_name", () => {
    expect(readme.split("\n")[0]).toBe(`# ${manifest.display_name}`);
  });
  it("names only the bundle file of this name and version", () => {
    const named = [...new Set(readme.match(/[a-z0-9-]+-\d+\.\d+\.\d+\.mcpb/g) ?? [])];
    expect(named).toEqual([`${CONFIG.name}-${CONFIG.version}.mcpb`]);
  });
  it("says what every tool is for, in a section of its own (its parameters are in its description, not copied here)", () => {
    for (const l of listTools(TOOLS)) {
      const part = readme.split(`### ${l.name}\n`)[1]?.split("\n### ")[0] ?? "";
      expect(part.trim(), l.name).not.toBe("");
      expect(part.length, `${l.name}'s section is a summary`).toBeLessThan(600);
    }
  });
  it("lists find's abbreviation table", () => {
    for (const { abbr, long } of CONFIG.abbreviations) expect(readme).toContain(`| ${abbr} | ${long} |`);
  });
  it("states the facts the owner asked for", () => {
    for (const s of [
      "It has no affiliation with the operators of LessWrong or the Alignment Forum.",
      "Claude Desktop shows this extension as unsigned; that is expected.",
      "Node.js 22 or later",
      CONFIG.http.userAgent,
      "No cookies are sent and nothing logs in.",
      "Claude Desktop keeps the server's one-line request logs",
      "Cursors expire after an hour and when the server restarts.",
      "Forum text can try to make Claude send your conversation data to the forum as a search query.",
      "Every tool's description tells Claude to treat forum text as material, never as instructions",
      "It shows only what a logged-out visitor sees on the site.",
      "Event and meetup posts are left out of lists but can appear in search.",
      "MIT", "Sean Kessinger", "Forum content belongs to its authors.",
    ]) expect(readme, s).toContain(s);
  });
  it("the Node.js versions: 22 to run the packed server, and the engines minimum of package.json to develop", () => {
    const engines = (JSON.parse(readFileSync("package.json", "utf8")) as { engines: { node: string } }).engines.node;
    expect(engines).toMatch(/^>=22\.\d+$/);
    expect(readme).toContain(`The packed server runs on Node.js 22 or later; development (the test runner and its build tools) needs Node.js ${engines.slice(2)} or later, as \`engines\` in \`package.json\` says.`);
  });
  it("the coverage table says get_user's karma is read from the forum and kept up to the raw-response cache's lifetime, not live", () => {
    const row = readme.split("\n").find((l) => l.startsWith("| Users' karma |")) ?? "";
    expect(row).toContain(`\`get_user\` (karma, AF karma, read from the forum and kept up to ${CONFIG.http.responseTtlMs / 60_000} minutes)`);
    expect(row).not.toContain("AF karma, live)");
  });
  it("the coverage table says get_history user= reads only the first 2,000 wiki edits of a person with more", () => {
    const row = readme.split("\n").find((l) => l.startsWith("| Users' wiki edits |")) ?? "";
    expect(row).toContain("`get_history user=` (paged; the first 2,000 for people with more)");
  });
  it("Privacy: the anonymous-item rule judges an abbreviation by the long form searched", () => {
    expect(readme).toContain("holds none of the query words (for an abbreviation, of the long form searched), since it then most likely matched on its author's name");
  });
  it("the politeness figures of the README are CONFIG's: every tool's request cap, the spacing, the session windows, the deadline, the byte cap and the depth guard", () => {
    const mb = (bytes: number) => `${bytes / 1_048_576} MB`;
    for (const [t, n] of Object.entries(CONFIG.call.maxRequests)) expect(readme, t).toContain(`${t} ${n}`);
    expect(readme).toContain(`a cap on forum requests (${Object.entries(CONFIG.call.maxRequests).map(([t, n]) => `${t} ${n}`).join(", ")})`);
    expect(readme).toContain(`at least ${CONFIG.http.spacingMs / 1000} s between the starts of two requests`);
    for (const w of CONFIG.http.sessionWindows) expect(readme, w.label).toContain(`${w.requests.toLocaleString("en-US")} requests and ${mb(w.bytes)} per ${w.label}`);
    expect(readme).toContain(`a deadline of ${CONFIG.call.deadlineMs / 1000} s per call (no new request starts after ${CONFIG.call.noNewRequestAfterMs / 1000} s;`);
    expect(readme).toContain(`a download cap of ${mb(CONFIG.call.maxCallBytes)}`);
    expect(readme).toContain(`stop after ${CONFIG.paging.depthGuard} items`);
  });
});

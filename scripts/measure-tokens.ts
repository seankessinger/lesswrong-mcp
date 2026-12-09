// Offline token measurement (docs/design.md, "Measuring"): the size of tools/list (each tool's description and input schema) and of the
// replies of the golden cases named in MEASURED_CASES, all in `estimateTokens` units. Runs over the fake forum of the tests, so
// no request leaves the machine. Usage: `npm run measure` prints a table; `npm run measure -- --compare <baseline.json>` prints
// before, after and change against a saved run; `npm run measure -- --json` prints the result as JSON (how the baseline is saved).
// The harness imports `expect` from vitest, which loads fine under tsx; the tests' fetch tripwire is installed here explicitly.
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
import { estimateTokens } from "../src/render/budget";
import { listTools } from "../src/server";
import { TOOLS } from "../src/tools/registry";
import { GOLDEN } from "../test/support/goldenCases";
import { createHarness } from "../test/support/harness";
import { installTripwire } from "../test/support/tripwire";

/** The name of a case in `GOLDEN`. */
export type GoldenCaseRef = string;

/** The cases whose replies are measured: the hand-made cases added for the rules in docs/design.md, then golden cases those rules shorten. */
export const MEASURED_CASES: readonly GoldenCaseRef[] = [
  "list_posts ten authors",
  "list_posts ten posts",
  "get_sequence shared coauthors",
  "find five titles best match",
  "get_post long header section",
  "get_feed recent_discussion same post",
  "get_history two-word edit",
  "get_comments many signals 5000",
  "search user filter many hits",
  "list_comments user filter",
  "find example 2",
  "get_post body",
  "get_post long",
  "get_comments top",
  "get_tag example 6",
  "get_user example 5",
  "get_history Lean4 versions",
  "get_feed recent_discussion",
  "search phrases",
  "get_links post both",
  "get_reactions continuation",
];

export interface MeasureResult {
  toolsList: { name: string; description: number; schema: number }[];
  replies: { name: string; tokens: number }[];
}

/** Measures tools/list and every reply of `MEASURED_CASES` (a case with `follow` also gives its second page, as "<name> (page 2)"). */
export async function measure(): Promise<MeasureResult> {
  const toolsList = listTools(TOOLS).map((t) => ({
    name: t.name, description: estimateTokens(t.description), schema: estimateTokens(JSON.stringify(t.inputSchema)),
  }));
  const replies: MeasureResult["replies"] = [];
  for (const name of MEASURED_CASES) {
    const c = GOLDEN.find((g) => g.name === name);
    if (c === undefined) throw new Error(`MEASURED_CASES names a case that GOLDEN does not have: ${name}`);
    const h = createHarness({ families: c.families, extra: c.extra?.() });
    const first = await h.call(c.tool, c.args);
    replies.push({ name, tokens: estimateTokens(first.text) });
    if (c.follow) {
      const m = /cursor "(c_[A-Za-z0-9_-]{22})"/.exec(first.text);
      if (m === null) throw new Error(`${name}: the first page printed no cursor`);
      const next = await h.call(c.tool, c.followMax === undefined ? { cursor: m[1]! } : { cursor: m[1]!, max_tokens: c.followMax });
      replies.push({ name: `${name} (page 2)`, tokens: estimateTokens(next.text) });
    }
  }
  return { toolsList, replies };
}

const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);
const nf = (n: number): string => n.toLocaleString("en-US");
const pad = (s: string, n: number): string => s.padEnd(n);
const num = (s: string, n: number): string => s.padStart(n);

function change(before: number, after: number): string {
  const d = after - before;
  return `${d > 0 ? "+" : ""}${nf(d)}${before === 0 ? "" : ` (${d > 0 ? "+" : ""}${((100 * d) / before).toFixed(1)}%)`}`;
}

function printTable(rows: string[][], widths: number[]): void {
  for (const r of rows) console.log(r.map((c, i) => (i === 0 ? pad(c, widths[0]!) : num(c, widths[i]!))).join("  "));
}

function printPlain(r: MeasureResult): void {
  const rows = [["tool", "description", "schema"], ...r.toolsList.map((t) => [t.name, nf(t.description), nf(t.schema)]),
    ["TOTAL", nf(sum(r.toolsList.map((t) => t.description))), nf(sum(r.toolsList.map((t) => t.schema)))]];
  printTable(rows, [24, 12, 8]);
  console.log("");
  printTable([["reply", "tokens"], ...r.replies.map((x) => [x.name, nf(x.tokens)])], [48, 8]);
}

function printCompare(before: MeasureResult, after: MeasureResult): void {
  const pairs = (a: { name: string }[], b: { name: string }[]) => [...new Set([...a, ...b].map((x) => x.name))];
  const tl = (r: MeasureResult, name: string) => r.toolsList.find((t) => t.name === name);
  const rows = [["tool", "desc before", "desc after", "change", "schema before", "schema after", "change"]];
  for (const name of pairs(before.toolsList, after.toolsList)) {
    const b = tl(before, name), a = tl(after, name);
    rows.push([name, nf(b?.description ?? 0), nf(a?.description ?? 0), change(b?.description ?? 0, a?.description ?? 0),
      nf(b?.schema ?? 0), nf(a?.schema ?? 0), change(b?.schema ?? 0, a?.schema ?? 0)]);
  }
  const tot = (r: MeasureResult, k: "description" | "schema") => sum(r.toolsList.map((t) => t[k]));
  rows.push(["TOTAL", nf(tot(before, "description")), nf(tot(after, "description")), change(tot(before, "description"), tot(after, "description")),
    nf(tot(before, "schema")), nf(tot(after, "schema")), change(tot(before, "schema"), tot(after, "schema"))]);
  printTable(rows, [24, 12, 12, 16, 14, 13, 16]);
  console.log("");
  const rep = (r: MeasureResult, name: string) => r.replies.find((x) => x.name === name)?.tokens ?? 0;
  const lines = [["reply", "before", "after", "change"]];
  for (const name of pairs(before.replies, after.replies)) lines.push([name, nf(rep(before, name)), nf(rep(after, name)), change(rep(before, name), rep(after, name))]);
  printTable(lines, [48, 8, 8, 16]);
}

async function main(argv: readonly string[]): Promise<void> {
  installTripwire();
  const result = await measure();
  const at = argv.indexOf("--compare");
  if (at >= 0) {
    const file = argv[at + 1];
    if (file === undefined) throw new Error("--compare needs the path of a saved run");
    printCompare(JSON.parse(readFileSync(file, "utf8")) as MeasureResult, result);
  } else if (argv.includes("--json")) {
    console.log(JSON.stringify(result, null, 2));
  } else printPlain(result);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e: unknown) => {
    console.error(e);
    process.exitCode = 1;
  });
}

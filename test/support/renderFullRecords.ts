// test/support/renderFullRecords.ts — a test-only switch that renders the compact post records of the list tools as full
// records (`postLine`), so that a test can compare a page with the same page in full form (spec §4: no new ids).
// Use it from a test file that mocks the records module with `recordsWithSwitch`:
//   vi.mock("../../src/render/records", async (orig) => (await import("../support/renderFullRecords")).recordsWithSwitch(orig));
// then `await renderFullRecords(() => h.call(...))` renders that call in full form; every other call stays compact.
import type * as Records from "../../src/render/records";

const state = { full: false };

/** Runs `f` with every `compactPostLine` call rendered by `postLine` (the registry is passed through unchanged). */
export async function renderFullRecords<T>(f: () => Promise<T>): Promise<T> {
  state.full = true;
  try {
    return await f();
  } finally {
    state.full = false;
  }
}

/** The records module with `compactPostLine` behind the switch. */
export async function recordsWithSwitch(importOriginal: () => Promise<unknown>): Promise<typeof Records> {
  const actual = (await importOriginal()) as typeof Records;
  const compactPostLine: typeof actual.compactPostLine = (r, names, opts = {}) => {
    if (!state.full) return actual.compactPostLine(r, names, opts);
    const lines = [actual.postLine(r, { ...(opts.excerpt !== undefined && { excerpt: opts.excerpt }), ...(opts.prefix !== undefined && { prefix: opts.prefix }),
      ...(opts.newestListed !== undefined && { newestListed: opts.newestListed }) })];
    if (opts.snippet !== undefined) lines.push(`${" ".repeat(/^ */.exec(opts.prefix ?? "")![0].length + 2)}${actual.snippetText(opts.snippet)}`);
    return { text: lines.join("\n"), names };
  };
  return { ...actual, compactPostLine };
}

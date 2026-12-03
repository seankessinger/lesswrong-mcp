import { describe, expect, it } from "vitest";
import { inQuotes, isRecord, SEP } from "../../src/text/format";

describe("text/format", () => {
  it("inQuotes wraps text in double quotes and escapes quote marks and backslashes inside it", () => {
    expect(inQuotes("AGI Ruin")).toBe('"AGI Ruin"');
    expect(inQuotes('Reevaluating "AGI Ruin" in 2026')).toBe('"Reevaluating \\"AGI Ruin\\" in 2026"');
    expect(inQuotes("a\\b")).toBe('"a\\\\b"');
    expect(inQuotes("")).toBe('""');
  });

  it("isRecord accepts plain objects only", () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord({ a: 1 })).toBe(true);
    for (const v of [null, undefined, [], "x", 1, true]) expect(isRecord(v)).toBe(false);
  });

  it("SEP is the field separator", () => {
    expect(SEP).toBe(" · ");
  });
});

// Layer 5 leaf. Small formatting helpers shared across the server (the renderer, the tools, and the domain, forum and
// identifier modules): the field separator, the quoting of forum text inside a line, and the plain-object guard used when
// reading the forum's JSON.

/** The separator between the fields of one line. */
export const SEP = " · ";

/**
 * Forum text (a title, a name, a snippet) in double quotes, with any `\` or `"` inside it escaped, so a title that itself
 * contains quote marks cannot be read as ending the field early. Apply `oneLine` first: this adds the quotes and the escapes, nothing more.
 */
export function inQuotes(s: string): string {
  return `"${s.replace(/[\\"]/g, "\\$&")}"`;
}

/** A JSON object: not null, not an array. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

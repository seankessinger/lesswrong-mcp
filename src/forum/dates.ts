// Layer 1. The one place a date the forum sends is read: every date field of a GraphQL or search answer is either a text date
// this server can use (compare, subtract, page on, and send back in a query) or the `UNREADABLE_DATE` marker, which `Date.parse`
// reads as NaN. The layers above then need one rule only: a date that `Date.parse` cannot read is unknown.

/** What a date field that cannot be used holds from here on. `Date.parse` gives NaN for it, so it prints as `date unknown`. */
export const UNREADABLE_DATE = "unreadable date";

/** Date fields that are always set: a null one is unreadable too. */
const REQUIRED = new Set(["postedAt", "editedAt", "createdAt", "lastPromotedAt"]);
/** Date fields whose null means "not set" (not curated, never edited, the feed's end) and stays null. */
const NULLABLE = new Set([
  "curatedDate", "frontpageDate", "lastEditedAt", "lastCommentedAt", "textLastUpdatedAt", "updatedAt", "cutoff", "startTime", "endTime",
]);
/** Every field name this step reads as a date (a test checks it against the Date fields the server's queries select). */
export const DATE_FIELDS: ReadonlySet<string> = new Set([...REQUIRED, ...NULLABLE]);

/** `YYYY-MM-DDTHH:MM[:SS[.sss]]` and `Z` or an offset: the form the forum sends. */
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;
/**
 * The years a usable date falls in. A query's date literal carries four-digit years only, and the server adds or subtracts a few
 * seconds or days to a date before sending it back, so the edges are kept away from: year 0 and 9999 are left out.
 */
const FIRST_MS = Date.UTC(1000, 0, 1);
const END_MS = Date.UTC(9999, 0, 1);

/** A text date in the form the forum sends, in the years a query can carry. */
export function usableDate(value: unknown): value is string {
  if (typeof value !== "string" || !ISO.test(value)) return false;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && ms >= FIRST_MS && ms < END_MS;
}

/**
 * `value` with every date field (at any depth) that is not a usable date replaced by `UNREADABLE_DATE`: a number, an absurd or
 * out-of-range year, a non-ISO text, an object, or null where the field is always set. Changes the parsed answer in place.
 */
export function readForumDates<T>(value: T): T {
  walk(value);
  return value;
}

function walk(v: unknown): void {
  if (Array.isArray(v)) {
    for (const x of v) walk(x);
    return;
  }
  if (v === null || typeof v !== "object") return;
  const o = v as Record<string, unknown>;
  for (const [k, x] of Object.entries(o)) {
    if (REQUIRED.has(k) || NULLABLE.has(k)) {
      if (x === undefined || (x === null && NULLABLE.has(k))) continue;
      if (!usableDate(x)) o[k] = UNREADABLE_DATE;
      continue;
    }
    walk(x);
  }
}

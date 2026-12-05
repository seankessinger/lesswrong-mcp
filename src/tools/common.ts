// Layer 2. Plumbing shared by the tools: opening a continuation and checking the parameters repeated with it
// against the cursor, the arguments a cursor stores, resolving the identifier filters of a list or search in one
// request, the request-echo setting items, one rendered reply page (`reply`, whose `cutAware` swaps a filter's kept-count
// note on a page max_tokens cuts), the check that a page resumes inside the same item the previous page cut (`cutTail`,
// `resumesCut`, `CUT_ITEM_CHANGED`), minting a cursor, hand-off calls printed whole
// (`list_posts {tag: "…", sort: "top", cursor: "c_…"}`), the position and `next:` texts, the date echo and the period
// an empty template names, the two readers of a GraphQL answer's shape (`isRecord`, `rowsOf`), a search hit's id
// (`searchHitId`), what a continuation resumes from (`resumedFrom`), and the names a Request line labels (`requestNames`).
import { isEntityId, parseRef } from "../ids/parse";
import { cachedResolution, readResolution, resolutionOps } from "../ids/resolve";
import { checkCursorParams } from "../paging/cursor";
import { renderPage } from "../render/layout";
import { fmtInt, SHORT_PAGE_NOTE } from "../render/messages";
import { NameRegistry, type Named } from "../render/names";
import { clampNote, day, instant, isoMs } from "../text/dates";
import type {
  CallContext, Consumed, CursorEntry, CursorState, DateRange, Footer, PageSpec, ParsedRef, Resolved, SearchHit, Services, ToolName, ToolOutput,
} from "../types";
import { inQuotes, isRecord } from "../text/format";

/** Re-exported for the tools, which read the forum's JSON through it. */
export { isRecord };

/** A search hit's id: its `_id` when the hit carries one, else its `objectID`; undefined unless that is an entity id. */
export function searchHitId(hit: SearchHit): string | undefined {
  const id = typeof hit._id === "string" ? hit._id : hit.objectID;
  return typeof id === "string" && isEntityId(id) ? id : undefined;
}

/** The rows of a `{ results }` answer; anything else is no rows. */
export function rowsOf<T>(data: unknown): T[] {
  return isRecord(data) && Array.isArray(data.results) ? (data.results.filter(isRecord) as unknown as T[]) : [];
}

/** The stored continuation of `cursor` for `tool`, or undefined without a cursor; `bad_cursor` for a token it does not hold for `tool`. */
export function openContinuation(tool: ToolName, cursor: string | undefined, svc: Services): CursorEntry | undefined {
  return cursor === undefined ? undefined : svc.cursors.take(tool, cursor);
}

/**
 * Compares the parameters the call gave (already resolved by the tool, so a slug equals its id) with the entry's stored
 * effective values: only the keys of `givenEffective` that are in `ctx.given`, in the order given, without `cursor` and
 * `max_tokens`. A mismatch is `bad_input`.
 */
export function checkContinuation(entry: CursorEntry, givenEffective: Readonly<Record<string, unknown>>, ctx: CallContext): void {
  const compared: Record<string, unknown> = {};
  for (const key of ctx.given) {
    if (key !== "cursor" && key !== "max_tokens" && Object.hasOwn(givenEffective, key)) compared[key] = givenEffective[key];
  }
  checkCursorParams(entry, compared);
}

/**
 * What a continuation carries over from its cursor. The stored arguments count as given, so the echo marks
 * `(default)` only what neither call gave; the arguments and effective values are copied for the next cursor.
 */
export function resumedFrom(entry: CursorEntry, ctx: CallContext): { echo: CallContext; args: Record<string, unknown>; effective: Record<string, unknown> } {
  return { echo: { ...ctx, given: new Set([...ctx.given, ...Object.keys(entry.args)]) }, args: { ...entry.args }, effective: { ...entry.effective } };
}

/** The arguments a cursor stores for the echo: the parameters the call gave, in `p`'s (schema) order, without `cursor` and `max_tokens`. */
export function givenArgs(p: Readonly<Record<string, unknown>>, ctx: CallContext): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(p)) if (key !== "cursor" && key !== "max_tokens" && ctx.given.has(key)) args[key] = value;
  return args;
}

/** The identifier filters a list or search takes; each names its own entity kind. */
export type FilterParam = "user" | "tag" | "post";
export type Filters = Partial<Record<FilterParam, Resolved>>;

/** The filters in the order they are resolved and echoed. */
export const FILTER_PARAMS: readonly FilterParam[] = ["user", "tag", "post"];
const RESOLVE_TASK = "resolving the filters";

/**
 * The filters given in `inputs`, resolved together: cached ones cost nothing, the rest share one request, which is also
 * their visibility check; each is parsed as its own kind, so a malformed one is `bad_input` before any request.
 */
export async function resolveFilters(inputs: Partial<Record<FilterParam, string>>, ctx: CallContext, svc: Services): Promise<Filters> {
  const refs = FILTER_PARAMS.flatMap((param) => {
    const value = inputs[param];
    return value === undefined ? [] : [[param, parseRef(param, value, [param])] as const];
  });
  const filters: Filters = {};
  const pending: (readonly [FilterParam, ParsedRef])[] = [];
  for (const [param, ref] of refs) {
    const hit = cachedResolution(ref, ctx, svc);
    if (hit === undefined) pending.push([param, ref]);
    else filters[param] = hit;
  }
  if (pending.length > 0) {
    const results = await svc.gql(pending.flatMap(([param, ref]) => resolutionOps(ref, param)), ctx, RESOLVE_TASK);
    for (const [param, ref] of pending) filters[param] = readResolution(ref, param, param, results, ctx, svc);
  }
  return filters;
}

/** A lens or summary given as `tag` filters by its page. */
export const tagIdOf = (r: Resolved): string => (r.kind === "lens" || r.kind === "summary" ? r.pageId ?? r.id : r.id);

/**
 * The registry of the names a Request line printed with a labelled id (spec §4), the seed for a page's items 1 and later:
 * each person, tag, post or sequence echoed as `"<name>" (<label> …)`; a lens or summary stands for its page, whose name
 * and ids the echo prints. Anything else (a comment, a collection) names no one here.
 */
export function requestNames(...echoed: readonly (Resolved | undefined)[]): NameRegistry {
  let names = NameRegistry.empty();
  for (const r of echoed) {
    if (r === undefined) continue;
    const named: Named | undefined = r.kind === "user" || r.kind === "tag" || r.kind === "post" || r.kind === "sequence"
      ? { kind: r.kind, id: r.id, name: r.name }
      : (r.kind === "lens" || r.kind === "summary") && r.pageId !== undefined ? { kind: "tag", id: r.pageId, name: r.name } : undefined;
    if (named !== undefined) names = names.introduce(named);
  }
  return names;
}

/** A `tag` filter as an empty template names it: `"<name>" (tag_slug …)`, or the lens or summary that stands for the page. */
export function tagFilterText(r: Resolved): string {
  const ident = r.kind === "summary" ? `summary_id ${r.id}` : r.slug === undefined ? `tag_id ${r.id}` : `${r.kind === "lens" ? "lens_slug" : "tag_slug"} ${r.slug}`;
  return `${inQuotes(r.name)} (${ident})`;
}

/**
 * The request-echo items of a date range, the same in every tool that takes dates: `date_from`/`date_to` as
 * settings whose value is the period they name in UTC (its first instant; its last millisecond, clamped to now), then
 * the clamp note. Dates are settings, so the `→` of an identifier is not used.
 */
export function dateEchoes(range: DateRange): string[] {
  const out: string[] = [];
  if (range.start !== undefined) out.push(`date_from ${isoMs(range.start)}`);
  if (range.endExclusive !== undefined) out.push(`date_to ${isoMs(range.endExclusive - 1)}`);
  const clamped = clampNote(range);
  if (clamped !== undefined) out.push(clamped);
  return out;
}

/** A request-echo setting: `<name> <value>`, with ` (default)` when the caller did not give the parameter. */
export function setting(ctx: CallContext, name: string, value: string | number | boolean): string {
  return `${name} ${String(value)}${ctx.given.has(name) ? "" : " (default)"}`;
}

/**
 * One page within `maxTokens`, fenced with a fresh nonce. `cut` says the caller has already dropped items that max_tokens
 * left no room for, so the page is cut even when every item it still holds fits.
 */
export function reply(spec: PageSpec, maxTokens: number, svc: Services, footerFor: (c: Consumed) => Footer, cut = false): ToolOutput {
  return { text: renderPage(cutAware(spec, maxTokens, cut), maxTokens, svc.nonce(), footerFor).text, isError: false };
}

/** The nonce of a trial render, whose text is never sent. */
const TRIAL_NONCE = "000000";

/** A line `filterKeptNote` wrote. */
const KEPT_NOTE = /^\S+ kept [\d,]+ of the [\d,]+ .+ checked; continue with the cursor\.$/;

/**
 * A filter's kept-count note ("af_only kept N of the M items checked") counts every item and row the page read. When max_tokens
 * cuts the page, its cursor resumes after the last item shown and the next page reads the rest again, so the note would
 * count them twice: the cut page keeps the items it shows and says only that it is short. Its head is then no longer than
 * the trial's, so those items still fit.
 */
function cutAware(spec: PageSpec, maxTokens: number, cut: boolean): PageSpec {
  const keptNote = [...spec.head, ...spec.notes].find((l) => KEPT_NOTE.test(l));
  if (keptNote === undefined) return spec;
  const swap = (lines: readonly string[]): string[] => lines.map((l) => (l === keptNote ? SHORT_PAGE_NOTE : l));
  if (cut) return { ...spec, head: swap(spec.head), notes: swap(spec.notes) };
  const trial = renderPage(spec, maxTokens, TRIAL_NONCE, () => ({ kind: "end" })).consumed;
  const whole = Math.min(trial.items, spec.items.length);
  if (whole >= spec.items.length) return spec;
  const touched = Math.max(1, whole + (trial.sliceTo !== undefined ? 1 : 0));
  return { ...spec, head: swap(spec.head), notes: swap(spec.notes), items: spec.items.slice(0, touched) };
}

/** A list page that began inside an item whose text no longer leads up to the stored offset: that item is shown whole. */
export const CUT_ITEM_CHANGED = "The item the previous page ended inside has changed or moved since; this page shows its first item from the start.";
/** How many characters before a cut a cursor keeps, to tell on the next page that its first item is the one that was cut. */
export const CUT_TAIL = 40;

/** The text of an item just before the offset `from` where the page cut it (kept with the cursor as `tail`). */
export function cutTail(text: string, from: number): string {
  return text.slice(Math.max(0, from - CUT_TAIL), from);
}

/**
 * Whether a list page's first item is still the one the previous page cut at `from`: its text leads up to the offset with the
 * stored `tail` (a cursor without one resumes as before). A list that gained, lost or reordered items, or an item whose text
 * changed, would otherwise show another text as the rest of the cut one.
 */
export function resumesCut(first: string, from: number, tail: string | undefined): boolean {
  return tail === undefined || (first.length >= from && first.slice(Math.max(0, from - tail.length), from) === tail);
}

/** A cursor for `tool` holding the call's arguments (for the echo), their effective values (for every comparison) and the state. */
export function mint(svc: Services, tool: ToolName, args: Record<string, unknown>, effective: Record<string, unknown>, state: CursorState): string {
  return svc.cursors.issue(tool, args, effective, state);
}

/** A value as a call prints it: strings JSON-quoted, numbers and booleans as they are (hand-off arguments are only these). */
function literal(value: unknown): string {
  return typeof value === "string" ? JSON.stringify(value) : String(value);
}

/** `key: value` pairs in key order, without undefined values. */
function pairs(record: Readonly<Record<string, unknown>>): string {
  return Object.entries(record)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}: ${literal(value)}`)
    .join(", ");
}

/** A call to paste back: `<tool> {<args>}`. */
export function callText(tool: ToolName, args: Readonly<Record<string, unknown>>): string {
  return `${tool} {${pairs(args)}}`;
}

/** A complete call to paste back: `<tool> {<args>, cursor: "<cursor>"}`, the cursor last. */
export function handOffCall(tool: ToolName, args: Readonly<Record<string, unknown>>, cursor: string): string {
  const { cursor: _ignored, ...rest } = args;
  return callText(tool, { ...rest, cursor });
}

/** `<unit> <from>–<to>`, then ` of <total>` when the total is known. */
export function positionText(unit: string, from: number, to: number, total?: number): string {
  return `${unit} ${fmtInt(from)}–${fmtInt(to)}${total === undefined ? "" : ` of ${fmtInt(total)}`}`;
}

/** The `next:` text of a `More available` footer: `<unit> <from>–<to>`. */
export function nextText(unit: string, from: number, to: number): string {
  return positionText(unit, from, to);
}

/**
 * The posting dates a range asks for, as the empty templates name them: a bound on a UTC day boundary (or a `date_to`
 * clamped to now) as its UTC day, a timestamp bound as its instant; undefined for no range.
 */
export function periodText(range: DateRange): string | undefined {
  const { start, endExclusive } = range;
  const onDay = (ms: number): boolean => ms % 86_400_000 === 0;
  const from = start === undefined ? undefined : onDay(start) ? day(start) : instant(start);
  const to = endExclusive === undefined ? undefined
    : range.clampedTo !== undefined || onDay(endExclusive) ? day(endExclusive - 1) : instant(endExclusive - 1);
  if (from !== undefined && to !== undefined) return `posted ${from} to ${to} UTC`;
  if (from !== undefined) return `posted from ${from} UTC`;
  if (to !== undefined) return `posted up to ${to} UTC`;
  return undefined;
}

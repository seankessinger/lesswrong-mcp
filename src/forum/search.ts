// Layer 4. The search builder and runner. `buildSearch` turns each
// SearchSpec into one query on one index whose name carries the sort suffix, whose text quotes exact phrases
// and sends loose ones as plain words (simple mode when every phrase is loose), whose facets come only from the
// per-index table of live-confirmed facets with validated ids and booleans as values, and whose dates are
// integer filters on two fields. Page sizes are the per-index caps and the depth limit is checked here as a
// backstop. Every builder refusal is `internal`: the tools refuse the caller's bad combinations first, so one reaching
// this module is a bug of this server. The runner of `createSearch` sends its queries as one POST, refused before sending when the
// estimated response passes 4 MB, parses the `text/plain` answer as JSON and maps the forum's errors: the
// depth 400 ends every query of the body, any other 400 is `internal`, a 200 it cannot read is `forum_error` and leaves the
// raw-response cache, and the 500 never arrives here (forum/http.ts retries it once, then raises `forum_error`).
import { CONFIG } from "../config";
import { forumError, internalError, type ToolError } from "../errors";
import { ID_RE } from "../ids/parse";
import { toSearchFilters } from "../text/dates";
import { cutMessage } from "../text/sanitize";
import type { CallContext, EsQuery, Facet, Http, SearchIndex, SearchResult, SearchSort, SearchSpec } from "../types";
import { isRecord } from "../text/format";
import { readForumDates } from "./dates";

export type SearchRunner = (
  queries: readonly EsQuery[],
  ctx: CallContext,
  task: string,
  emptyString?: "empty" | "default",
) => Promise<SearchResult[]>;

/** `search` per-index facet table: the live-confirmed facets, and no other. */
export const FACETS: Readonly<Record<SearchIndex, readonly Facet["field"][]>> = Object.freeze({
  posts: Object.freeze(["af", "userId", "tags._id"] as const),
  comments: Object.freeze(["af", "userId", "postId.keyword", "tags"] as const),
  users: Object.freeze(["af"] as const),
  tags: Object.freeze(["wikiOnly"] as const),
  sequences: Object.freeze(["af"] as const),
});

/** The facets whose value is an entity id; every other facet's value is the boolean `true`. */
const ID_FACETS: ReadonlySet<Facet["field"]> = new Set(["userId", "tags._id", "postId.keyword", "tags"]);
/** Date filters exist on posts and comments only. */
const DATED_INDEXES: ReadonlySet<SearchIndex> = new Set(["posts", "comments"]);
const SORT_SUFFIX: Readonly<Record<SearchSort, string>> = { relevance: "", new: "_newest_first", old: "_oldest_first", top: "_karma" };

/** The depth error's text, found anywhere in the 400 message (`search_phase_execution_exception … Result window is too large, …`). */
const DEPTH_ERROR = "Result window is too large";
const NON_JSON = "unexpected non-JSON response (possibly bot protection)";
const MALFORMED = "malformed search response";
/** The estimate for an index name this module does not know: the largest per-hit size, so the budget is never skipped. */
const LARGEST_HIT_BYTES = Math.max(...Object.values(CONFIG.search.estBytesPerHit));
/**
 * The copies of a loose phrase sent under any sort but relevance. Unquoted, the forum asks for 75% of a query's words, rounded down
 * and with repeats counted, so 4 copies of a phrase sent alone need all its words when it has 2 or 3 (stop words aside) and three in
 * four when it has more. In date or karma order the hits are read as they come, so this keeps them close to the phrase. Relevance
 * needs one copy: it ranks the phrase first, and repeating the words would break the phrase.
 */
const LOOSE_COPIES = 4;

function refuse(detail: string): ToolError {
  return internalError("search", detail);
}

/** One index per query, its sort in the name; `sequences_karma` is a forum 400, so it is refused here. */
export function indexName(index: SearchIndex, sort: SearchSort): string {
  if (index === "sequences" && sort === "top") throw refuse("sequences can't be sorted by karma");
  return index + SORT_SUFFIX[sort];
}

/**
 * `query` unquoted, exact phrases in `"…"`, loose phrases as plain words, `-word` excludes.
 * When every phrase is loose, nothing is quoted or excluded (a `-x` would switch the forum to advanced mode, which deletes the
 * punctuation and accented letters of the loose phrases), so `exclude` is applied locally instead. On the people index it always
 * is: that index matches fragments of names, so a `-x` would also drop a person whose name merely shares letters with `x`. Empty
 * parts are dropped.
 */
export function buildText(spec: SearchSpec): { text: string; simple: boolean; excludeLocally: boolean } {
  const phrases = spec.phrases ?? [];
  const exclude = spec.exclude ?? [];
  if (spec.index === "users" && exclude.length > 0) {
    const { text, simple } = buildText({ ...spec, exclude: [] });
    return { text, simple, excludeLocally: true };
  }
  if (phrases.length > 0 && phrases.every((p) => p.mode === "loose")) {
    const sent = phrases.map((p) => (spec.sort === "relevance" ? p.sent : Array<string>(LOOSE_COPIES).fill(p.sent).join(" ")));
    return { text: words([spec.query, ...sent]), simple: true, excludeLocally: exclude.length > 0 };
  }
  const text = words([
    spec.query,
    ...phrases.map((p) => (p.mode === "loose" ? p.sent : `"${p.sent}"`)),
    ...exclude.map((w) => `-${w}`),
  ]);
  return { text, simple: phrases.length === 0 && exclude.length === 0, excludeLocally: false };
}

function words(parts: readonly (string | undefined)[]): string {
  return parts.filter((part): part is string => part !== undefined && part !== "").join(" ");
}

/** One query per spec, refused (`internal`) when it breaks a page cap, the depth limit, the facet table or the date rule. */
export function buildSearch(specs: readonly SearchSpec[]): EsQuery[] {
  return specs.map(buildQuery);
}

function buildQuery(spec: SearchSpec): EsQuery {
  const { index, page } = spec;
  const cap = CONFIG.search.hitsPerPage[index];
  const hitsPerPage = spec.hitsPerPage ?? cap;
  if (hitsPerPage > cap) throw refuse(`hitsPerPage ${hitsPerPage} over ${cap} for ${index}`);
  if (page * hitsPerPage + hitsPerPage > CONFIG.search.maxDepth) {
    throw refuse(`page ${page} past the depth of ${CONFIG.search.maxDepth.toLocaleString("en-US")}`);
  }
  const facetFilters = (spec.facets ?? []).map((facet) => facetFilter(index, facet));
  let numericFilters: string[] = [];
  if (spec.range !== undefined) {
    if (!DATED_INDEXES.has(index)) throw refuse(`date filters on ${index}`);
    numericFilters = toSearchFilters(spec.range);
  }
  // Key order matters: the POST body is this object's JSON.
  return {
    indexName: indexName(index, spec.sort),
    params: {
      query: buildText(spec).text,
      hitsPerPage,
      page,
      ...(facetFilters.length > 0 && { facetFilters }),
      ...(numericFilters.length > 0 && { numericFilters }),
      highlightPreTag: "**",
      highlightPostTag: "**",
    },
  };
}

/** One inner array per facet, so facets on different fields are ANDed; the table first, then negation, then the value. */
function facetFilter(index: SearchIndex, facet: Facet): string[] {
  const { field } = facet;
  if (!FACETS[index].includes(field)) throw refuse(`facet ${field} is not in the table for ${index}`);
  const negate = "negate" in facet && facet.negate === true;
  if (negate && !(field === "tags._id" && index === "posts")) throw refuse(`negated facet ${field} on ${index}`);
  // A value is cut at its first `:` and a leading `-` negates it, so only ids (and `true`) are ever sent.
  if (ID_FACETS.has(field) && !(typeof facet.value === "string" && ID_RE.test(facet.value))) {
    throw refuse(`facet value for ${field} is not an id`);
  }
  return [`${field}:${negate ? "-" : ""}${String(facet.value)}`];
}

/** The estimated response size, Σ `hitsPerPage` × the per-hit estimate of the query's index (its name before the first `_`). */
export function estimateBytes(queries: readonly EsQuery[]): number {
  const perHit: Readonly<Record<string, number>> = CONFIG.search.estBytesPerHit;
  return queries.reduce((sum, q) => {
    const index = q.indexName.split("_", 1)[0]!;
    return sum + q.params.hitsPerPage * (Object.hasOwn(perHit, index) ? perHit[index]! : LARGEST_HIT_BYTES);
  }, 0);
}

/** The POST body; `"default"` makes an empty query list everything matching the filters. */
export function searchBody(queries: readonly EsQuery[], emptyString: "empty" | "default"): string {
  return JSON.stringify({ options: { emptyStringSearchResults: emptyString }, queries });
}

export function createSearch(http: Http): SearchRunner {
  return async (queries, ctx, task, emptyString = "empty") => {
    if (queries.length === 0) return [];
    const estimate = estimateBytes(queries);
    if (estimate > CONFIG.search.maxRequestBytes) {
      throw internalError(ctx.tool, `search: estimated ${estimate} bytes over the ${CONFIG.search.maxRequestBytes / 1_048_576} MB budget`);
    }
    const res = await http.fetch(
      {
        endpoint: "search",
        body: searchBody(queries, emptyString),
        label: `search ${[...new Set(queries.map((q) => q.indexName))].join(",")}`,
        task,
      },
      ctx,
    );

    if (res.status === 400) {
      // One failing query fails the whole body, so the depth error ends every query of it.
      if (res.text.includes(DEPTH_ERROR)) return queries.map(endedResult);
      throw internalError(ctx.tool, `search: ${cutMessage(res.text)}`);
    }

    // A cached 200 that cannot be read is an error too, so it must not be served again.
    const unreadable = (short: string): ToolError => {
      http.evict([res.cacheKey]);
      return forumError(task, short);
    };
    let parsed: unknown;
    try {
      parsed = readForumDates(JSON.parse(res.text) as unknown);
    } catch {
      throw unreadable(NON_JSON);
    }
    if (!Array.isArray(parsed) || parsed.length !== queries.length || !parsed.every(isSearchResult)) throw unreadable(MALFORMED);
    // Only these fields are kept (the echoes, timings and dummy fields of the forum's answer are dropped).
    return parsed.map(({ hits, nbHits, page, nbPages, hitsPerPage, index }) => ({ hits, nbHits, page, nbPages, hitsPerPage, index }));
  };
}

function endedResult(q: EsQuery): SearchResult {
  return { hits: [], nbHits: 0, page: q.params.page, nbPages: null, hitsPerPage: q.params.hitsPerPage, index: q.indexName, ended: true };
}

/** One result per query; `nbPages` is `null` only for `hitsPerPage: 0`. */
function isSearchResult(value: unknown): value is SearchResult {
  return (
    isRecord(value) &&
    Array.isArray(value.hits) &&
    value.hits.every(isRecord) &&
    typeof value.nbHits === "number" &&
    typeof value.page === "number" &&
    (value.nbPages === null || typeof value.nbPages === "number") &&
    typeof value.hitsPerPage === "number" &&
    typeof value.index === "string"
  );
}

// Layer 5 leaf. The exact wording of the error categories, so that forum/http.ts can raise transport errors.
// Every builder takes text that is already cut and already sanitized (message hygiene: text/sanitize.oneLine,
// 200-character cuts); nothing here escapes, trims or truncates what it is given.
import type { Category, StopReason, ToolName } from "./types";

/** A failure the caller can read: the reply text is `Error (<category>): <message>`. */
export class ToolError extends Error {
  readonly category: Category;

  constructor(category: Category, message: string) {
    super(message);
    this.name = "ToolError";
    this.category = category;
  }
}

/** Thrown by CallContext.beginRequest() when the call may send no more requests; the page ends `Stopped early`. */
export class CallStopped extends Error {
  readonly reason: StopReason;

  constructor(reason: StopReason) {
    super(`stopped early (${reason})`);
    this.name = "CallStopped";
    this.reason = reason;
  }
}

export function isToolError(e: unknown): e is ToolError {
  return e instanceof ToolError;
}

/** The categories of a forum failure (not the caller's mistake, not a bug): a part of an answer that fails so can be a `Partial:` line. */
const FORUM_FAILURES: ReadonlySet<Category> = new Set(["forum_error", "rate_limited", "politeness_cap", "timeout"]);

/** Whether `e` is a forum failure, which a later or optional part of a call reports as a `Partial:` line and keeps the rest. */
export function isForumFailure(e: unknown): e is ToolError {
  return e instanceof ToolError && FORUM_FAILURES.has(e.category);
}

/** `ms` rounded up to the whole minute, printed `YYYY-MM-DD HH:MM UTC`; rounding up never names a minute before a pause ends. */
export function utcMinute(ms: number): string {
  const iso = new Date(Math.ceil(ms / 60_000) * 60_000).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

/** `<param>: <what>. <fix>`; `fix` carries its own final period. */
export function badInput(param: string, what: string, fix?: string): ToolError {
  return new ToolError("bad_input", `${param}: ${what}.${fix ? ` ${fix}` : ""}`);
}

/**
 * The forum's slug lookup (slugPost) keeps its default view's filters, which skip four kinds of public post; the site's
 * /posts/slug/ route finds none of them either. They open by id.
 */
export const POST_SLUG_HINT =
  "Renamed posts lose their earlier slugs; posts reachable by link only, quick-takes containers, sub-questions and group posts open by id, not by slug.";

/** The slug hint, pointing at `find` with the kind the failed parameter names (`value` is the caller's own string). */
export function slugHint(kind: "post" | "user" | "tag", value: string): string {
  return `Slugs are case-sensitive; to look up a name use find {items: [{kind: "${kind}", query: "${value}"}]}.`;
}

export function userSlugHint(slug: string): string {
  return slugHint("user", slug);
}

/** The hint for a profile URL that names no one: its slug was read in lower case, as the site reads it, so case is not the cause. */
export function profileUrlHint(slug: string): string {
  return `A profile URL's slug is read in lower case, as the site reads it; to look up a name use find {items: [{kind: "user", query: "${slug}"}]}.`;
}

/** The forum's `legacyIdPost` view keeps its default filters, so an old /lw/ id finds no unlisted post. */
export const LEGACY_POST_HINT = "The forum finds a post by its old /lw/ id only while the post is listed; an unlisted post opens from its /posts/ URL.";

/** The same words for an unknown item and one these rules hide (no existence oracle); `hint` carries its own final period. */
export function notFound(entity: string, key: "id" | "slug", value: string, hint?: string): ToolError {
  return new ToolError("not_found", `No publicly visible ${entity} has the ${key} "${value}".${hint ? ` ${hint}` : ""}`);
}

/**
 * The not-found error for a post looked up by slug, or by a bare 17-character string tried as id and slug: no publicly visible
 * post opens by it, on the site or here. "Opens by" rather than `notFound`'s "has" fits the slug lookup that skips some public
 * posts, and a string tried both ways (the same words for a hidden post and a missing one).
 */
export function postSlugNotFound(key: "slug" | "id or slug", value: string, hint?: string): ToolError {
  return new ToolError("not_found", `No publicly visible post opens by the ${key} "${value}".${hint ? ` ${hint}` : ""}`);
}

/**
 * Only for the forum's own refusal; the reason is never stated. `what` is the subject as it should read, quotes included. A
 * refused (deleted) account's posts and comments still print elsewhere, as "account not publicly visible", so only the others say
 * their content can't be shown.
 */
export function notPublic(what: string, kind: "post" | "user" | "sequence" | "wiki page"): ToolError {
  const content = kind === "user" ? "" : " Its content can't be shown.";
  return new ToolError("not_public", `The forum refuses to show ${what} to logged-out readers: it is a ${kind} that is not publicly visible.${content}`);
}

export function loginOnly(): ToolError {
  return new ToolError("login_only", "This post is only visible to logged-in users; this server reads the forums logged out.");
}

/** `<why>. <how>.` */
export function tooBroad(why: string, how: string): ToolError {
  return new ToolError("too_broad", `${why}. ${how}.`);
}

/** `ms` rounded up to the whole second, printed `YYYY-MM-DD HH:MM:SS UTC`. */
function utcSecond(ms: number): string {
  const iso = new Date(Math.ceil(ms / 1000) * 1000).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`;
}

/** A pause under a minute is named to the second (`about N s`), so a few seconds never read as a whole minute. */
export function rateLimited(status: number, untilMs: number, nowMs: number): ToolError {
  const left = untilMs - nowMs;
  const when = left < 60_000
    ? `${utcSecond(untilMs)} (about ${Math.max(1, Math.ceil(left / 1000))} s)`
    : `${utcMinute(untilMs)} (about ${Math.ceil(left / 60_000)} min)`;
  return new ToolError(
    "rate_limited",
    `${status === 503 ? "The forum is unavailable or limiting requests" : "The forum is limiting requests"} (HTTP ${status}). This server sends nothing to it until ${when}; try again after that.`,
  );
}

/**
 * `megabytes` is printed to one decimal as a plain number (forum/http.ts passes it already rounded). A pause under a minute
 * is named to the second (`about N s`), as `rateLimited` does.
 */
export function politenessCap(requests: number, megabytes: number, window: string, untilMs: number, nowMs: number): ToolError {
  const left = untilMs - nowMs;
  const when = left < 60_000 ? `${utcSecond(untilMs)} (about ${Math.max(1, Math.ceil(left / 1000))} s)` : utcMinute(untilMs);
  return new ToolError(
    "politeness_cap",
    `This session has made ${requests.toLocaleString("en-US")} forum requests (${Number(megabytes.toFixed(1))} MB) in the last ${window}; to stay polite the server pauses until ${when}.`,
  );
}

export function timeoutError(task: string): ToolError {
  return new ToolError(
    "timeout",
    `The forum did not answer in time while ${task} (about 50 s per call). Large discussions can be slow; try again, or narrow the request.`,
  );
}

/** A call that reached its 40 s mark before a request it needs could go out: slow answers, or a wait behind other calls. */
export function callTimeLimitError(tool: string): ToolError {
  return new ToolError(
    "timeout",
    `${tool} ran out of time before its next forum request could go out (no new request starts after 40 s of a call): earlier answers were slow, or it waited behind other calls (the server sends one request at a time, at least 3 s apart). Try again, make fewer calls at once, or narrow the request.`,
  );
}

export function forumError(task: string, short: string): ToolError {
  return new ToolError("forum_error", `The forum returned an error while ${task} (${short}). Try again later.`);
}

const TOO_LARGE = "response too large";

/** One answer over the response cap. */
export const tooLargeError = (task: string): ToolError => forumError(task, TOO_LARGE);
export const isTooLarge = (e: unknown): boolean => e instanceof ToolError && e.message.includes(`(${TOO_LARGE})`);

export function internalError(tool: string, detail: string): ToolError {
  return new ToolError("internal", `Unexpected failure in ${tool} (${detail}). Please report this.`);
}

/** `malformed`: not a token (likely mangled in transit); `foreign`: live, but issued by `issuer`; `unknown`: not held (restart, expiry, eviction). `tool` is the tool called. */
export function badCursor(kind: "malformed" | "unknown", tool: ToolName): ToolError;
export function badCursor(kind: "foreign", tool: ToolName, issuer: ToolName): ToolError;
export function badCursor(kind: "malformed" | "foreign" | "unknown", tool: ToolName, issuer?: ToolName): ToolError {
  const message = kind === "malformed"
    ? `This is not a cursor as given. Copy it exactly from the page ("c_" plus 22 characters), or call ${tool} again without it.`
    : kind === "foreign"
      ? `This cursor was issued by ${issuer}. Call ${issuer} with it, using the printed call if the page gave one.`
      : `This cursor is unknown or expired. Call ${tool} again without it, using the arguments on the Request: line of the page that gave you the cursor (or the printed hand-off call); if that page is gone, start from the first page.`;
  return new ToolError("bad_cursor", message);
}

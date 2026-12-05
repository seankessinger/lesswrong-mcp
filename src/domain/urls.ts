// Layer 3. The link rules: every URL is built from a visible item's own ids and slugs and printed only for
// items the reader may see. AF items link to the Alignment Forum host, everything else to LessWrong. Every id and slug
// path segment is percent-encoded. Imports nothing.

const LESSWRONG = "https://www.lesswrong.com";
const ALIGNMENT_FORUM = "https://www.alignmentforum.org";

const host = (af: boolean): string => (af ? ALIGNMENT_FORUM : LESSWRONG);

function postPath(p: { _id: string; slug: string }): string {
  return `/posts/${encodeURIComponent(p._id)}/${encodeURIComponent(p.slug)}`;
}

/** `/posts/<id>/<slug>` on the AF host for an AF post, else on LessWrong. */
export function postUrl(p: { _id: string; slug: string; af: boolean }): string {
  return host(p.af) + postPath(p);
}

/** `https://<host>/posts/<id>`, the slugless form, on the AF host for an AF post, else on LessWrong. */
export function postIdUrl(id: string, af: boolean): string {
  return `${host(af)}/posts/${encodeURIComponent(id)}`;
}

/** `https://www.lesswrong.com/users/<slug>`. */
export function userUrl(slug: string): string {
  return `${LESSWRONG}/users/${encodeURIComponent(slug)}`;
}

/** `https://www.lesswrong.com/w/<slug>` (tags have no `pageUrl`). */
export function tagUrl(slug: string): string {
  return `${LESSWRONG}/w/${encodeURIComponent(slug)}`;
}

/** `/s/<id>`, on the AF host when the sequence is on AF. */
export function sequenceUrl(id: string, af: boolean): string {
  return `${host(af)}/s/${encodeURIComponent(id)}`;
}

/**
 * A link address as a reader off the site can follow it: a site-relative path (`/lw/14a/…`, `/posts/…`) gets the LessWrong host,
 * a protocol-relative one (`//host/…`) gets `https:`; anything else (absolute, `#anchor`, `mailto:`, empty) is left as it is.
 */
export function siteAbsolute(href: string): string {
  if (href.startsWith("//")) return `https:${href}`;
  if (href.startsWith("/")) return LESSWRONG + href;
  return href;
}

/** Markdown with each inline link or image whose address is site- or protocol-relative (`](/…`, `](//…`) made absolute as `siteAbsolute` does. */
export function absoluteLinks(md: string): string {
  return md.replace(/\]\((\/[^\s)]*)/g, (_, href: string) => `](${siteAbsolute(href)}`);
}

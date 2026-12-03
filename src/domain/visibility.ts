// Layer 3. The visibility policy: decides whether a row or a joined document is public, masks references to the ones
// that are not, and gives unattributable comments an opaque author before any per-person computation. Joins
// arrive `null` when the forum's access check refuses them, so `null` and `undefined` are never public. Every
// function is pure: it never throws and never logs (callers count what they drop and log only the numbers).
import { CONFIG } from "../config";
import type {
  Person, PostRef, RawCommentRef, RawGlossaryTerm, RawLensRef, RawMdocRef, RawPostRef, RawRevRow, RawSeqRef, RawTagRef, RawUserRef,
  SeqRef, TagRef, UserPerson, VisibleTagRef, WikiEditPage,
} from "../types";

const UNREVIEWED_CUTOFF_MS = Date.parse(CONFIG.unreviewedCutoff);

/** Whether a post row or join is public. Unlisted posts are public. */
export function postPublic(p: RawPostRef | null | undefined): p is RawPostRef {
  return p != null && !p.rejected;
}

/** A post may be an item of a post list only when it is public, not unlisted and not a quick-takes container. */
export function postListable(p: Pick<RawPostRef, "rejected" | "unlisted" | "shortform"> | null | undefined): boolean {
  return p != null && !p.rejected && !p.unlisted && !p.shortform;
}

/**
 * Whether the forum's slug lookup finds this public post: its slugPost view keeps the default view's filters, which skip
 * unlisted posts, quick-takes containers, sub-questions and group posts.
 */
export function postSlugFindable(p: Pick<RawPostRef, "rejected" | "unlisted" | "shortform" | "hiddenRelatedQuestion" | "groupId"> | null | undefined): boolean {
  return postListable(p) && !p!.hiddenRelatedQuestion && p!.groupId == null;
}

/**
 * Whether a comment row or join is public (an unparseable date fails closed). Placeholders, debate turns,
 * anonymous comments and `user: null` comments stay public; `authorOf` decides whom each one names.
 */
export function commentPublic(c: RawCommentRef | null | undefined): c is RawCommentRef {
  if (c == null || c.rejected) return false;
  if (c.deleted && !c.deletedPublic) return false;
  if (c.authorIsUnreviewed && !(Date.parse(c.postedAt) < UNREVIEWED_CUTOFF_MS)) return false;
  return commentPlaceOpen(c);
}

/**
 * A comment read with its joins is public only if a logged-out reader can open its wiki page, or else its post, so one with
 * neither is hidden too. A row read without them (a thread, a parent) sits under a place already checked.
 */
function commentPlaceOpen(c: RawCommentRef & { post?: RawPostRef | null; tag?: RawTagRef | null }): boolean {
  if (c.post === undefined && c.tag === undefined) return true;
  return c.tagId != null ? tagPublic(c.tag) : postPublic(c.post);
}

/** A publicly deleted comment is a placeholder: date and reason only, no author and no text. */
export function isPlaceholder(c: Pick<RawCommentRef, "deleted" | "deletedPublic">): boolean {
  return c.deleted && c.deletedPublic;
}

/**
 * A deleted account's profile is not public; a missing user is not either, and neither is a purged spam account
 * (`deleteContent`): the site's profile page answers 404 for one that is also banned (UsersProfile), and people search leaves
 * out every one. `banned` is moderator data and never read, so a `deleteContent` account hides even if no longer banned.
 * A row whose request did not select both fields is not public either, so a selection that leaves one out fails closed.
 */
export function userPublic(u: { deleted?: boolean | null; deleteContent?: boolean | null } | null | undefined): boolean {
  return u != null && u.deleted === false && u.deleteContent !== undefined && u.deleteContent !== true;
}

/** The forum refuses deleted and draft sequences, so they arrive `null`; hidden sequences open by id and are public. */
export function sequencePublic(s: RawSeqRef | null | undefined): s is RawSeqRef {
  return s != null;
}

/** Hidden sequences are never listed (collection listings included). */
export function sequenceListable(s: RawSeqRef | null | undefined): boolean {
  return sequencePublic(s) && !s.hidden;
}

/** Whether a glossary term is shown. */
export function glossaryTermPublic(t: RawGlossaryTerm): boolean {
  return t.approved && !t.deleted;
}

/**
 * Who a post, comment, revision or sequence is by; the first rule that applies wins. A placeholder and a `hideAuthor`
 * document name nobody; a `null` user, or one `userPublic` refuses (a deleted or purged account, as `get_user` refuses it),
 * is an account not publicly visible; otherwise the user as the forum names them (render sanitizes the name when printing).
 */
export function authorOf(user: RawUserRef | null, opts: { hideAuthor: boolean; placeholder?: boolean }): Person {
  if (opts.placeholder) return { kind: "none", why: "comment placeholder" };
  if (opts.hideAuthor) return { kind: "none", why: "author not publicly visible" };
  if (user === null || !userPublic(user)) return { kind: "none", why: "account not publicly visible" };
  return { kind: "user", id: user._id, slug: user.slug, name: user.displayName ?? user.slug ?? user._id };
}

/** A public post named with its flags, or `{hidden: true}` and nothing else. */
export function maskPostRef(p: RawPostRef | null | undefined): PostRef {
  if (!postPublic(p)) return { hidden: true };
  return {
    hidden: false, id: p._id, title: p.title, slug: p.slug, af: p.af, event: p.isEvent, unlisted: p.unlisted,
    question: p.question, shortform: p.shortform,
  };
}

/** A public sequence named with its hidden-from-lists flag, or `{hidden: true}` and nothing else. */
export function maskSeqRef(s: RawSeqRef | null | undefined): SeqRef {
  if (!sequencePublic(s)) return { hidden: true };
  return { hidden: false, id: s._id, title: s.title, af: s.af, hiddenFromLists: s.hidden };
}

/** Only a comment with a named author counts toward a person; its author is then known to be a user. */
export function attributable<C extends { author: Person }>(c: C): c is C & { author: UserPerson } {
  return c.author.kind === "user";
}

// ---------- wiki pages, lenses, summaries and wiki edits

/**
 * Whether a tag row or join is public. Wiki-only, placeholder and admin-only pages are public: the site opens every
 * page that is not deleted from its URL (`tagBySlug` lets admin-only rows through; the access check refuses deleted pages only).
 */
export function tagPublic(t: RawTagRef | null | undefined): t is RawTagRef {
  return t != null && !t.deleted;
}

/**
 * A public page the site also shows among a post's tags, in search, in recent discussion and among the wiki feed's new pages.
 * It leaves admin-only pages out of those four (FooterTag; the Tags index filter; RecentDiscussionTagRevisionItem and the default
 * view), though it opens them, and its wiki feed shows their edits and comments.
 */
export function tagSurfaced(t: RawTagRef | null | undefined): t is RawTagRef {
  return tagPublic(t) && !t.adminOnly;
}

/**
 * Placeholder pages are never listed; admin-only pages are, as the site's concepts page lists them. The catalogue's
 * and the wiki backlinks' views keep the default view, so the forum sends them none.
 */
export function tagListable(t: RawTagRef | null | undefined): boolean {
  return tagPublic(t) && !t.isPlaceholderPage;
}

function visibleTag(t: RawTagRef): VisibleTagRef {
  return { hidden: false, id: t._id, name: t.name, slug: t.slug, wikiOnly: t.wikiOnly, ...(t.adminOnly && { adminOnly: true as const }) };
}

/** A public tag named with its flags, or `{hidden: true}` and nothing else. */
export function maskTagRef(t: RawTagRef | null | undefined): TagRef {
  return tagPublic(t) ? visibleTag(t) : { hidden: true };
}

/** The page of a lens or summary: its `parentTag`, else (a lens's own summary) its parent lens's page. */
export function pageOf(m: RawMdocRef): RawTagRef | null {
  return m.parentTag ?? m.parentLens?.parentTag ?? null;
}

/** The public page of a lens or summary, or `undefined` when the lens or summary is not public. */
function publicPageOf(m: RawMdocRef | null | undefined): RawTagRef | undefined {
  if (m == null || m.deleted) return undefined;
  if (m.collectionName === "MultiDocuments" && (m.parentLens == null || m.parentLens.deleted)) return undefined;
  const page = pageOf(m);
  return tagPublic(page) ? page : undefined;
}

/** A lens or summary is public only if it is not deleted and its page (and parent lens) are public. */
export function mdocPublic(m: RawMdocRef | null | undefined): m is RawMdocRef {
  return publicPageOf(m) !== undefined;
}

/** A page's child rows without the deleted ones, as a new array. */
export function visibleChildren<T extends { deleted: boolean }>(rows: readonly T[] | null | undefined): T[] {
  return (rows ?? []).filter((r) => !r.deleted);
}

type RevisionJoins = Pick<RawRevRow, "collectionName" | "tag" | "lens" | "summary">;

/**
 * The public page a revision row (or a wiki-edit feed item) edited, through the join that matches its
 * `collectionName`, with the lens or summary for a `MultiDocuments` row, or `undefined`.
 */
function editedPage(r: RevisionJoins): { page: RawTagRef; doc: RawMdocRef | null } | undefined {
  if (r.collectionName === "Tags") return tagPublic(r.tag) ? { page: r.tag, doc: null } : undefined;
  if (r.collectionName !== "MultiDocuments") return undefined;
  const doc = r.lens ?? r.summary;
  const page = publicPageOf(doc);
  return doc != null && page !== undefined ? { page, doc } : undefined;
}

/** Whether a revision row is shown. */
export function revisionRowPublic(r: RevisionJoins): boolean {
  return editedPage(r) !== undefined;
}

/** A wiki edit's lens, titled by its `title`, else its `tabTitle`. */
function wikiLens(l: Pick<RawLensRef, "slug" | "title" | "tabTitle">): NonNullable<WikiEditPage["lens"]> {
  return { slug: l.slug, title: l.title ?? l.tabTitle };
}

/** The page and the part a public wiki edit touched; `undefined` exactly when the row is hidden. */
export function wikiEditPage(r: RevisionJoins): WikiEditPage | undefined {
  const edited = editedPage(r);
  if (edited === undefined) return undefined;
  const { doc } = edited;
  const page = visibleTag(edited.page);
  if (doc === null) return { part: "page", page };
  if (doc.fieldName !== "summary") return { part: "lens", page, lens: wikiLens(doc) };
  // A lens's own summary: its parent lens is non-null here, because publicPageOf requires it.
  if (doc.collectionName === "MultiDocuments" && doc.parentLens != null) {
    return { part: "lens summary", page, lens: wikiLens(doc.parentLens), summaryId: doc._id };
  }
  return { part: "summary", page, summaryId: doc._id };
}

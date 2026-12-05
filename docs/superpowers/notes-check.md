# Notes check (plan idea 2, task 5)

Method: for each note the branch no longer prints on some page, quote the text of the hand-made golden page (synthetic, from
`test/__snapshots__/golden.test.ts.snap`; no real forum text) that already answers what the note answered, or say why the
misreading cannot arise there. Where the argument is thin, it says so. Base is 4b21f9d; the old texts are in
`git show 4b21f9d:src/render/messages.ts`. Rule behind all of it: a figure note prints only when its figure is on the page
(`figureNotes`), and C-SEARCH is worded per search kind (`searchCaveat`).

## C-COUNTER on `find collection 1`

Dropped: "~ marks the site's own counters, which can differ from what is listed." The whole page now has no Notes line.

Page text: the only row is `1. ★ best match (collection) — "Rationality: A-Z" · collection_slug rationality`. There is no
`~` figure on it, so nothing for the note to explain. Argument holds: the note explains a mark, and the mark is absent.

## C-KARMA on the 4 find pages

Dropped: "karma is LessWrong's; AF karma is the Alignment Forum's." Pages: `find collection 1`, `find continuation 1`,
`find continuation 2`, `find five titles best match 1`. The note still prints wherever its figure is shown: `AF karma N`, or a
bare `AF` flag on a line that also shows `karma N` (`showsKarmaFigure` in `src/render/layout.ts`).

- `find collection 1`: no karma figure at all (see above).
- `find continuation 1` and `2`: tag rows only (`page type: tag · ~10 tagged posts (site counter)`); no karma figure.
- `find five titles best match 1`: rows show `karma 100 (612 votes)` and `LW only`. The note's question is "is this karma the
  LessWrong one or the AF one?" The page answers it with `LW only` on every post row and shows no AF flag at all, so there
  is no AF score to confuse the karma with. A post row without `LW only` is an AF post, and it does not always show
  `AF karma N`: when the forum has no AF score for it, the compact row prints a bare `AF`
  (`karma 100 (612 votes) · ~717 comments · AF`), and a debate turn always prints `karma 6 · AF`. Those are the rows where
  the one karma figure is most easily read as the AF score, so the rule counts a bare `AF` flag beside `karma N` as the
  figure too, and such a page carries the note (unit tests in `test/render/layout.test.ts`, `test/tools/search.test.ts`,
  `test/tools/list_posts.views.test.ts`, `test/tools/get_post.test.ts`, `test/tools/get_comments.focus.test.ts`,
  `test/tools/get_reactions.test.ts`). This page has neither, so dropping the note here holds.
- list_posts, get_sequence and get_post no longer add the note whenever a post is on AF; `figureNotes` alone decides, so a
  post row gets the same note in every tool. No golden page gained or lost the note by this; on `list_posts af_top 1`/`2` and
  `list_posts ten posts 1` it moved to the end of the Notes line (the same text, so no token change).

## C-SEARCH, worded per kind

Old text (all kinds): "Search sees only current text, dated by first posting, and omits negative-karma and unlisted posts,
retracted comments and unapproved authors' comments."

- **Post** (`search loose 1`, `search empty 1`, `search phrases 1/2`, `search af_only 1`, `search filters only by user 1`,
  `search user filter 1`, `search user filter many hits 1`): the comment clauses are dropped; the rest stays. Post hits are posts
  and their header says so: `search — post hits for "GPT-4.5"`, `No post hits match: "zzqq qqzz"`. Retracted and unapproved
  comments can only matter to someone reading comment hits, and a post search returns none. Thin spot: a reader who wants
  to know whether a post search looks into comment text gets no sentence on it either way; that was true of the old note too, which said
  what comments are omitted, not that they are not searched. A comment search keeps the full note.
- **Tag** (`search kind tag 1`): reduced to "Search sees only current text." The page shows `page type: tag` rows with a tag
  slug and a snippet of the wiki page; "dated by first posting" and the post and comment omissions describe things the page does
  not contain. "Current text" stays because a tag's wiki text has versions (get_tag shows `wiki text now v1.0.0`) and the hit
  is of the current one.
- **User** (`search kind user 1`): the clause is dropped entirely. Page text: `about 2 matches (the forum's loose count)`,
  `1 person the forum matched was dropped: neither a whole query word in their name or profile text nor all its query words of 3
  or more characters inside their name or handle`, and a row `"Bay Area Reader" · user_slug berkeley-bio · ... · member since
  2018-01-01 · ~4 posts · ~61 comments`. The dropped note talks about posts, first-posting dates and comments; a user hit has
  none of them, and the two things a reader could get wrong about user search (that the count is loose, and that some matches
  are filtered out) are already stated on the page.
- **Sequence**: dropped the same way, but no golden page covers it, so there is no quote. The argument is the same as for
  users (a sequence hit is a title, not a post or comment) and is not checked against a page. It rests on `searchCaveat`'s
  `default: undefined` and the unit test for it, not on page evidence.

## Notes that were added or only moved

- Empty `get_tag` lists (`get_tag admin-only page 1`, `get_tag core grouping 1`) now carry C-TAGGED ("Tagged = relevance 1 or
  more, ..."), +37 tokens each; this closes a gap the inventory found (a short or empty list read as "nothing on the topic").
- On the get_comments pages C-LABELS now comes first in the Notes line, and on `get_feed frontpage af_only 1` C-COUNTER moved
  after the af_only note; the same text, so no token change.
- C-FRONTPAGE is decided by the same rule; no golden page changed for it.

## Net note tokens across the goldens

`estimateTokens` (src/render/budget.ts) on the `Notes:` lines of all 178 golden replies, 4b21f9d against HEAD. Replies with a
changed Notes line: 16 of 178.

| Page | Before | After | Change |
| --- | --- | --- | --- |
| find collection 1 | 41 | 0 | -41 |
| find continuation 1 | 41 | 24 | -17 |
| find continuation 2 | 41 | 24 | -17 |
| find five titles best match 1 | 41 | 24 | -17 |
| search kind user 1 | 73 | 24 | -49 |
| search kind tag 1 | 73 | 33 | -40 |
| search af_only 1, phrases 1, phrases 2, filters only by user 1 (90 or 110 before each) | 380 | 316 | -64 |
| search loose 1, empty 1 (73 and 51 before) | 124 | 92 | -32 |
| search user filter 1, user filter many hits 1 | 202 | 170 | -32 |
| get_tag admin-only page 1, core grouping 1 (C-TAGGED added) | 54 | 128 | +74 |

Totals: 5,684 before, 5,449 after, **-235 tokens (-4.1 %)**. The eight post-search pages lose 16 each (-128); find -92; tag and
user search -89; the two empty-list get_tag pages gain 74.

Verification runs for this task (typecheck, tests, pack, smoke, measure against the 1.0.0 baseline) all exit 0.

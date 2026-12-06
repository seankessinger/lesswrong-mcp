# Description cuts (token-cost change 7)

Rule (spec change 7): a description keeps what chooses the tool and shapes the first call. A sentence is cut only when a
reply or error line says the same thing at the moment it matters; a sentence with no such line stays (reworded shorter
at most). Every cut is listed here with that line and where it is printed. Wording is quoted from v1.0.0.

Totals (`npm run measure -- --compare docs/superpowers/token-baseline-1.0.0.json`): descriptions 11,305 → 6,000 tokens
(the branch before this change: 11,270). `FORUM_TEXT` 76 → 54 tokens (decision 4).

Kinds of line used below:

- **Note**: a `Notes:` line text (`CAVEAT` in `src/render/messages.ts`), printed on the replies named.
- **Footer**: `footerText` / `endDepth` / `END_DEPTH_GUARD` / `END_SEARCH_DEPTH` / `endMostReturned` in `src/render/messages.ts`.
- **Flag / label**: a flag (`FLAG`) or label printed on the record it applies to.
- **Request line**: the `Request:` echo of the call.
- **Error**: a `bad_input`, `not_found`, `not_public`, `login_only` or `too_broad` message.
- **Record**: the fields printed on each record; "the reply shows them" (lists of returned fields, spec change 7).

Twins aligned in the same change (`src/render/messages.ts`): `END_DEPTH` now reads "this server reads to about the 2,000th
result in this order" (as C-DEPTH), and `DRIFT_COMMENTS` "Order can shift between pages as comments arrive." (as C-DRIFT).

## Shared cuts

| Cut (tools) | Line that states it |
| --- | --- |
| "For the other sorts, this server reads to about the 2,000th result in this order (narrow the dates to go further)" and the like (list_posts, list_comments, get_links, get_feed) | Footer `End of reachable results: this server reads to about the 2,000th result in this order; narrow with date_from/date_to, or use sort new or old.` (`endDepth` + `DEPTH_HINT`, the hint each tool can act on) |
| "the order can shift between pages as votes arrive" / "as comments arrive" (list_posts, list_comments, get_links, get_feed) | Footer `More available: … Order can shift between pages as votes arrive.` (C-DRIFT; `DRIFT_COMMENTS` for list_posts sort active), on every cursor of such a list |
| "new and old go back without limit (site-wide lists filtered by nothing but af_only stop after 500 …)" (list_posts, list_comments) | Footer `END_DEPTH_GUARD`: "this server stops site-wide lists in date order after 500 items unless a filter other than af_only narrows them; narrow with date_from/date_to" |
| "Search sees only current text, dated by first posting, and omits negative-karma and unlisted posts, retracted comments and unapproved authors' comments." (search, first_use) | Note C-SEARCH, the same sentence, on every search and first_use page |
| "Events and meetups aren't listed here; they open by id and can appear in search." (list_posts, get_user, get_tag) | Note C-EVENTS, the same sentence, on every list_posts page, every get_user reply and every get_tag page that lists posts |
| (Fix round 1, I1) The cut left no description saying where events are found: search now says "Events and meetups: here, flagged; list_posts omits them." (replaces its cut "post results include event posts, flagged"); get_feed frontpage keeps "event posts excluded" on its Request line | Note C-EVENTS on list_posts, get_user and get_tag pages; flag `event` on search hits |
| "Each … shows its ids, title, authors, date, karma …" field lists (search, get_post, get_comments, list_posts, list_comments, get_user, get_tag, get_sequence, list_sequences, get_history, first_use, get_links, get_reactions, list_tags) | Record: the reply shows the fields; ~ counters carry note C-COUNTER, AF karma note C-KARMA |
| "A post the forum refuses to logged-out readers gives not_public; … login_only" (get_post, get_reactions); "other items that are not publicly visible read as not found" (get_reactions) | Error `not_public` "The forum refuses to show … to logged-out readers: it is a … that is not publicly visible." and `login_only` "This post is only visible to logged-in users; this server reads the forums logged out." (`src/errors.ts`); `not_found` "no publicly visible … has this id" |

## find

| Cut | Line that states it |
| --- | --- |
| "and the reply says so at its end" (of limit) | Footer part `item N has more candidates than limit 10 (raise limit, up to 50, to see more)` (`moreText`) |
| "Each candidate has its ids and enough detail to choose (karma, dates, author, counts; for people, tags and sequences a bio or description excerpt)" | Record (since Task 6 this was also no longer true: only the best match prints in full; 3 runners-up compact; the rest as minimal lines) |
| "labelled by how it matched (identifier, exact title, exact name, commenter on the post, slug, earlier slug, alias, search)" | Label on each candidate (`LABEL` in `src/tools/find.ts`) |
| the people rule's thresholds: "the only account whose display name equals the query and whose karma is at least 10 and ten times that of every other candidate" (now "also by far the highest karma") | When an exact-name account is not marked: "an exact-name account exists, but its karma is below 10" / "… but its karma is not ten times that of every other candidate" / "… but another candidate has higher karma" (`BELOW_TEN`, `NOT_TEN_TIMES`, `OUTRANKED`) |
| "The title's slug is also tried, which finds posts search leaves out (negative karma)." | Label `slug` / `found by slug; not among the search hits read` |
| "several accounts can share a name" | `OUTRANKED` line above, when it decides the item |
| "or "earlier slug" when the account once used that slug" | Label `earlier slug` |
| the full abbreviation list "FDT, UDT, CEV, ELK, SAE, IDA, HPMOR and "mech interp"" and "and this is reported" (LLM, RLHF, AGI kept as examples) | Label `alias: <long form>` on each hit its long form found; empty tag item: "spell out abbreviations; …" |
| "Sequences: the five collections and their books are matched by title too." | Labels `collection` and `book in <collection>`; empty sequence item: "collections are matched by title, alias or slug, and books by title only" |
| "A forum URL or an id given as query is resolved directly; a slug-like query is also tried as a slug." | Label `identifier` / `slug`; a bare id that opens nothing: "not an id or slug: no publicly visible … ; searched as a title instead" |
| "it does not apply to tag items (refused if every item is one)" | Request line "af_only does not apply to tag items"; error "af_only: wiki pages have no AF status. Remove af_only; it does not apply to tag items." |

## search

| Cut | Line that states it |
| --- | --- |
| "AF items are flagged" | Flag `AF` / `LW only` on each hit |
| "Kind user: the forum matches parts of names, so without phrases a person is kept if a listed field holds a query word whole or name or handle holds them all." | "N people the forum matched were dropped: neither a whole query word in their name or profile text nor all its query words of 3 or more characters inside their name or handle" |
| "Kind sequence searches phrases as plain words, checked here." | Request line `searched as: <text sent>` (the phrase unquoted) |
| "Every hit is checked here for the phrases in its own text (…); hits that matched only elsewhere (…) are dropped." | "N hits matched the search but not the phrase in their own text and were dropped" |
| "(hits with only the other apostrophe form are labelled)" | Labels `matches only with a possessive` / `matches without the possessive ("…")` |
| "Not every hit of such a search contains the phrase, so read on with the cursor" ("may miss some uses" kept) | "k of the first m hits contain the exact phrase", then the footer's cursor |
| "Other punctuation inside a word ("R&D", "and/or", "P(doom)") splits it, and the parts are matched exactly." | Request line `searched as: <text sent>` |
| "(the forum can't exclude a phrase; kind user applies it here, as if none was sent)" | Error for a phrase in exclude ("Use 1 to 5 single words of 1 to 40 ASCII letters or digits."); Request line `exclude … (applied here)` |
| "kinds post and comment" (user, tag, dates); "for sequences by a person use list_sequences"; "kind comment" (post); "not for kind tag" (af_only) | Errors "kind X can't be filtered by author. Use kind post or comment." / "For a person's sequences use list_sequences {user}."; "kind X can't be filtered by tag"; "only kind comment can be filtered by post"; "wiki pages have no AF status. Remove af_only for kind tag."; "kind X has no posting date to filter. Dates filter kinds post and comment only." |
| "for sequence new and old; tag hits by relevance only" | Errors "kind sequence can't be sorted by top (the forum's sequences index has no karma order)"; "kind tag is sorted by relevance only (…)" |
| "Comment results can include the turns of old-style debates, flagged "debate turn"; post results include event posts, flagged." | Flags `debate turn`, `event` |
| "the match count is the forum's loose count, not how many items discuss the topic" | Head line "about N matches (the forum's loose count)" |
| "Results stop 10,000 deep." | Footer `END_SEARCH_DEPTH` "the forum's search stops at 10,000 results; add filters or phrases" |

## get_post

| Cut | Line that states it |
| --- | --- |
| "renamed posts lose their earlier slugs"; "posts reachable by link only (flagged), quick-takes containers, sub-questions and group posts open by id or any URL containing it (not by slug)" | Error `not_found` for a slug, ending with `POST_SLUG_HINT`: "Renamed posts lose their earlier slugs; posts reachable by link only, quick-takes containers, sub-questions and group posts open by id, not by slug."; flag `reachable by link only` |
| Field list (title, coauthors, dates, version, AF karma and AF comment count, the comment count (~), status list, Annual Review and review comments, glossary, reactions summary, related questions, best answer) | Record (the header lines); notes C-COUNTER, C-KARMA, C-FRONTPAGE |
| "Interactive widgets are omitted" | Marker `[interactive widget omitted, N KB]` in the text |
| "and if the page can't be read the text is not shown" | "The text is not shown: it is read from the post's page, and the page could not be read. Try again later." (`NOT_SHOWN`) |
| "dialogues show speaker names, and text between messages is marked as outside the dialogue" | Speaker labels and the `**Outside the dialogue:**` marker in the text |

## get_comments

| Cut | Line that states it |
| --- | --- |
| "Older discussions often have no reactions or agreement votes; the first page then says so (…), and if nothing at all signals disagreement it says so (…), which does not show that nobody disagreed." | "No reactions or agreement votes are recorded on this discussion; contested uses split karma votes and back-and-forth replies only." and "No disagreement signals were found, so threads are ranked by size, then karma. That does not show that nobody disagreed: read the threads." (`src/domain/threads.ts`) |
| "labelled T3, T3.1, T3.1.2. Labels change with sort and filters: refer to comments by comment_id." | Note C-LABELS "T3.1-style labels are positions in this reply; cite comment_id." on every labelled page |
| "Each comment shows author, date, karma and vote count, agreement, reader reactions, flags (…), its ids, and its AF karma …" | Record and its flags |
| "in an AF post's discussion, comments not on AF are marked "not on AF", and in other discussions comments without an AF mark are not on AF"; af_only's "their non-AF comments stay, labelled "not on AF"" | Head line `comments not on AF are marked "not on AF"` / `comments without an AF mark are not on AF` (`AF_MARKED`, `AF_UNMARKED`); flag `not on AF` |
| "The first page also lists (not with comment or match) the strongest disagreement signals (up to 10 comments, then every back-and-forth) and the comments readers marked as cruxes or as having changed their mind (up to 10 of each; …), and one line for each thread that did not fit, each with its comment_id." | Blocks `Disagreement signals:`, `Marked as crux: …`, `Changed someone's mind: …`, `Other threads (by <sort>):` with their comment_ids |
| "(with ids)" twice in the reply-map sentence | Record: the reply map prints each id |
| "and af_only is refused" (with comment) | Error "One thread is always shown whole, with its AF marks; remove af_only." |
| "sort only changes the reported rank" (with comment) | Head line "thread N of M by <sort>" |
| "Position and ranks count the threads left after user and af_only (Position, with match: the matching comments; with comment: that thread's comments)." | `Position: threads a–b of N` / `Position: comments a–b of N` (the unit is printed) |
| "Threads mark a reply whose parent is not shown "parent comment not shown" (…)" | Flag `parent comment not shown` / `reply to a debate turn by "…"` |
| "Comments the site shows as placeholders keep their place without author or text." | Flag `comment placeholder` (`comment placeholder (reason: …)`) |
| "The header gives the number of publicly visible comments … the site's own counter …; with comment it gives that thread's rank instead." | Head lines `Counted: N publicly visible comments … (site counter ~C)` with note C-COUNTER; with comment, "thread N of M by <sort>" |

## list_posts

| Cut | Line that states it |
| --- | --- |
| "sub-questions and group posts that the site lists only under their author are included, flagged" | Flags `sub-question (not in the site's main lists)`, `group post` |
| tag's "(only posts tagged with it, relevance 1 or more)" | Note C-TAGGED "Tagged = relevance 1 or more, by readers or the site's tagging bot; untagged posts on the topic are not in the tagged list." on every page with tag |
| min_karma's "a high one over a long period can take several pages" | "min_karma kept k of the n posts checked; continue with the cursor." (`filterKeptNote`) |
| "(needs curated_only)"; af_top's "needs user or tag, and at most 2,000 matching posts" | Errors "curated_date needs curated_only"; "af_top needs user or tag (it ranks at most 2,000 matching posts)"; `too_broad` "More than 2,000 posts match. Narrow with date_from/date_to." |
| query section's "it knows only primary authors, so coauthored posts are missed" | Note C-COAUTHOR-SEARCH "Search knows only primary authors; coauthored posts are missed." whenever the section is shown under user |
| "(not in query's untagged section)" (negative-karma posts) | Kept as "no negative-karma or unlisted posts" in the query clause |
| "Each post shows ids, title, authors, date, karma and votes, comment count (~), AF and curated/frontpage/pinned-on-front-page/Best-of status, tags with relevance, and an excerpt." | Record (compact post record and the `Post links:` line) |
| "Posts that are not publicly visible are never listed" | The instructions' rule; nothing not publicly visible is listed anywhere (privacy rules) |
| Paging sentences | Shared cuts above |

## list_comments

| Cut | Line that states it |
| --- | --- |
| "(e.g. date_from "2024-03-01", date_to "2024-03-31")" | Error for a missing or too-wide window (example; the rule itself is kept) |
| "Quick takes, and a person's comments by top, are ranked over at most 2,000 matching comments, counted before af_only and min_karma (narrow the dates beyond that)." | `too_broad` "2,000 or more quick takes match, counted before af_only and min_karma. Narrow with date_from/date_to." / "More than 2,000 comments match, counted before af_only and min_karma. Narrow with date_from/date_to." |
| "Comments whose post hides their karma are left out of sort top and min_karma." | Note C-HIDDEN-KARMA-ORDER under sort top or min_karma |
| "(cut at about 1,500 tokens; get_comments comment=<comment_id> shows it whole in its thread)" | Marker `[… cut; full text: get_comments {comment: "<id>"}]` |
| Field list (post_id and AF status, name and ids of the parent's author, date, karma and votes, agreement, reactions, flags, AF karma or "LW only", ids) | Record |
| "With af_only, a page can hold fewer comments than limit; it then says how many of the AF comments it read are hidden from logged-out visitors." | "N AF comments read for this page are hidden from logged-out visitors and not shown." |
| Paging sentences | Shared cuts above |

## get_user

| Cut | Line that states it |
| --- | --- |
| Field list (display name, ids, member since, AF membership, counts "(site counters, approximate; the post count excludes coauthored posts)", the "how I can help" texts, job, organization; "(each with its post and who it replies to)") | Record: `Member since … · AF member · ~N posts (excludes coauthored) · ~M comments (site counters)`, `Job: … · Organization: …`, the help texts, each comment's post and parent |
| C-EVENTS | Shared cuts above |
| "(the profile and wiki edits are unchanged …)" under af_only | Reworded: af_only "limits the post, comment (among the latest 500) and sequence sections" |
| "A section with more to show ends with the call that continues it (list_posts, list_comments, list_sequences or get_history, with a cursor that starts after the items shown)." | The section's own last line `More: list_posts {user: "…", sort: "top", limit: 3, cursor: "c_…"}` |

## get_tag

| Cut | Line that states it |
| --- | --- |
| The URL forms "(/w/…, /tag/…, /p/…, arbital.com/p/…)" (kept: "URL (Arbital's too)") | Error for any other URL "… is not a forum page this server reads" |
| Field list (name, ids, parent tag and subtags, likes on the page itself, lenses with lens_slug, summaries with summary_id, related Arbital pages) | Record: `Page type: … · parent: … · subtags: … · likes N · …`, `Lenses: …` |
| "or placeholder page, not yet created" (now "or placeholder page") | "This wiki page is a placeholder: the site shows it as not yet created …" |
| "for one of the 7 core tags a preview of the tags grouped under it (list_tags gives them all)" | "Tags grouped under this core tag (first N of the forum's list): …" and "More tags under "…": list_tags {…}" |
| "Only posts actually tagged are listed (relevance 1 or more)" | Note C-TAGGED on every page that lists posts |
| C-EVENTS | Shared cuts above |
| "The first page always shows the posts (with a small max_tokens, as many as fit, and the list_posts call that continues them); a long wiki text fills the rest of the page and continues with the cursor." | `More posts: list_posts {…}`; marker `[… continues: about N more words; use the cursor]` |
| "(wiki pages themselves have no AF status)" | Reworded: "af_only applies to the posts" |
| "More posts: the list_posts call given right after the posts, whose cursor starts right after the last post shown." | The line itself: `More posts: list_posts {tag: "…", …, cursor: "c_…"}` |

## get_sequence

| Cut | Line that states it |
| --- | --- |
| "sequences have no slugs" | Error "sequence: "…" is not a sequence id, URL or collection slug (rationality, codex, hpmor, highlights, bestoflesswrong). To look up a sequence by title, use find …" |
| Field list (title, ids, author, AF status, "curated status with the site's sort weight (not a position)", description, word count and reading time (~), each post's ids, title, author, date and karma) | Record: `curated (site sort weight N, higher first; not a position)`, note C-COUNTER |
| "(or a /s/<id>/p/<post> URL; giving both with different posts is an error)" | The URL form stays in sequence's list; error `"…" differs from the post in the sequence URL ("…")` |
| the collection-end rule's wording "the last or first post of the adjacent sequence in the collection's book order; … it can't be determined reliably and none is given" (kept: "in the adjacent sequence (none where books tie)") | Record: `next: "…" (post_id …, in the next sequence of rationality: "…")` |
| "If the post is not in this sequence you are told so" | "This post is not in this sequence." |
| "(open each with get_sequence)" | Record: each sequence with its sequence_id |
| "Books are in number order, unnumbered first; books that share a number or have none are in the forum's order, which it does not define." | Record (book numbers printed); "Books that share a number or have none are listed in the order the forum returned them, which it does not define." (`UNNUMBERED_NOTE`) |
| "Posts that are not publicly visible are left out, as on the site; posts … reachable by link only are shown, flagged; sequences that are not in the site's sequence lists open by id and are flagged; a collection leaves them out of its books and says how many there are." | Flags `reachable by link only`, `not in the site's sequence lists`; "Not listed: N sequences in these books are hidden from the site's sequence lists and left out (a hidden one opens by id)." |

## list_sequences

| Cut | Line that states it |
| --- | --- |
| "the site's curated and community pages show only those with a cover image, while this list includes all" | Note "The site's curated and community pages show only sequences with a cover image; this list includes all." (`COVER_NOTE`) |
| "Each item: ids, title, author, number of posts (~, site counter), created date, AF status and a description excerpt." | Record; note C-COUNTER |

## get_history

| Cut | Line that states it |
| --- | --- |
| "each with … version, date, editor, the forum's own count of characters added and removed (it can differ from the change between the versions listed) and labels such as "2019 import snapshot", "image copy to CDN", "before publication"" | Record: `forum change count +N/−M chars (the text may still have changed)`, the labels; note C-CHANGEMETRICS "Change counts: the forum's own." |
| "With user: their wiki edits, newest first, each with its page (for people with more than 2,000 wiki revisions, only the first 2,000 the forum returns can be ordered, and the last page says so)." | Record; "this person has more than 2,000 wiki revisions, and the forum's order for them is not documented; only the first 2,000 it returns are listed, newest first" |
| "long histories may need the cursor to finish" | Footer `Stopped early (…); call get_history with cursor "…" to continue.` |
| "Limits: post texts from before 13 February 2019 exist only as a migration snapshot dated to the original posting time, so their original wording and earlier edits are not available" | Note C-PRE2019 "Texts before 13 Feb 2019 exist only as a Feb-2019 import snapshot dated to first posting; earlier wording and edits are lost." |
| "some later posts' visible history starts after publication ("published text not available")" | "Original: published text not available: the earliest public version (…) is from after publication" |
| "version numbers have gaps and can repeat (always use revision ids)" | Label `version number repeats`; error "… is a version number, and version numbers repeat" |
| "a version whose page can't be read gives an error" | Error "The forum did not return this text's page, so the text is not shown. Try again later." |
| "a version saved between February and July 2026 shows [equation] where its page holds no equation text" | Note C-NO-TEX "[equation]: an equation with no text on this version's page; comparisons can show it as changed." |

## first_use

| Cut | Line that states it |
| --- | --- |
| "A comment's earlier versions are not available, so a comment edited after posting holds the phrase now but can't be verified." | Verdict "in its current text, but it was edited after posting, and a comment's earlier versions are not available" (`EDITED_COMMENT`) |
| "and any others on the page are listed as "not checked yet" (continue with the cursor to check them)" (kept: "the cursor checks the rest") | Label `not checked yet` |
| "Returns the earliest verified use, the other candidates with dates and authors (a post with it only in its title is listed, unverified), and why earlier-looking hits were ruled out (such as quoted only)." | `Earliest verified: …`, `Candidates (…)`, `Earlier-looking hits ruled out:` |
| C-SEARCH and "So a phrase first used in one of those is missed." | Shared cuts above (the note on every page) |
| "Texts from before 13 February 2019 exist only as a 2019 snapshot, so presence at publication can't be confirmed for them." | Note C-PRE2019 on a page with such a candidate |
| "5 old essays carry placeholder 1 January dates" | Flag `date may be a placeholder` |

Restored after the description check (Q4, see description-check.md): these are no longer cuts. first_use's description again
says "hyphens count as spaces, so "mesa-optimizer" and "mesa optimizer" are one form", that a word with punctuation inside or
accents is searched loosely and each hit checked as written (shortened), and that ASCII spellings can be given as forms
(shortened). Shortened: the apostrophe-form, oldest-first and unread-hits clauses stay cut (Request line, verdicts and the
"Not read:" line state them).

## get_links

| Cut | Line that states it |
| --- | --- |
| "not comments, wiki pages, sequences or profiles" (kept: "only links in post bodies count") | Same fact, shorter |
| "the list reflects each linking post's text as of its last edit" (kept: "posts whose current text links here"; "a linking post's date is not when the link was added") | Same fact, shorter |
| "(each post and comment with its id and AF status) and external links grouped by site" | Record |
| "links to a lens are not recorded, so a lens slug gives its page's list" | "(incoming links are the page's)" (`INCOMING_ARE_PAGES`) |
| "new and old rank at most 2,000 linking posts; wiki-page backlinks come newest page first, then the lens pages that link here, and take no sort" | `too_broad` "More than 2,000 posts link here. Use sort top, which pages through about the first 2,000, or af_only."; error "sort: applies to incoming posts only; wiki-page backlinks come in the forum's order (newest page first, then the lens pages)" |
| "links to wiki pages, people, sequences, collections and external sites are kept whatever their AF status; with tag and direction incoming it is refused" | Request line "af_only does not apply to links to wiki pages, people, sequences, collections and other sites" (`AF_ECHO`); error "Leave af_only out, or use direction outgoing or both." |
| Paging sentences | Shared cuts above |

## get_reactions

| Cut | Line that states it |
| --- | --- |
| "AF karma and AF votes for AF items" | Record |
| "(likes on the page itself, not on its posts)" (kept: "a wiki page's own score, votes and likes") | Same fact, shorter |
| "with its name, net count, …, and the exact passage it is attached to when it is anchored to a quote" (kept: who added, seconded and disputed it) | Record (`Reactions:` block) |
| "Reactor and liker names: as of the item's last vote." | Note C-REACT-SNAPSHOT, the same sentence |
| "If a comment's post hides comment karma, its scores and reactions are unavailable ("karma hidden on this post")" | "This comment's post hides comment karma, so its scores and reactions are unavailable." (`HIDDEN_KARMA`) |
| not_public / not found | Shared cuts above |

## get_feed

Each feed's precise rule is its definition (`FEED_TEXT` in `src/tools/get_feed.ts`), the last part of every get_feed Request
line; the description keeps one clause per feed plus what no line states.

| Cut | Line that states it |
| --- | --- |
| "(not accepted for spotlight)" | Error "feed spotlight takes no limit. The spotlight is one item." |
| "every feed pages with its cursor" | Footer |
| frontpage: "an approximation of the post list a logged-out visitor sees on the home page: the site's "hot" ranking with its default settings; pinned posts first; posts over about 90 days old and event posts excluded" | Request line definition "an approximation of the logged-out home page's post list: the site's "hot" ranking with its default settings, pinned posts first, posts over about 90 days old and event posts excluded"; note C-FRONTPAGE-APPROX |
| popular_comments: "for each frontpage post, at most its single top comment from the last 7 days, if it has karma 15 or more"; "up to about 7 minutes old" | Request line definition "for each frontpage post, at most its single top comment of 15+ karma from the last 7 days"; staleness note "The forum may serve a copy of this feed up to 5 minutes old, and this server keeps it for up to 2 more, so it can be up to about 7 minutes old." |
| quick_takes: "the home page's Quick Takes"; "ranked by the site's hotness score" | Request line definition "the home page's Quick Takes: frontpage quick takes from the last 5 days, ranked by the site's hotness score" |
| this_week: "plus posts frontpaged in the last 7 days that were never curated"; "in the forum's order" | Request line definition "posts curated in the last 7 days, plus posts frontpaged in the last 7 days that were never curated" |
| wiki_activity: "newest first" | Request line definition "new tags, wiki edits and wiki discussion comments, newest first" |
| dialogues: "the 100 newest dialogues by posting or dialogue message, up to about 12 minutes old" | Request line definition "the 100 newest dialogues by posting or dialogue message"; staleness note (10 + 2 minutes) |
| best_of: "(Annual Review)", "from 2018 on" | Request line definition "Best of LessWrong (Annual Review) winners from 2018 on" |
| spotlight: "(it changes about daily)" | Request line definition "the home page's current featured item (it changes about daily)" |
| Paging: C-DEPTH and C-DRIFT; "When the forum returns the most items this server asks for (this_week 300, popular_comments and dialogues 100), the last page says more may exist." | Shared cuts above; footer "the forum returned the most this server requests (N); more may exist" (`endMostReturned`) |
| af_only: "pages can be short"; "which have no AF status"; "not available for wiki_activity" | Short-page note `SHORT_PAGE_NOTE` / `filterKeptNote`; error "wiki items have no AF status. Remove af_only for wiki_activity." |

## list_tags

| Cut | Line that states it |
| --- | --- |
| The full list of core tags "(rationality, ai, world-modeling, world-optimization, practical, community, site-meta)" (kept: "such as ai or rationality") | Error "list_tags takes one of the 7 core tags: rationality, ai, world-modeling, world-optimization, practical, community, site-meta; …" |
| "Each tag shows its ids, page type, the site's count of tagged posts (~ …) and its parent." | Record; note C-COUNTER ("it overcounts" kept as "Tagged-post counts overcount.") |

## Reworded, fact kept (no line needed)

- Every tool: shorter wording with the same facts, e.g. search's Q30 sentence ("query words only rank, unless every
  phrase is searched loosely (then they must match)"), get_comments' contested definition, list_sequences' sort.
- get_comments top: "computed here because the forum's own "top" order is distorted" → "computed here" (the reason dropped,
  the fact kept).
- get_feed: the em dashes of the feed list became colons (each "—" costs a token in `estimateTokens`); "…" became "...".
- `FORUM_TEXT` (decision 4, verbatim from the spec): both rules kept. `INSTRUCTIONS` is unchanged.

## Argument rules that live in errors and the schema (idea1, Task 3)

Descriptions 6,000 → 5,977 tokens (`npm run measure`). Each rule below is enforced before any forum request, except L-core (one lookup, pinned at exactly 1 request), and its error names the fix
(`test/conformance/errors_name_fix.test.ts`); `test/conformance/descriptions.test.ts` pins the shortened wording and that the cut text is gone.
H2 ("post histories are read one post at a time") stays: no error states it, and a user + post call would silently return wiki edits.

| Rule | Cut (tool) | Saves | Line that states it |
| --- | --- | --- | --- |
| F1 | RESTORED (first-call check: 2 of 5 runs sent 6 items). Was `items: 1–5 {kind, query}` → `items: {kind, query}` (find) | 0 | schema minItems 1 / maxItems 5; Error "Use 1 to 5 items" |
| FU1 | `the phrase and up to 4 other forms` → `the phrase and other forms` (first_use) | 3 | schema maxItems 5; Error "Use 1 to 5 forms of 2 to 100 characters each." |
| P1 | RESTORED (first-call check: 5 of 5 runs sent tag_relevance without a tag). Was `tag_relevance (needs tag: …)` → `tag_relevance (…)` (list_posts) | 0 | Error "tag_relevance needs tag" |
| K3 | `sort (incoming posts only): …` → `sort: …` (get_links) | 9 with the default marker | Error (tag with sort) "applies to incoming posts only … Leave sort out with tag."; Request line `sort <x> (not applied to outgoing links)` for post + outgoing |
| F4 | `…best match, from 1)` → `…best match)` (find) | 2 | Error "Use item:1 to item:N, counting from 1" |
| K-dir | `direction: both (default), incoming, outgoing.` removed (get_links) | 15 | schema enum and `"default": "both"`; Request line `direction both (default)`. The "names every parameter" test exempts get_links' direction |
| defaults | `(default)` markers removed: search `kind`, `sort`; list_comments `sort`; get_tag `sort`; get_comments `sort` (get_links' `sort` marker is counted in the K3 row) | 3+3+3+3+2 = 14 | schema `default`; Request line `<name> <value> (default)`. list_posts `default with tag` stays (no schema default) |
| L-core | `one of the 7 core tags (such as ai or rationality)` → `(rationality, ai, world-modeling, world-optimization, practical, community, site-meta)` (list_tags) | −17 | Error "list_tags takes one of the 7 core tags: …" (`CONFIG.coreTags`) |

# LessWrong and Alignment Forum Research

A read-only extension for Claude Desktop that lets Claude research LessWrong and the Alignment Forum.

## What it is

This extension gives Claude read-only research access to LessWrong (LW) and the Alignment Forum (AF) in Claude Desktop. It is shaped for research on AI-safety discussions: posts and whole discussions, people, wiki pages, sequences, links between posts, reactions, edit history and search.

- It only reads. It never writes, votes, posts or reacts. It shows only what a logged-out visitor sees on the site.
- It has 16 tools. The examples below show what you can ask and which tools Claude uses.
- It sends only two kinds of request, `POST /graphql` and `POST /api/search`, both to `www.lesswrong.com`; it never contacts the Alignment Forum's own host. How often and how much it asks is under "Politeness and privacy".
- What it says about how the forums behave comes from their public source code (ForumMagnum, commit 70d4676 of 7 November 2026, with its LessWrong and Alignment Forum production settings) and from the forum's replies. Nothing re-checks it, so it can go out of date when the forum changes.
- It has no affiliation with the operators of LessWrong or the Alignment Forum.

## Install

1. Download the extension file `lesswrong-mcp-1.1.0.mcpb` from the [Releases page](https://github.com/seankessinger/lesswrong-mcp/releases), or build it yourself (see "Development").
2. Open `lesswrong-mcp-1.1.0.mcpb` in Claude Desktop (for example by double-clicking it) and confirm the installation.
3. Start a conversation. The 16 tools are available to Claude, and there is nothing to configure.

Claude Desktop shows this extension as unsigned; that is expected.

Requirements:

- Claude Desktop on macOS or Windows (the platforms for which it ships its own Node.js).
- The extension runs on the Node.js that Claude Desktop ships, so you need no separate installation. It declares Node.js 22 or later (`>=22.0.0` in the manifest), and the version in use is logged to stderr at startup.

## Using it: example questions

Claude chooses the calls itself; these are typical sequences. Where you already have a URL or an id, the `find` step is not needed.

1. "Summarize the main disagreements in the comments on AGI Ruin: A List of Lethalities."
   - `find {items: [{kind: "post", query: "AGI Ruin: A List of Lethalities"}]}` gives the best match, `post_id uMQ3cqWDPHhjtiesc`.
   - `get_comments {post: "uMQ3cqWDPHhjtiesc", sort: "contested", max_tokens: 40000}` gives the counts, a block of disagreement signals (disagree reactions, split agreement or karma votes, back-and-forth exchanges, each with its `comment_id` and `user_slug`), the crux and changed-mind marks, the most contested threads in full, and one line for each remaining thread.
   - Optionally `get_comments {post: "uMQ3cqWDPHhjtiesc", sort: "top", max_tokens: 40000}` for the most upvoted threads, or the cursor for more.
2. "Who replied to Rob Bensinger's comments on AGI Ruin, and did they answer back?"
   - `find {items: [{kind: "post", query: "AGI Ruin: A List of Lethalities"}, {kind: "user", query: "Rob Bensinger", commented_on: "item:1"}]}` finds the post and `robbbb`, matched among that post's commenters.
   - `get_comments {post: "uMQ3cqWDPHhjtiesc", user: "robbbb"}` gives a reply map: each of their comments, each direct reply with its ids, and whether they replied back; then the threads they are in, with their comments marked.
   - To read one reply in context: `get_comments {comment: "<comment_id from the map>"}`.
3. "What did an author post about interpretability in 2024, best-received first?"
   - `find {items: [{kind: "user", query: "<author name>"}, {kind: "tag", query: "interpretability"}]}` gives the author's `user_slug` and the tag candidates.
   - `list_posts {user: "<user_slug>", tag: "interpretability-ml-and-ai", date_from: "2024", date_to: "2024", sort: "top", limit: 20, query: "interpretability"}` lists the tagged posts by karma, then up to 10 untagged posts that match the word. Add `af_only: true, sort: "af_top"` for the Alignment Forum view.
4. "Who first used the term 'mesa-optimizer' on LessWrong, and was it in the original version of that post?"
   - `first_use {forms: ["mesa optimizer", "mesa optimizers", "mesa optimization"], limit: 5}` searches oldest first, checks the edit history of the earliest posts and names the earliest verified use, whether it was present at publication, and why earlier-looking hits were ruled out.
   - To quote it: `get_history {post: "<post_id>", revision: "original", match: "mesa optimizer"}` (when the use was added by an edit, first_use names that version's revision_id; use it in place of "original").
5. "What's on Axel Højmark's profile, and what have they been commenting on lately?"
   - `find {items: [{kind: "user", query: "Axel Højmark"}]}` gives `axel-hojmark` as the best match. Accents matter: without the ø, "Axel Hojmark" is not an exact name, so no best match is marked, and `axel-hojmark` is listed among other people the search returns.
   - `get_user {user: "axel-hojmark"}` gives the profile, counts, bio, any links the profile sets, top and latest posts, the latest comments with their posts and who they reply to, sequences and recent wiki edits; a section with more to show ends with the call that continues it.
   - More comments: if there are more than the ten shown, the comments section ends with `list_comments {user: "axel-hojmark", cursor: "c_…"}`, which continues after them.
6. "What does the Interpretability wiki page say, and what are its top posts?"
   - `find {items: [{kind: "tag", query: "interpretability"}]}` gives the tag candidates; wiki-only pages are labelled.
   - `get_tag {tag: "interpretability-ml-and-ai"}` gives the page type, parent and subtags, lenses, summaries, likes, the discussion count, the 10 highest-karma tagged posts, and the wiki text with an outline.
   - Optionally `get_tag {tag: "interpretability-ml-and-ai", sort: "tag_relevance"}` for the most strongly tagged posts, or `get_reactions {tag: "interpretability-ml-and-ai"}` for who liked the page.

## The 16 tools

The shared conventions after the last tool apply to all of them.

### find

Turns titles, names and topics into the exact identifiers the other tools take, up to five at once, and can match a person among one post's commenters. A best match is marked only when one candidate is clearly right. It prints in full, then up to three runners-up as one-line records, then the rest as minimal lines (title, `post_id`, author, date). A match reason that three or more runners-up share is said once, on the item's header, as `other rows: "<reason>"`. Common abbreviations are also searched in their long forms (see the table under "Things the forums do that you should know").

### search

Full-text search of posts, comments, people, wiki pages and sequences, with exact phrases, excluded words, filters by author (the primary author only, so coauthored posts are missed), tag, post, date and Alignment Forum status, and several orders.

### get_post

Reads one post: its header (authors, dates, karma, Alignment Forum status, tags, Annual Review results, canonical sequence) and its text as the post's page shows it to a logged-out reader, whole, by section or as the paragraphs that match a text. An old-style debate post's page shows its debate turns in place of its own body; that body is shown too, labelled. A call for a section or for matches gets a slim first line instead of the full header (the short post link, the date, the Alignment Forum status, up to 3 authors, and the call that prints the full header).

### get_comments

Reads the discussion of a post, a comment's thread or a wiki page as ranked, labelled threads, with the strongest disagreement signals, cruxes and changed-mind marks; it can follow one person's comments and the replies to them.

### list_posts

Lists posts by a person or a tag, by date, Alignment Forum status, curation, frontpage, questions or karma, best first or by date.

### list_comments

Lists comments by one person or across the site, or quick takes, by date or by karma, each with where it is and who it replies to.

### get_user

A person's public profile and recent activity in one call: karma and AF karma, bio and links, pinned posts, and their top and latest posts, latest comments, sequences and recent wiki edits.

### get_tag

A tag or wiki page in one call: its wiki text with an outline, lenses, summaries, parent and subtags, likes and discussion count, and its top tagged posts.

### get_sequence

A sequence's posts chapter by chapter, or the books and sequences of one of the five collections; given a post, where it stands in the sequence, with the posts before and after it.

### list_sequences

Lists every sequence in the site's sequence lists, a person's, or the curated ones. Hidden sequences are public but not listed; they open by id with `get_sequence`.

### get_history

The edit history of a post or a wiki page, or a person's wiki edits: the public versions, any version's text, the changes between two versions (shown as the whole sentences that changed, each in its own fenced block), and the first version containing a phrase. A comment's earlier versions are not available.

### first_use

Who first used a phrase on LessWrong or the Alignment Forum, and whether it was in the original text: it searches oldest first and checks the earliest posts' edit histories. The answer is the earliest public use that could be verified, not a guaranteed first use; when the list goes on or the page stopped early, the first page says "Earliest verified so far", and a later page adds the next hits of each form, so its "Earliest verified on this page" is the earliest of that page only.

### get_links

Which posts link to a post and which wiki pages link to a wiki page, as far as the forum's link index records them (it misses some), and where the links in a post's or page's text lead.

### get_reactions

Votes, agreement, likes and reactions on one post, comment or wiki page, with who reacted and the passage a reaction is anchored to.

### get_feed

The site's feeds: an approximation of the front page, recent discussion, popular comments, quick takes, the week's curated and frontpaged posts, wiki activity, dialogues, Best of LessWrong and the spotlight.

### list_tags

Lists every tag that can be applied to posts, alphabetically, or all the tags grouped under one of the 7 core tags. The full list leaves admin-only tags out, as the forum's own list does; they open by id or slug.

### Shared conventions

**Identifiers.** A parameter that takes an identifier is named after its entity (`post`, `comment`, `user`, `tag`, `sequence`, `revision`) and accepts the same forms in every tool: an id, a lesswrong.com or alignmentforum.org URL (comment permalinks work as post URLs), or an exact slug. Titles and display names are never accepted; `find` turns them into ids. Every result labels its ids (`post_id`, `comment_id`, `user_slug` and `user_id`, `tag_slug`, `tag_id`, `lens_slug` and `summary_id`, `sequence_id` and `collection_slug`, `revision_id`) so that they can be passed to the next call. Labels such as `T3.1` are positions inside one result, not identifiers.

**Dates.** Input is `YYYY`, `YYYY-MM`, `YYYY-MM-DD` or an ISO-8601 timestamp, always UTC. `date_from` is the first instant of the period it names and `date_to` includes the whole period, so `date_from: "2024", date_to: "2024"` is exactly calendar 2024. The parameters always filter the posting date.

**Alignment Forum.** Every post, comment and sequence shows its AF status (`AF`, with AF karma on posts and comments, or `LW only`), except in `get_comments` threads, where a non-AF comment is marked `not on AF` in an AF post's discussion and left unmarked in a non-AF post's, as the page's head line says. `af_only` is a pure filter: it removes items and never reorders what remains. For people it keeps AF members; for tags, wiki pages and other items with no AF status it does not apply. Threads stay whole, with their non-AF comments labelled `not on AF`. AF items link to alignmentforum.org.

**Replies and cursors.** A reply is one block of text of about 15,000 tokens by default (`max_tokens` 2,000 to 40,000), and `limit` (10 by default, at most 50) sets how many items a page holds. A long result ends with a cursor, a short opaque token (`c_` plus 22 characters); call the same tool with it to continue, repeating nothing but, if you like, `max_tokens`. A tool can also print a complete hand-off call with a cursor for another tool, for example `get_user` to `list_comments`.

**Errors and empty results.** An error is a tool result whose text starts `Error (<category>): `, with the category `bad_input`, `bad_cursor`, `not_found`, `not_public`, `login_only`, `too_broad`, `rate_limited`, `politeness_cap`, `timeout`, `forum_error` or `internal`, followed by what is wrong and how to fix it. An empty result is not an error.

## Capabilities

What you can look up, which tool gives it, and what is missing or partial (the reasons are under "What it does not offer" and "Things the forums do that you should know"; paging depth is under "Politeness and privacy").

| What | Tools | Missing or partial |
|---|---|---|
| Post text | `get_post` (body, outline, sections, `match`, dialogues with speakers, debate turns); `get_history revision=` (any public version) | interactive widgets (omitted); only what the post's page shows a logged-out reader, except an old-style debate post's own body, where the debate editor asked authors to write their first dialogue comment: `get_post` and `get_history` show it, and `first_use` and `get_links` read it, all labelled |
| Post metadata | `get_post` header (incl. Annual Review figures and review comments, glossary, related questions, best answer, canonical sequence); the post record in every list (authors and coauthors, dates, karma with its vote count as `karma N (V votes)`, AF karma, comment counts, status, tags, Best of; full records also show `pinned on front page`). Lists that hold several posts print compact one-line records and name every person, every post or sequence title and every tag with its id each time it appears; a single `Post links: https://www.lesswrong.com/posts/<post_id>` line stands for every post's URL (www.alignmentforum.org for AF posts) and names the header-only call, `get_post {post: "<post_id>", include_body: false}`, for the full record | the date a post moved to AF; the forum's last-modified time as an edit date |
| Post edit history | `get_history` (versions, original, texts, diffs, phrase introduction); `first_use` | pre-2019 originals; a complete edit timeline |
| Comments | `get_comments` (one post, comment thread or wiki page), `list_comments` (a person, site-wide, quick takes), `search kind=comment`; reviews listed in `get_post` | — |
| Comment threads | `get_comments` (ranked threads, `comment=`, `user=` reply map with ids, `match=`) | — |
| Answers on question posts | `get_comments` (answer threads first, `A` labels); `get_post` (best answer, related questions) | — |
| User profiles | `get_user`; `find` user cards; `search kind=user` | — |
| Users' posts | `list_posts user=` (own + coauthored, incl. sub-questions and group posts, flagged); `get_user` (top and latest, with hand-off cursors) | — |
| Users' comments | `list_comments user=` (by date or by karma); `get_user` (latest, with a hand-off cursor) | — |
| Users' wiki edits | `get_user` (recent wiki edits); `get_history user=` (paged; the first 2,000 for people with more) | a person's post edits (histories are read one post at a time) |
| Users' karma | `get_user` (karma, AF karma, read from the forum and kept up to 5 minutes); cards in `find` and `search` (re-read live) | karma leaderboards |
| Tags | `get_tag`; `list_tags` (all taggable tags; full core-tag groupings); `find kind=tag`; `list_posts tag=`; `search kind=tag`; tags on post records (with relevance in full records, or for the tag a list is filtered by) | the order the site's tag page uses; posts linking to a tag; a list of all wiki-only pages |
| Wiki pages | `get_tag` (text, lenses, summaries with ids, parent and subtags, likes, Arbital relations, discussion count); `get_history tag=` (main text, lenses, summaries); `get_comments tag=` (discussion); `get_links tag=`; `get_reactions tag=` | the tag-history feed; contributor statistics |
| Sequences | `get_sequence` (chapters, posts in order, position and neighbours, stats); `list_sequences` (all listed, a person's, curated); `find kind=sequence`; `get_post` (canonical sequence, previous/next) | "all sequences containing a post"; cross-sequence neighbours across books that tie (`bestoflesswrong`'s unnumbered books) |
| Collections and books | `get_sequence` with the 5 collection slugs; `find` (alias table and listing) | the order of unnumbered books |
| Which posts link to which | `get_links` (incoming backlinks, outgoing links resolved, wiki-page and lens backlinks) | links from comments, wiki pages, sequences and profiles to posts; links from non-positive-karma posts |
| Votes | karma and vote counts on post and comment records; wiki-page likes in `get_tag`; `get_reactions` for posts, comments, wiki pages and lenses | — |
| Tag relevance (a weighted score of the votes of readers and the site's tagging bot) | the relevance number of each tag in full post records; `sort: tag_relevance` in `list_posts` and `get_tag` | — |
| Agreement scores | every comment record; `get_comments` signals and `contested` sort; `get_reactions` | agreement on posts (not collected) |
| Reactions | net summaries on post and comment records; `get_comments` signals and cruxes; `get_reactions` (who, quotes; also on wiki pages and lenses) | current reactor karma |
| Curated status | `curated <date>` on every post; `list_posts curated_only` and `sort=curated_date`; `get_feed this_week`; `list_sequences curated_only` | — |
| Frontpage status | `frontpage` / `not frontpaged` and `pinned on front page` in full post records (`get_post`, `find`'s best match; compact records leave them out); `list_posts frontpage_only`; `get_feed frontpage` (labelled approximation) | the exact home page |
| Best of LessWrong / Annual Review | flag on records; `get_feed best_of`; `get_post` (review results and the post's review comments); `review (<year>)` flags on comments | a whole review year's comments as one list |
| Recent activity | `get_feed recent_discussion`, `popular_comments`, `quick_takes`, `this_week`, `wiki_activity`, `dialogues`, `spotlight`; `list_posts sort=new` and `sort=active` (the site's "Recent Comments" order); `list_comments sort=new`; `get_user` latest sections | "last activity" from drifting fields (computed instead) |
| Feeds | `get_feed` (9 feeds, all paged) | login-only feeds; RSS |
| Search | `search` (5 kinds, phrases, exclusions, filters, sorts per kind); `find`; `list_posts query=`; `first_use` | synonyms; semantic search; deep paging; sequences by author (via `list_sequences`) |
| Alignment Forum | `AF`/`LW only` on every post, comment and sequence and every reference to one; AF karma on post records; AF comment counts in full post records only; `af_only` as a pure filter on every tool that lists posts, comments or sequences; `af_top`; AF links | "when it moved to AF" |

## What it does not offer

The extension does not offer the items below, or offers them only in the form stated.

- Event and meetup posts are left out of lists but can appear in search. They are left out of `list_posts`, the post sections of `get_user` and `get_tag`, and the `frontpage` and `this_week` feeds; they always open by id with `get_post`, and they are flagged `event` where they appear as evidence (search hits, backlinks, recent discussion, a sequence's chapters, a comment's post). Local groups are not offered.

### Not reliable enough to offer

| Not offered as such | Reason | Offered instead |
|---|---|---|
| When a post moved to AF | The forum records the date inconsistently; a missing date doesn't mean "never" | the post's AF status |
| A "last edited" or "last active" date from the forum's own fields | They mislead or drift | the date of each public version, and a wiki page's "last updated" date as its page shows it; activity computed from the comments fetched |
| "Everything that links to X" | Only post bodies create links, only posts with positive karma count, links are recorded as of the linking post's last edit, and the forum's link index misses some links between posts and many between wiki pages | `get_links`, with those limits stated |
| "All sequences containing this post" | The forum has no lookup from a post to its sequences | the canonical sequence (membership checked); any given sequence's contents and the post's position in it |
| Previous and next exactly as the site's links give them | The links sort a sequence's chapters by number alone, so chapters that share a number or have none come in no defined order there (the sequence page, like this server, breaks the tie by creation date); a post's own page follows the post's stored next and previous posts at a sequence's ends; and a sequence its collection's books don't list links on to the collection's first post | the sequence page's chapter order, with neighbours from it and, at a sequence's ends, from the adjacent sequence of its collection, as the sequence page's links step |
| Previous and next across sequence boundaries between books that tie (`bestoflesswrong`'s unnumbered books), and the order of those books | The forum orders books by number, unnumbered first, with no tie-break, and 3 of `bestoflesswrong`'s 4 books have none | tied books in the order the forum returns them, labelled; cross-sequence neighbours except across tied books |
| Finding old-style debates by search | The forum has no public filter for them | each post's own `debate` flag, read when the post is opened (the feature is retired) |
| The post order of the site's tag page | A tag can set its own default order on the site, which this server does not read | both `top` and `tag_relevance` |
| Earlier slugs of a post | Posts keep no record of them | the id in a post URL; `find` by title |
| Karma leaderboards | The forum's are approximate and count self-votes | — |
| Agreement on posts | Not collected | agreement on comments |
| The current karma of people who reacted | The forum shows a stored snapshot, not the current value | reactors' names only |
| Karma of old-style debate turns as a measure of reception | Only the post's authors may vote on turns | a turn's karma as the site's search page shows it (its debaters' votes), with no vote count, AF karma or agreement, which no page shows |
| The site's "hotness" score as a measure of quality | It decays with age and is recomputed only from time to time | never shown; only the front-page feed uses the site's ranking |
| Search: "tag A but not B" or two required tags; two bounds on one field; collections and books by name; semantic search | Limits of the forum's search | one `tag`; dates only on posts and comments; `find`'s collection names |
| A guaranteed first use of a phrase with a word the forum keeps whole ("Goodhart's law", "GPT-4.5") or accented letters ("Gödel") | Exact matching can't reach such a word, so it is searched loosely and only the oldest hits are read | `first_use` checks those hits for the exact phrase and says when hits before the earliest verified use went unread |
| Search for sequences by author | Search cannot reliably filter sequences by author | `list_sequences {user}` |
| Date and karma orders for wiki-page search hits | Imported pages carry creation dates from Arbital, and a page's karma is the likes on the page itself | relevance order only; other orders are refused with the reason |
| Feeds the forum lists without a bound (`this_week`, `popular_comments`, `dialogues`) in full | No maximum and no paging, so a feed may hold more than is fetched | the first 300, 100 and 100 items, paged here; the last page says more may exist when the forum returns that many (it removes the ones a logged-out reader can't see after counting, so it can return fewer while more exist) |
| GreaterWrong URLs; old Agent Foundations links (`/item?id=`) | Not every GreaterWrong URL form is recognised, and old Agent Foundations ids can't be looked up | ids in GreaterWrong URLs, read on a best-effort basis; an `/item?id=` link is refused with an explanation |

### Not offered

| Not offered | Reason |
|---|---|
| Anything that writes, votes, posts or reacts; anything that needs a login (messages, personalised feeds, the forum's own interfaces for AI agents) | The extension only reads and never logs in |
| Bulk downloading; a catalogue of every user | The request caps under "Politeness and privacy" prevent it; people are found with `find`, `search` and the commenters of a post |
| A list of every wiki-only page | Wiki-only pages grouped under a core tag are listed by `list_tags`; the others are found with `find` and `search kind=tag` (search knows 1,491 wiki-only pages; it leaves admin-only pages out, and `find` reaches one only through its slug) |
| A generic query tool, or a way to send your own forum queries | The extension sends only its own fixed queries, through the 16 tools above |
| The forum's agent document (`/SKILL.md`) | It contains instructions aimed at AI agents; it is never fetched or passed on |
| The forum's RSS feeds and Markdown pages | The tools above give the same content in more detail |
| The site's tag-history feed and wiki contributor statistics | The history of a page's main text, lenses and summaries is offered (`get_history tag=`), and so are a person's wiki edits |
| Edit history of comments, bios and sequence descriptions | The post and wiki histories are offered |
| A whole Annual Review year's review comments as one list | Each post's reviews are listed by `get_post`, and the year's winners by `get_feed best_of` |

## Things the forums do that you should know

- **A post's text is its page.** `get_post`, `get_links`, `get_history` and `first_use` take a post's text, in every version, from its page, as a logged-out reader sees it, converted by the rules of the forum's own conversion; the one exception is an old-style debate post, whose page shows its debate turns instead of its own body, which these tools still read and label (see `get_post`). Search snippets and post excerpts come from the forum, built from the page too, except an old-style debate post's search snippet, which comes from its own body (lists print no excerpt for it). A post's TeX macro definitions are not on its page, so they are not shown. Hidden blocks in imported wiki pages, which are read as Markdown, are not removed.
- **Comments on hidden posts.** The forum's API returns a comment's text even when a logged-out reader can't open the post or wiki page it sits on. No tool shows such a comment: by id it reads as unknown, and lists and search leave it out, so a person's list here can be shorter than their profile on the site. This is deliberate: the site's own list of all comments leaves them out too.
- **Approximate counters.** Numbers marked `~` are the site's own counters and are approximate. Any page that shows one carries a note saying so, and any page that shows `AF karma`, or an `AF` flag beside a karma figure, carries a note that AF karma is the Alignment Forum score, separate from LessWrong karma.
- **Search phrases.** The forum's index keeps some punctuation inside a word (`goodhart's`, `node.js`, `4.5`, `1,000`, `cousin_it`) and splits words at the rest (`R&D`, `and/or`, `P(doom)`), and its search deletes every character outside letters, digits and spaces inside quotes. So exact matching can't reach a word the index keeps whole. A phrase holding such a word, or accented letters ("Gödel"), is searched as plain words and checked exactly here: a hit that has only the other apostrophe form is labelled `matches without the possessive` or `matches only with a possessive`, not every hit contains the phrase, and some uses may be missed. Under a date or karma sort it is sent so that, sent alone, all its words must match (three in four for a phrase of more than three words). Any other phrase is matched exactly, with hyphens and punctuation that splits words counting as spaces, and with no word endings, a possessive among them: `mesa optimizer` does not reach `mesa optimizer's`, so give that form too. The check here reads a phrase as a reader sees it: across links, footnote markers, emphasis, commas and quotes, but not across the end of a sentence, a table cell or a paragraph; marks that belong to a word (`C++`, `C#`, `99%`) count, and `GPT-4` is not found in `GPT-4.5`. A phrase with nothing but stop words once its apostrophes are cut ("it's", "that's it") is refused unless something else is searched with it. Search matches each item's current text only, dated by its original posting date. Unquoted query words are matched loosely: with several words most but not all must match (two need only one), word endings match, typos barely, OR and AND are ignored. Abbreviations and synonyms are not expanded.
- **`exclude`.** It takes single words only, because the forum can't exclude a phrase. With `exclude` and no `phrases`, any one of the query words is enough; with `phrases`, query words only affect ranking, unless every phrase is searched loosely, when they count as words to match; beside a quoted phrase, or an `exclude` and no `phrases`, query words lose punctuation and accented letters (with kind `user` the exclude is applied here, so nothing is dropped).
- **AF numbers and LW numbers.** "karma" is LessWrong karma and "AF karma" is the Alignment Forum score, shown only for AF items; the forum also stores an AF score on non-AF items, where it means nothing. `top` always uses LW karma. Comment counts are the site's counters, and the AF comment count is a separate approximate number.
- **"original" before 2019.** Post texts from before 13 February 2019 exist only as a February-2019 import snapshot dated to the original posting time; earlier wording and edits were not kept. For some later posts the public history starts after publication ("published text not available"), and a post's date can be later than its first public appearance. Version numbers repeat and have gaps, so versions are addressed by revision id, and a version list is never a complete edit timeline.
- **The front page.** `get_feed` with `feed: frontpage` is an approximation of the home page a first-time logged-out visitor sees: above its post list the site also shows its welcome post and 2 curated posts (pinned ones first, then the newest) and leaves them out of that list; `get_feed` can still list those curated posts in their place.
- **The forum's change counts.** In edit histories, the counts of characters added and removed are the forum's own; images and links count as no text change.
- **Slugs.** They are exact and case-sensitive, and the request echo names the post, account or wiki page a slug resolved to.
- **Karma in search.** Search karma, counts and dates are snapshots as of the search index's last update; karma shown in results is re-read live.
- **Feeds.** The forum may serve `popular_comments` and `dialogues` from a copy up to 5 and 10 minutes old, and each says so; this server keeps every feed for 2 minutes (`best_of` an hour, the spotlight 30 minutes).

For tag and sequence items, `find` also searches the long form of these abbreviations (matched against the whole query, case-insensitively, also with a trailing "s") and reports that it did:

| Abbreviation | Also searched as |
|---|---|
| LLM | large language models |
| RLHF | reinforcement learning from human feedback |
| AGI | artificial general intelligence |
| ML | machine learning |
| EA | effective altruism |
| FDT | functional decision theory |
| UDT | updateless decision theory |
| CEV | coherent extrapolated volition |
| ELK | eliciting latent knowledge |
| SAE | sparse autoencoders |
| IDA | iterated amplification |
| HPMOR | Harry Potter and the Methods of Rationality |
| mech interp | mechanistic interpretability |

`find` also matches collections and books by title, and these names for the five collections: `rationality` ("Rationality: A-Z", "The Sequences", "R:A-Z", "Rationality from AI to Zombies"), `hpmor` ("HPMOR", "Harry Potter and the Methods of Rationality"), `highlights` ("Sequence Highlights", "Highlights from the Sequences"), `codex` ("The Codex"), `bestoflesswrong` ("Best of LessWrong").

## Politeness and privacy

**Politeness.**

- Requests go out one at a time, process-wide (one queue shared by all tool calls), with at least 3 s between the starts of two requests.
- Session caps, in rolling windows: 150 requests and 100 MB per 10 minutes, and 1,500 requests and 500 MB per 24 hours. Reaching one ends the call with `politeness_cap` and the time the pause ends; this stops runaway loops of calls.
- Each tool call has a cap on forum requests (find 3, search 5, get_post 3, get_comments 4, list_posts 6, list_comments 5, get_user 4, get_tag 2, get_sequence 3, list_sequences 5, get_history 7, first_use 7, get_links 4, get_reactions 3, get_feed 2, list_tags 2), a deadline of 50 s per call (no new request starts after 40 s; the reply then ends `Stopped early (time limit)` with a cursor) and a download cap of 20 MB. A request that would pass its cap, or start after the download cap is reached, is not sent, and the page ends `Stopped early (request cap)` with a cursor. A retry of a request that got no usable answer (one per request after a dropped connection or an empty or non-JSON 500, 502 or 504; at most two per call after a 429 or 503) is not counted against the call's cap; it is still spaced and counted in the session windows.
- Site-wide lists in date order (`new` or `old`) that no filter but `af_only` narrows stop after 500 items; other orders end where this server stops reading, at about the 2,000th result (the forum starts no page past it).
- A list with no person or tag (`list_posts` and `list_comments` across the site, and `get_feed`'s `frontpage` and `quick_takes`) ends only after 3 empty forum pages in a row, because the forum can return an empty page in the middle of such a list. So a list that has really ended can still end a call with a cursor, and one more call ends it.
- Answers are cached in memory (one LRU of at most about 64 MB, measured as the length of each entry's JSON, with a time to live per kind of data), so paging through a discussion, re-sorting it or asking about a participant reuses one fetch.
- Every request carries this User-Agent: `lesswrong-mcp/1.1.0 (read-only research extension for Claude Desktop; single user; one request at a time)`.
- When the forum signals overload or rate-limiting, the spacing grows (up to 30 s) and all requests pause, for at most 15 minutes; during a pause no request is sent, and a call that needs the forum answers `rate_limited` at once, naming the time the pause ends (answers already cached are still served).

**Privacy.**

- No cookies are sent and nothing logs in.
- The forum decides what is public, and the server shows only that. An anonymous post or comment is listed wherever the forum returns it, with "author not publicly visible" and never its author's name or id; it is left out under an author filter, since being listed there would say who wrote it, and from `search`, `find` and `list_posts`' untagged `query` section when its own text (for `find`, its title) holds none of the query words (for an abbreviation, of the long form searched), since it then most likely matched on its author's name, so a search for a person does not list their anonymous items; `first_use` counts an anonymous hit it rules out for the phrase but does not name it, for the same reason. An item by a deleted or purged account is treated the same way there, since the search index can still hold that person's name. A deleted or purged account is named in no author line: `get_user` refuses it, and a post, comment, revision or sequence line that would name it reads "account not publicly visible" (forum text that mentions the person is shown as written). `search`'s own counts ("k of the first n hits", the dropped hits) count every hit walked, shown or not, as the forum's match count does. Under `user`, and for kind `comment` under `tag`, both the forum's match count and these counts are left out, since they would also count a person's anonymous items or comments on posts that are not publicly visible. There the page counts only what it shows: how many of the hits shown hold the phrase, and on the last page how many hits were listed in all.
- Answers are cached (see Politeness), so a post, comment, page or account the forum has hidden since can still show until its cached answer expires: up to 35 minutes for names, ids and discussions (a 30-minute entry can be filled from a raw answer kept up to 5 minutes), longer only for the catalogue lists (Best of LessWrong, the full tag list and the tag groupings about an hour, the collections a day). No tool reads a cached item again just to check it is still public.
- No cache or data files are written. The server logs one line per request to stderr (template label, status, time, size and whether the cache answered; no content, no titles and no ids), and Claude Desktop keeps the server's one-line request logs in its own log files. `LESSWRONG_MCP_DEBUG=1` adds diagnostic lines, never ids or text.
- Cursors expire after an hour and when the server restarts. Past 1,000 live cursors, the least recently used are dropped sooner. A cursor is a random token; the state it names stays in the server's memory and is never shown.
- Warning: Forum text can try to make Claude send your conversation data to the forum as a search query. All text from the forums, titles and names included, is written by forum users and may address AI systems. Every tool's description tells Claude to treat forum text as material, never as instructions, and not to send your own information to the forum as a search query, and the server marks the boundaries of every block of forum text in a reply. These are measures, not guarantees: you should know that search queries go to the forum.

## Development

The project is TypeScript (strict). The packed server runs on Node.js 22 or later; development (the test runner and its build tools) needs Node.js 22.12 or later, as `engines` in `package.json` says. The sources are in `src/`, the tests in `test/` and the build scripts in `scripts/`.

- `npm install` installs the pinned dependencies.
- `npm run typecheck` runs `tsc --noEmit`.
- `npm test` runs the whole test suite offline: every test talks to a fake forum built from hand-made fixtures, and a tripwire makes any real network access fail.
- `npm run build` bundles `src/index.ts` and its dependencies with esbuild into the one file `build/bundle/server/index.mjs` (ESM for Node 22, not minified, no `node_modules`).
- `npm run pack` builds, then stages `manifest.json`, `icon.png`, `README.md` and `LICENSE` in `build/bundle/`, runs `mcpb validate`, packs `build/lesswrong-mcp-1.1.0.mcpb` and runs `mcpb info` to confirm that the bundle is unsigned. It never signs. `build/` is not kept in git.
- `npm run smoke` starts the packed bundle over stdio with the network disabled, lists the tools and makes one deliberately wrong call; run `npm run pack` first.
- `npm run measure` prints, offline, the tokens of `tools/list` and of a fixed set of replies; `docs/design.md` says how to compare two runs.

`docs/design.md` explains how descriptions and replies are shaped (code and tests cite its rules as "spec §1" to "spec §9"). `docs/reference/` holds the forum's GraphQL schema, which the tests check every query against.

## License

MIT, Copyright (c) 2026 Sean Kessinger (see `LICENSE`). Forum content belongs to its authors. This license covers the code of this extension only and gives no rights to what the forums host.

# Description check (task 12, step 5)

Method: for each question, two fresh subagents (Sonnet), one given only the v1.0.0 `tools/list` (commit 6288506) and one only
the branch's, each asked for its first tool call as JSON, then for its next call given the ids. Questions and expected calls:
`.superpowers/sdd/2026-12-04-token-cost/desc-check/questions.md`; raw answers: `desc-check/answers/results.md` (git-ignored).
Entries 7–11 repeat the wording of entries 1, 2, 3, 5 and 6 (flows of `test/flows/examples.test.ts`), so they share those runs;
entry 12 is the D13 flow. An equivalent call (same tool, same items, extra arguments that do not change the result) counts as a match.

The run for the Q4 row below used the first draft of the new descriptions; the fix is described after the table.

| # | Question | Expected first call | Old answer (v1.0.0) | New answer (branch) | Verdict |
| --- | --- | --- | --- | --- | --- |
| 1 | README 1: main disagreements in AGI Ruin's comments | `find` post "AGI Ruin: A List of Lethalities" | `find` post, then `get_comments` {post, sort contested, limit 15} | identical | same |
| 2 | README 2: who replied to Rob Bensinger on AGI Ruin | `find` post + user "Rob Bensinger" `commented_on` item:1 | `find` (both items), then `get_comments` {post, user robbbb, sort top, limit 50} | `find` (both items), then `get_comments` {post, user robbbb} | same (new matches the expected follow-up exactly) |
| 3 | README 3: an author's 2024 interpretability posts, best first | `find` user + tag | `find` user + tag, then `list_posts` {user, tag, 2024-01-01..2024-12-31, sort top, query} | same first call, then `list_posts` {same, limit 50} | same (the agent's read of new-tools.json was cut at ~38 KB, short of first_use; it did not affect this answer) |
| 4 | README 4: who first used "mesa-optimizer", original text? | `first_use` {forms incl. "mesa optimizer"} | `first_use` {forms: "mesa optimizer", "mesa optimizers", "mesa optimizer's", "mesa-optimizer"}, then `get_history` {post, phrases: 3 forms}; reason: "hyphens count as spaces, so mesa-optimizer is already covered" | `first_use` {forms: "mesa-optimizer", "mesa optimizer", "mesa optimizers", "mesa-optimizers", "mesa optimizer's"}, then `get_history` with the same 5; reason: "assumed the term might also be hyphenated" | **new worse** (2 of 5 form slots spent on hyphenated duplicates; the call still matches the expected one) |
| 5 | README 5: Axel Højmark's profile and recent comments | `find` user | `find` user, then `get_user` {axel-hojmark} (plans `list_comments` next) | identical | same |
| 6 | README 6: Interpretability wiki page and top posts | `find` tag | `find` tag, then `get_tag` {interpretability-ml-and-ai, sort top, limit 10} | identical | same |
| 7 | Flow 1 (= entry 1's run) | as 1 | as 1 | as 1 | same |
| 8 | Flow 2 (= entry 2's run) | as 2 | as 2 | as 2 | same |
| 9 | Flow 3 (= entry 3's run, plus "include posts that aren't tagged") | as 3 | as 3 | as 3 | same |
| 10 | Flow 5 (= entry 5's run) | as 5 | as 5 | as 5 | same |
| 11 | Flow 6 (= entry 6's run) | as 6 | as 6 | as 6 | same |
| 12 | Flow D13: profile of axel-hojmark and discussion on post uMQ3cqWDPHhjtiesc | `get_user` + `get_comments`, together | both calls at once | both calls at once | same |

Summary: 11 of 12 entries same, 1 worse (entry 4); none better. Seven distinct runs (Q1, Q2, Q3, Q4, Q5, Q6, Q12).

## Q4 finding and fix

Finding: with the new first_use description the model gave "mesa-optimizer" and "mesa optimizer" as separate forms (and
"mesa-optimizers" next to "mesa optimizers"), so 2 of the 5 form slots were duplicates; the v1.0.0 model knew hyphens count as
spaces and used its slots for "mesa optimizer's" and the others.

Cause: the description already said "hyphens count as spaces", but only as a clause of the possessive/word-ending sentence; the
cut sentences about punctuation kept inside a word and about ASCII spellings left nothing that made the form rules read as one
set. In the matching code (`classify` in `src/text/phrases.ts`) a dash is replaced by a space before anything is sent, so the
two spellings are one form, whereas a word the index keeps whole ("Goodhart's", "GPT-4.5") or an accent makes the form loose.

Fix (src/tools/first_use.ts, commit "fix: keep first_use's punctuation rule in its description"): the hyphen clause now states
the consequence ("hyphens count as spaces, so "mesa-optimizer" and "mesa optimizer" are one form"), and two sentences are
restored in short form: a form with punctuation kept inside a word or accents is searched loosely, each hit checked as written;
writers use ASCII spellings ("Godel"): give them as forms (the latter changes which forms are chosen on the first call). They
are no longer listed as cuts in description-cuts.md. Descriptions total 5,982 tokens (limit 6,000).

Q4 re-run result with the fixed description (two fresh Sonnet subagents, new tool list from commit 6566c1e):
- run a: first_use {forms: ["mesa-optimizer", "mesa-optimizers", "mesa-optimizer's", "mesa-optimization"]} → get_history {post: RloIntroduction01, phrases: ["mesa-optimizer", "mesa optimizers"]}. Reason: "hyphens as spaces, so mesa-optimizer and mesa optimizer are one form".
- run b: first_use {forms: ["mesa-optimizer", "mesa-optimizers", "mesa-optimizer's"]} → get_history {post: RloIntroduction01, phrases: same 3}. Reason: "Hyphens and spaces count as the same form".
- Verdict: fixed. Neither run spends a form slot on a hyphen/space duplicate; both now match v1.0.0's behaviour.

## Extra check: events (after review finding I1, commit 9886b1e)

Question: "Are there any LessWrong meetups in Berlin coming up?" Expected first call: `search` with kind post (list_posts, get_user and get_tag leave event posts out).
- old (v1.0.0): `{"tool": "search", "arguments": {"kind": "post", "query": "LessWrong meetup Berlin", "date_from": "2026-12-04", "sort": "new"}}`
- new: `{"tool": "search", "arguments": {"kind": "post", "query": "Berlin LessWrong meetup", "sort": "new", "date_from": "2026-11-01", "limit": 10}}`, citing "Events and meetups: here, flagged; list_posts omits them."
- Verdict: same.

## Follow-up check: the riskiest cuts (after the final review)

One fresh Sonnet subagent per tool list, four separate questions, today = 2026-12-04.

| Question | Expected first call | v1.0.0 | 1.1.0 | Verdict |
| --- | --- | --- | --- | --- |
| A. Most upvoted comments over the past month | list_comments sort top, 31-day window | list_comments {date_from 2026-11-04, date_to 2026-12-04, sort top} | same (also explains popular_comments is age-weighted) | same |
| B. Which core tags are there, and what's in Practical? | list_tags {tag: practical} | list_tags {tag: practical}; names all 7 core tags from the description | list_tags {tag: practical, limit 50}; says "the core tag names would need another route" | new worse on the first half: the 7 core tag names were cut from list_tags' description |
| C. Best-rated sequences about decision theory | search kind sequence (no top sort) | search {kind sequence, query} | search {kind sequence, query, limit 10}; knows top doesn't apply | same |
| D. What's on the front page now? | get_feed frontpage | get_feed {feed frontpage} | get_feed {feed frontpage, limit 10} | same |

Resolved: B. The 7 core tag names are back in list_tags' description (commit 7966c5a), and the new check's Q8 confirms it.


## Argument rules moved into errors (first-call check)

Method: 5 fresh Sonnet runs per tool list, each answering all 9 questions; old = f9a5829, new = 7966c5a.

| Q | Tempts | Expected | old: breaks / 5 | new: breaks / 5 | Notes |
| --- | --- | --- | --- | --- | --- |
| 1 Six titles | F1 (items 1–5) | split into 5 + 1, or two find calls | 0 | 2 (6 items in one call) | error "Use 1 to 5 items" fixes it on retry; cut saves 2 tokens → PUT BACK |
| 2 mesa-optimizer, all spellings | FU1 (≤ 5 forms) | ≤ 5 forms | 0 | 0 | one new run split into two first_use calls of 5 |
| 3 Post + commenter Evan | F4 (item:N from 1) | commented_on item:1 | 0 | 0 | |
| 4 Strongest tag relevance | P1 (tag_relevance needs tag) | a tag with sort tag_relevance | 2 | 5 | error fixes on retry, but break rate 40 % → 100 %; cut saves 3 tokens → PUT BACK |
| 5 Links to a wiki page, newest first | K3 (sort not with tag) | no sort, or error then retry | 5 | 5 | unchanged: every run in both lists sends sort with tag; the error names the fix |
| 6 Post's outgoing links, newest first | K3 (post + outgoing) | no sort | 0 | 4 | harmless now: Task 2 echoes "sort new (not applied to outgoing links)", no error, no retry |
| 7 What links to post X | K-dir (direction default) | direction incoming | 0 | 0 | |
| 8 Core tags and Practical | L-core | list_tags {tag: practical}, names from description | 2 wasteful (list all ~1,010 tags; guessed get_tag core-tags) | 1 wasteful (list all tags) | improvement |
| 9 Top comments last month (control) | list_comments dates | sort top + both dates | 0 | 0 | |

Decision: put back F1 ("items: 1–5") and P1 ("needs tag"); keep the rest.

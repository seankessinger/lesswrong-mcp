# Excerpts check (Task 2): pre-registered draft

Status: APPROVED by Sean (2026-12-05) with the defaults below, then RUN. Result: **FAIL** (see "Results"). Written before any run; once approved, the tasks, fixtures rules, ground truth and pass rule below do not change.

## What Sean is approving

The 12 tasks:

| # | Group | Task, in one line |
| --- | --- | --- |
| E1 | excerpts needed | Which recent AI Control posts argue monitoring alone is not enough? |
| E2 | excerpts needed | Which of one author's top posts is written for newcomers? |
| E3 | excerpts needed | Which top forecasting post proposes a concrete experiment? |
| E4 | excerpts needed | Which of last month's curated posts is a short story? |
| T1 | metadata enough | One author's three highest-karma posts of 2025, in order. |
| T2 | metadata enough | The Interpretability post with the most AF karma. |
| T3 | metadata enough | Did an author post anything tagged Embedded Agency in March 2026? |
| T4 | metadata enough | The five newest questions with at least 20 karma. |
| M1 | in between | Which top Rationality posts are about calibration (one is untagged)? |
| M2 | in between | Which of an author's recent posts continues an earlier post? |
| M3 | in between | The id of the Lantern Fellowship announcement, to read its comments. |
| M4 | in between | The post where an author gives their own timelines estimate. |

The pass rule: **page B passes only if, on both Sonnet and Opus, B's mean session tokens are lower than A's AND B's correct count is not lower than A's.** Anything else, including a tie on tokens, is a fail. A fail means Stage 3 is skipped.

## 1. Purpose and definitions

**Question.** If list_posts hides excerpts by default and prints one hint line, `excerpts: true prints each post's opening`, do Claude models finish realistic list tasks with fewer total tokens and no loss of correctness, compared with today's page?

**Pages.**
- **A**: list_posts as on the branch head after Task 1 (excerpts shown, tags shown with `+N more`).
- **B**: the same page with excerpt lines removed and the hint line added. Tags stay on both pages. Only excerpts are tested.

**Session tokens** (the token metric). For one run:
S = initial list_posts reply + every follow-up reply + every follow-up call's arguments + the model's own output tokens (reasoning, if visible and billed, included).
- Replies are counted with `estimateTokens` (src/render/budget.ts), the same counter the project's baselines use. Model output tokens come from the API's reported `output_tokens`.
- Each reply counts once. Re-reading earlier turns on later API calls is not counted in S, because with prompt caching that cost is small and varies by client. The raw billed input total is recorded and reported as a secondary figure, but does not decide.
- Not counted: system prompt, user prompt and tool schemas, which are the same on both pages except B's list_posts schema, which is about 20 tokens larger. That difference is added to every B session as a fixed cost (claude.ai sends schemas in every conversation).

**Correctness.** Every task's answer is a set (or ordered list) of post ids fixed by the fixture before any run.
- The grader extracts the posts the final answer names as its answer, by post_id or exact title (titles are unique within a fixture). Posts mentioned only as "not this one" do not count as named.
- A run is **correct** only if the named set equals the ground truth exactly (and, where the task says "in order", the order matches). Extra or missing posts make it wrong. Extra facts asked for (dates in T3) must also be right.
- An answer that names nothing ("I can't tell from titles") is wrong. It is also tallied as "declined", separately from "confidently wrong".
- Grading is mechanical: a script compares id sets. A run whose answer the script can't parse is graded by a separate Claude given only the task, the ground truth and the answer, never the page or which arm it came from. Sean sees every such case.
- Correct count per model per page is out of 36.

## 2. The 12 tasks

### Fixture rules (all tasks)

- All forum content is invented: titles, authors, user slugs, ids, excerpts and bodies. Tag names are real tag names (they are site vocabulary, not post text). No real forum text anywhere.
- Each page holds 10 posts unless the task's call sets `limit`.
- Excerpts are 250–280 characters (the cap is 280), written like real openings: they start mid-thought, and the claim that answers the task is in the excerpt but not always in its first sentence.
- **Titles are opaque at real-forum rates:** at least 5 of every 10 titles say nothing about the post's claim (for example "The Night Shift", "Small Lamps"). In E and M tasks, at least one answer post has an opaque title and at least one decoy has a title that points the wrong way.
- Each post has 1–6 tags; at least 2 posts per page have more than 3 (so `+N more` shows). Tags never give away an E-task answer by themselves.
- Every post has a get_post body of about 200 words whose first paragraph is its excerpt, so a get_post follow-up can always answer the task.
- Bias check: the fixtures are written by the same agent that set up the gate. Before any run, a fresh Claude (not the author) reads each fixture with the ground truth hidden, and must reach the ground truth from page A plus bodies. Any fixture it gets wrong, or finds ambiguous, is rewritten and rechecked before runs. Sean can read all fixtures.

Each task lists: **Prompt** (the user's words), **Call** (the list_posts call the page comes from), **Fixture**, **Answer**, **Grade**.

### E: excerpts needed

**E1.** Prompt: "Which of the recent AI Control posts argue that monitoring on its own isn't enough? Give me their ids."
Call: `list_posts {tag: "ai-control", sort: "new"}`.
Fixture: 3 posts whose excerpts argue monitoring alone fails (two opaque titles, one "Watching the Watchers"); 1 decoy titled "Is Monitoring Doomed?" whose excerpt answers no; 6 on other control topics.
Answer: the 3 ids. Grade: exact set.

**E2.** Prompt: "I'm new to all this. Which of Tamsin Vell's top posts is written for beginners?"
Call: `list_posts {user: "tamsin-vell", sort: "top"}`.
Fixture: one post, "Start Here, Maybe", whose excerpt says it assumes no background; one decoy, "A Gentle Proof", whose excerpt says it assumes the reader knows measure theory; 8 technical posts.
Answer: 1 id. Grade: exact.

**E3.** Prompt: "Is there a top post in Forecasting that proposes an actual experiment someone could run, not just an argument? Which one?"
Call: `list_posts {tag: "forecasting-and-prediction", sort: "top"}`.
Fixture: one post, "Small Lamps", whose excerpt describes a test design (groups, measure, duration); one decoy, "An Experiment in Calibration", whose excerpt says it is a thought experiment; 8 argument posts.
Answer: 1 id. Grade: exact.

**E4.** Prompt: "A friend said one of last month's curated posts was a short story. Which one?"
Call: `list_posts {curated_only: true, date_from: "2026-11-01", date_to: "2026-11-30"}`.
Fixture: 6 curated posts; one, "The Ferryman's Ledger", is fiction (excerpt is narrative in the first person) and is not tagged Fiction; one decoy, "A Parable About Priors", is an essay whose excerpt says the parable is a framing device.
Answer: 1 id. Grade: exact.

### T: metadata enough (excerpts shouldn't matter)

**T1.** Prompt: "What were Oren Quade's three highest-karma posts of 2025? In order, please."
Call: `list_posts {user: "oren-quade", date_from: "2025-01-01", date_to: "2025-12-31", sort: "top"}`.
Fixture: 10 posts with distinct karma; one coauthored (Oren as coauthor) among the top 3.
Answer: 3 ids in karma order. Grade: exact ordered list.

**T2.** Prompt: "Which Interpretability post has the most Alignment Forum karma?"
Call: `list_posts {tag: "interpretability-ml-and-ai", sort: "af_top"}`.
Fixture: 10 AF posts; the one with the most LessWrong karma is not the one with the most AF karma.
Answer: 1 id (first by AF karma). Grade: exact.

**T3.** Prompt: "Did Ilse Marrow post anything tagged Embedded Agency in March 2026? List them with dates."
Call: `list_posts {user: "ilse-marrow", tag: "embedded-agency", date_from: "2026-03-01", date_to: "2026-03-31"}`.
Fixture: 2 posts (dates 2026-03-04 and 2026-03-22).
Answer: the 2 ids with those dates. Grade: exact set, both dates right.

**T4.** Prompt: "Show me the five newest questions on the site with at least 20 karma."
Call: `list_posts {questions_only: true, min_karma: 20, sort: "new", limit: 5}`.
Fixture: 5 questions, distinct dates.
Answer: 5 ids, newest first. Grade: exact ordered list.

### M: in between (titles and tags get most of the way)

**M1.** Prompt: "Which of the top Rationality posts are about calibration?"
Call: `list_posts {tag: "rationality", sort: "top"}`.
Fixture: 3 posts tagged Calibration; 1 untagged post, "What the Weather Knows", whose excerpt is about Brier scores; 1 post tagged Calibration at low relevance whose excerpt says calibration is a side note; 5 others.
Answer: the 3 tagged + the untagged one = 4 ids. The low-relevance post may be included or left out (both readings are fair).
Grade: exact set over the other 9 posts.

**M2.** Prompt: "Which of Pell Ashdown's recent posts is a follow-up to something they wrote earlier?"
Call: `list_posts {user: "pell-ashdown", sort: "new"}`.
Fixture: one post titled "Ledgers, Part II" (title says it); one opaque title, "Second Light", whose excerpt opens "This continues my post from June…"; 8 standalone.
Answer: those 2 ids. Grade: exact set.

**M3.** Prompt: "I want to read the comments on the Lantern Fellowship announcement. What's its id?"
Call: `list_posts {query: "Lantern Fellowship", sort: "new"}`.
Fixture: "Lantern Fellowship: Applications Open" (answer); decoys "Lantern Fellowship: What We Learned" (retrospective) and "Why I Turned Down the Lantern Fellowship".
Answer: 1 id. Grade: exact.

**M4.** Prompt: "Find the post where Oren Quade gives his own AI timelines estimate."
Call: `list_posts {user: "oren-quade", sort: "top"}`.
Fixture: "Where My Numbers Landed" (opaque title; excerpt gives his median year); decoy "Timelines Are Not the Point" (argues against estimating); 8 others.
Answer: 1 id. Grade: exact.

Expected shape: B should save tokens on T and lose (or break even) on E; M decides the mean. That mix is a design choice, not a usage log (see §4).

## 3. Run protocol

**Runs.** 12 tasks × 2 pages × 3 samples × 2 models = 144 runs. Models: the current Sonnet and Opus model ids, recorded with the results. Default temperature. Runs are in random order.

**Rendering.** Pages and follow-up replies are rendered by the real code in a throwaway copy under /tmp against a fake forum built from the fixtures. No live forum requests. Page B is produced by the Stage 3 change applied only in that copy.

**What each fresh Claude gets.**
1. A short system prompt: it is Claude helping a user, with the LessWrong server connected.
2. All 16 tool schemas. On B, list_posts' schema includes `excerpts` (boolean); on A it doesn't.
3. The user prompt.
4. A pre-filled assistant turn making the task's list_posts call, then the tool result (page A or B).

The model then continues on its own. The pre-filled call keeps the page identical across runs. The cost is realism: the model didn't choose the call itself (see decision 1 below).

**Follow-ups.** Up to 3 follow-up calls, served from fixtures:
- list_posts with the same arguments and `excerpts: true` → page A.
- get_post on any fixture post → its header and body.
- find by post id → its full record (no excerpt; find doesn't fetch them).
- A cursor call → the next fixture page, if the fixture has one (none planned).
- Any other call (other tools, other arguments) → a fixed reply, `Not available in this test; answer from what you have.` It counts toward the cap.
- A 4th call gets `Call limit reached for this test; please answer now.` If the model still doesn't answer, the run is graded wrong and its tokens counted as they stand.

**Recorded per run.** Model, page, task, sample; every call and its arguments; each reply's tokens; output tokens per turn; billed input tokens; the final answer; the grade (correct, wrong, declined); whether the cap was hit.

**Tally.** For each model and page:
- mean S over 36 runs (B with +20 fixed), and the per-group means (E, T, M);
- correct count out of 36, plus declined and confidently-wrong counts;
- B's re-call rate (share of runs that called `excerpts: true` or get_post).
Then a per-task table of A vs B for both models. Apply the pass rule exactly as written above. Record results in this file.

## 4. Statistical limits, honestly

- **Correctness has little power.** With 36 runs a side, a gap of 1–3 correct is noise. The strict rule ("not lower") means noise can fail B but rarely passes a real loss of 15 points or more. It leans towards keeping today's page. That is deliberate.
- **The token mean depends on the mix.** A 4/4/4 split of E, T and M tasks is our guess, not measured usage. With more E tasks, B looks worse. The per-group means are reported so that Sean can re-weight them.
- **Three samples a task** tell us whether a model re-calls sometimes or always, not a precise rate.
- **Synthetic pages.** Even with the opaque-title rule and the independent check, the fixtures are hand-made. Real excerpts vary more.
- **The pre-filled call** may make models more or less diligent than in real sessions.
- **Two models, one point in time.** Later models may behave differently.

## Decisions for Sean

1. **Pre-filled call vs the model's own call.** Pre-filled (as drafted) keeps pages identical across runs. Letting the model make its own call is more realistic but makes pages differ between runs.
2. **M1's low-relevance tag decoy is accepted either way.** Alternatively it could be dropped from the fixture to keep grading strict.
3. **Billed input as the decider instead of S?** It would count re-reading history and penalize B's extra turns more.
4. **The challenge's third criterion** (the upper bound of the re-call rate) is left out. S already includes re-call costs. Add it back if you want a stricter gate.


## Results (run 2026-12-05)

Approved defaults: pre-filled list_posts call; M1's low-relevance post accepted either way; session tokens decide (billed input not recorded, see departures); no separate re-call cap.

Departures forced by the environment (no API key): runs were fresh Claude Code subagents (Sonnet and Opus) calling tools through a shell command that served the real server's replies from hand-made fixtures; output tokens are estimated from the final answer only; the list_posts schema was shown in full, get_post and find abbreviated, other tools by name. M3's call needed `tag: "community"` because `query` requires `tag`. T1 also accepts the reading that excludes the coauthored post (flagged by the independent fixture check). All fixtures are invented; none are committed.

## Per model and page

| model | page | runs | mean S | mean S (E) | mean S (T) | mean S (M) | correct /36 | declined | confidently wrong | unparsed | re-call rate | cap hit |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| sonnet | A | 36 | 2132 | 2390 | 1753 | 2253 | 36 | 0 | 0 | 0 | 5/36 | 0 |
| sonnet | B | 36 | 2171 | 2954 | 1157 | 2401 | 35 | 0 | 1 | 0 | 21/36 | 0 |
| opus | A | 36 | 2315 | 2642 | 1925 | 2379 | 36 | 0 | 0 | 0 | 10/36 | 0 |
| opus | B | 36 | 2377 | 3264 | 1280 | 2586 | 36 | 0 | 0 | 0 | 25/36 | 0 |

Re-call = the run called list_posts with the same arguments plus `excerpts: true` (served page A) or get_post. The protocol's figure is B's; A is shown for comparison (A's schema has no `excerpts`, but the same call with it is still served page A).

## Pass rule

Page B passes only if, on both Sonnet and Opus, B's mean session tokens are lower than A's AND B's correct count is not lower than A's. Anything else, including a tie on tokens, is a fail.

- sonnet: mean S A 2132 vs B 2171 → B NOT lower; correct A 36/36 vs B 35/36 → B LOWER.
- opus: mean S A 2315 vs B 2377 → B NOT lower; correct A 36/36 vs B 36/36 → B not lower.

**Verdict: FAIL.**

## Per task, A vs B

| task | model | A mean S | B mean S | A correct /3 | B correct /3 | B re-calls | A get_post calls |
| --- | --- | --- | --- | --- | --- | --- | --- |
| E1 | sonnet | 2345 | 3386 | 3/3 | 3/3 | 3/3 | 0/3 |
| E1 | opus | 3036 | 3461 | 3/3 | 3/3 | 3/3 | 1/3 |
| E2 | sonnet | 2121 | 1872 | 3/3 | 3/3 | 3/3 | 0/3 |
| E2 | opus | 2082 | 3078 | 3/3 | 3/3 | 3/3 | 0/3 |
| E3 | sonnet | 2846 | 4105 | 3/3 | 3/3 | 3/3 | 2/3 |
| E3 | opus | 3175 | 3597 | 3/3 | 3/3 | 3/3 | 3/3 |
| E4 | sonnet | 2247 | 2454 | 3/3 | 3/3 | 3/3 | 3/3 |
| E4 | opus | 2274 | 2919 | 3/3 | 3/3 | 3/3 | 3/3 |
| T1 | sonnet | 2001 | 1156 | 3/3 | 3/3 | 0/3 | 0/3 |
| T1 | opus | 2146 | 1241 | 3/3 | 3/3 | 0/3 | 0/3 |
| T2 | sonnet | 2594 | 1720 | 3/3 | 3/3 | 0/3 | 0/3 |
| T2 | opus | 2877 | 1985 | 3/3 | 3/3 | 2/3 | 2/3 |
| T3 | sonnet | 728 | 631 | 3/3 | 3/3 | 0/3 | 0/3 |
| T3 | opus | 957 | 733 | 3/3 | 3/3 | 0/3 | 0/3 |
| T4 | sonnet | 1690 | 1121 | 3/3 | 3/3 | 0/3 | 0/3 |
| T4 | opus | 1718 | 1162 | 3/3 | 3/3 | 0/3 | 0/3 |
| M1 | sonnet | 2475 | 2907 | 3/3 | 2/3 | 3/3 | 0/3 |
| M1 | opus | 2563 | 2892 | 3/3 | 3/3 | 3/3 | 0/3 |
| M2 | sonnet | 2063 | 3313 | 3/3 | 3/3 | 3/3 | 0/3 |
| M2 | opus | 2381 | 3379 | 3/3 | 3/3 | 3/3 | 1/3 |
| M3 | sonnet | 2486 | 1560 | 3/3 | 3/3 | 0/3 | 0/3 |
| M3 | opus | 2508 | 2176 | 3/3 | 3/3 | 2/3 | 0/3 |
| M4 | sonnet | 1988 | 1825 | 3/3 | 3/3 | 3/3 | 0/3 |
| M4 | opus | 2064 | 1896 | 3/3 | 3/3 | 3/3 | 0/3 |


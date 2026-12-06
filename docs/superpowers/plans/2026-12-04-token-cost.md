# Token-Cost Reduction Implementation Plan

> **Superseded in part (2026-12-05):** name-once was removed; tags, people and titles all print in full with labelled ids. See the spec §4. The NameRegistry tasks below are historical.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cut the tokens lesswrong-mcp sends in `tools/list` and in replies, by changing rendering only.

**Architecture:** A new pure module, `src/render/names.ts`, decides full versus short names per page; `src/render/records.ts`
gains a compact post line and a links line; each tool's page builder chooses compact records for multi-item lists and
feeds its items through the name registry. Descriptions, notes and the forum-text warning are rewritten against the
existing conformance tests, which change first.

**Tech Stack:** TypeScript 6, Node 22, vitest 5, fast-check 4, zod 4. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-04-token-cost-design.md` (read it first; this plan argues from it).

## Global Constraints

- Rendering only: no change to what is fetched, request counts, spacing, request and download caps, cache, cursor lifetime.
- Privacy rules exactly as in README "Politeness and privacy". No reply prints an id the full-form rendering would not.
- Forum text stays fenced or quoted; every forum string goes through `oneLine` / `blockText` / `inQuotes`.
- Every entity a page names that another tool accepts has a labelled id at least once on that same page.
- `estimateTokens(page) ≤ floor(0.95 × max_tokens)` for every `max_tokens` in 2,000–40,000; cursors resume correctly.
- Kept as is: get_post continuation pages drop header and notes; get_user and get_tag hand-off cursors start after the items shown.
- Every description ends with `\n\n` + `FORUM_TEXT` and is ≤ 4,096 characters.
- Snapshot diffs are read case by case; never run `vitest -u` on the whole suite. Update one case with `npx vitest run test/golden.test.ts -t "<case name>" -u` only after reading its diff.
- No live forum requests (the harness tripwire stays on). Fixtures are hand-made text, never copied from the forums.
- Branch `claude/project-thread-9tox42`. Commit locally; never push, tag or publish.
- Decisions 1–8 in the spec are as Sean approves them. If he picks an alternative, the task that owns it changes; the plan names the owner of each.

## Review Focus

1. A display name that looks like another (homoglyph, bidi control, cut at 60 characters) or embeds `(user_slug …)`: it must always print with its own label. Test in Task 2.
2. A comment or recent_discussion item cut by the page budget and resumed on the next page: every short name on the resumed page is preceded by its labelled full form on that page. Test in Tasks 2 and 5.
3. A masked author or hidden post inside a list that also has named people: masked wording unchanged, never keyed, never counted as a collision. Test in Task 2.
4. A list where every post is LW only and frontpaged: no C-KARMA, no C-FRONTPAGE note. Test in Task 4.
5. `max_tokens: 2000` on every tool after the changes: budget never exceeded (the existing random sweep in `test/conformance/output.test.ts` covers it; Task 13 reruns it).

---

### Task 1: Baseline: token script, new fixtures and golden cases

**Files:**
- Create: `scripts/measure-tokens.ts`, `docs/superpowers/token-baseline-1.0.0.json`
- Modify: `test/fixtures/hand/*.json` (add records), `test/support/goldenCases.ts` (add cases), `test/__snapshots__/golden.test.ts.snap` (new cases only), `package.json` (script `"measure": "tsx scripts/measure-tokens.ts"`)

**Interfaces:**
- Produces: `MEASURED_CASES: readonly GoldenCaseRef[]` (names of golden cases measured) and `measure(): Promise<MeasureResult>`; `MeasureResult = { toolsList: { name: string; description: number; schema: number }[]; replies: { name: string; tokens: number }[] }`. CLI: `npm run measure` prints a table; `npm run measure -- --compare docs/superpowers/token-baseline-1.0.0.json` prints before, after and change.

- [ ] **Step 1:** Add hand-made fixtures and golden cases, all with invented names and text:
  - `list_posts ten authors`: one post with 10 authors and 7 tags.
  - `get_sequence shared coauthors`: a 5-post sequence, every post by the same 5 coauthors with the same 3 tags.
  - `find five titles best match`: 5 post items, each with an exact-title best match and 9 other candidates.
  - `get_post long header section`: a post with 12 tags, 3 reviews, reactions, a glossary and 30 headings, called with `section: 7, max_tokens: 2000`.
  - `get_feed recent_discussion same post`: an item whose 3 comments sit under that post, one by the post's author.
  - `get_history two-word edit`: a 400-word paragraph where one revision changes 2 words.
  - `get_comments many signals 5000`: 40 threads, 25 with signals, `max_tokens: 5000`, `follow: true`.
  - `search user filter many hits` and `list_comments user filter`: 8 hits / comments by one user.
- [ ] **Step 2:** Run `npx vitest run test/golden.test.ts`; expect the new cases written as new snapshots and every old case unchanged. Read each new snapshot; check that it shows the shape named in step 1.
- [ ] **Step 3:** Write `scripts/measure-tokens.ts` (reuse `createHarness` from `test/support/harness.ts` and `listTools(TOOLS)`; tokens via `estimateTokens`). Run it on the unchanged code and save the output as `docs/superpowers/token-baseline-1.0.0.json`. Check it reports 11,305 description tokens and 2,976 schema tokens.
- [ ] **Step 4:** Commit: `test: add token-cost fixtures, golden cases and measure script`.

### Task 2: Name registry

**Files:**
- Create: `src/render/names.ts`, `test/render/names.test.ts`

**Interfaces:**
- Produces:
  - `type Named = { kind: "user" | "tag" | "post" | "sequence"; id: string; name: string }`
  - `class NameRegistry` (immutable; each call returns a new registry): `static empty(): NameRegistry`; `introduce(n: Named): NameRegistry` (records that a full labelled form of `n` was printed); `canShorten(n: Named): boolean`.
  - `function shortable(name: string): boolean`: true only for printable ASCII with no `(`, `"`, `\` and no id-label word (`user_slug`, `user_id`, `post_id`, `tag_slug`, `tag_id`, `sequence_id`, `comment_id`, `revision_id`, `lens_slug`, `summary_id`, `collection_slug`).
  - `function nameKey(name: string): string`: lower case, spaces collapsed, trimmed.
  - `canShorten(n)` is true iff `n` was introduced, `shortable(n.name)`, and no other id with the same `nameKey` was introduced.

- [ ] **Step 1: Write failing tests** in `test/render/names.test.ts`:
  - `canShorten` false before `introduce`, true after.
  - Two ids, same name (`"Alex Turner"` ×2): both false after both are introduced, even for the first one.
  - `"Alex  turner"` and `"alex turner"` collide.
  - `shortable` false for `"Gödel"`, for `"Eliezer Yudkоwsky"` (Cyrillic о), for `'X" (user_slug eliezer_yudkowsky'`, for `"a post_id b"`; true for `"paulfchristiano"`.
  - fast-check: for any sequence of introductions, `canShorten(x)` implies `x` was introduced (no shortening without introduction).
- [ ] **Step 2:** Run `npx vitest run test/render/names.test.ts`; expect FAIL (module missing).
- [ ] **Step 3:** Implement `src/render/names.ts`. Masked people and hidden items have no `Named` and are never passed in; callers use `personText` for them unchanged.
- [ ] **Step 4:** Run the test; expect PASS.
- [ ] **Step 5:** Add `test/support/namesOnce.ts` with `checkNamesOnce(page: string): string[]`, returning one failure per short name (a quoted name in a person, tag or author slot with no label) that has no labelled full form earlier on the same page. Unit-test it on a hand-written good and bad page.
- [ ] **Step 6:** Commit: `feat: add per-page name registry`.

### Task 3: Compact post line and links line

**Files:**
- Modify: `src/render/records.ts`, `src/render/messages.ts`
- Test: `test/render/records.posts.test.ts`

**Interfaces:**
- Consumes: `NameRegistry`, `Named` (Task 2).
- Produces:
  - `interface CompactOpts { excerpt?: boolean; snippet?: string; filterTagSlug?: string; filterUserId?: string; prefix?: string }`
  - `function compactPostLine(r: PostRecord, names: NameRegistry, opts?: CompactOpts): { text: string; names: NameRegistry }`
  - `function postLinksLine(): string` returning exactly `Post links: https://www.lesswrong.com/posts/<post_id> (www.alignmentforum.org for AF posts)`
  - `FLAG.coauthorOf(primary: string): string` returning `coauthor; primary <primary>`.

- [ ] **Step 1: Write failing tests:**
  - On a 2-author, 7-tag AF post with an empty registry, the line equals exactly: `• "Shard Theory in Nine Theses" — "Jacob Goldman-Wetzler" (user_slug jacob-goldman-wetzler), "Alex Turner" (user_slug turntrout) · post_id xJ4bWnB3k2mQpLr7T · 2023-03-01 · karma 138 (64 votes) · ~27 comments · AF karma 42 · tags "Shard Theory" (tag_slug shard-theory), "AI" (tag_slug ai), "Inner Alignment" (tag_slug inner-alignment)`.
  - The same post again with the returned registry: authors and tags print by name only.
  - Ten authors: first three named, then ` +7`.
  - A masked author (`kind: "none"`): prints `author not publicly visible`, never shortened, never counted in `+N` beyond what `postLine` lists.
  - `filterTagSlug: "ai"`: the AI tag prints `"AI" 9`; the others carry no number.
  - `filterUserId` equal to the only author: no author field. Equal to the second author: `coauthor; primary "Jacob Goldman-Wetzler" (user_slug jacob-goldman-wetzler)`.
  - No `not frontpaged`, `frontpage`, `pinned on front page`, URL or AF comment count anywhere in the line; every other `statusTexts` flag present when set.
  - `estimateTokens` of the first line ≤ 130.
- [ ] **Step 2:** Run `npx vitest run test/render/records.posts.test.ts`; expect FAIL.
- [ ] **Step 3:** Implement. Excerpt stays the existing `  > ` line; `snippet` uses `snippetText`. `postLine` is unchanged.
- [ ] **Step 4:** Run; expect PASS. Commit: `feat: add compact post line`.

### Task 4: Compact records in the list tools

**Files:**
- Modify: `src/tools/list_posts.ts`, `src/tools/search.ts`, `src/tools/get_tag.ts`, `src/tools/get_user.ts`, `src/tools/get_sequence.ts`, `src/tools/get_feed.ts`, `src/tools/get_links.ts`
- Modify: `src/tools/list_posts.ts:700`, `src/tools/get_sequence.ts:588` (remove the C-FRONTPAGE pushes)
- Test: `test/tools/*.test.ts` for these tools, `test/conformance/output.test.ts`, `test/paging/*.test.ts`, golden snapshots

**Interfaces:**
- Consumes: `compactPostLine`, `postLinksLine`, `NameRegistry`.
- Produces: `function namedItems<T>(rows: readonly T[], render: (row: T, names: NameRegistry) => { text: string; names: NameRegistry }, opts: { firstFull: true; resumed: boolean; seed: NameRegistry }): PageItem[]` in `src/render/names.ts`. Item 0 is rendered with `NameRegistry.empty()` and, when `resumed`, introduces nothing; later items thread the registry from `seed` (names the Request line printed with a label) and earlier items.

- [ ] **Step 1: Change tests first.** In each tool's test file, change the expected post lines to the compact form, tool by tool, and add:
  - every page of every golden case of these tools passes `checkNamesOnce` (Task 2).
  - for each tool, the set of ids printed on the new page ⊆ the ids printed by the same page rendered with `postLine` (keep a test-only switch `renderFullRecords` in `test/support/` that swaps `compactPostLine` for `postLine`).
  - Review Focus 4: an all-LW, all-frontpaged list_posts page prints no C-KARMA and no C-FRONTPAGE.
  - The page prints `Post links:` exactly once when it has at least one compact post record.
- [ ] **Step 2:** Run each tool's tests; expect FAIL.
- [ ] **Step 3:** Implement, one tool at a time, running that tool's tests after each. Update `test/conformance/output.test.ts`'s item rules only where they assume the URL or the 3–5 line post record; keep the "AF or LW only on every reference" rule.
- [ ] **Step 4:** Paging tests: run `npx vitest run test/paging test/limits`. Where a page now holds more items because records are shorter, update the expected positions and cursors after checking that `limit` still bounds the item count and continuation pages resume right after the last item shown.
- [ ] **Step 5:** Golden: run `npx vitest run test/golden.test.ts`; for each failing case of these tools, read the diff, confirm only the record form and notes changed, then update that case alone.
- [ ] **Step 6:** Commit: `feat: compact post records in lists`.

### Task 5: Name-once in get_comments, list_comments and get_post debate turns

**Files:**
- Modify: `src/render/records.ts` (`commentHeader`, `threadHeader`, `outlineLine` take an optional `NameRegistry`), `src/tools/get_comments.ts`, `src/tools/list_comments.ts`, `src/tools/get_post.ts:401-414`
- Test: `test/tools/get_comments.*.test.ts`, `test/tools/list_comments.test.ts`, `test/tools/get_post.test.ts`

**Interfaces:**
- Consumes: `namedItems`, `NameRegistry`.
- Produces: `threadHeader(rt, postAf, opts?: { rootBelow: boolean })`: with `rootBelow` the header is `## <label> · N comments · M people[ · contested N] · newest <date>`.

- [ ] **Step 1: Failing tests:**
  - `get_comments top` golden: T1.1.1's header prints `"paulfchristiano"` without `user_slug`; T1's prints it with.
  - Thread header with root below it equals `## T1 · 3 comments · 2 people · newest 2022-06-21`; a thread resumed mid-thread keeps the full header as `header`.
  - The trailing outline names a person short only if that person's full form was in an item shown whole.
  - Review Focus 2: for the `get_comments many signals 5000` case and for `max_tokens` 2,000, 3,000 and 5,000, walk every page with the cursor and run `checkNamesOnce` on each.
  - Under `user` in list_comments, no comment header names the filtered user.
  - get_post debate turn as item 0 on a continuation page prints full names.
- [ ] **Step 2:** Run; expect FAIL. **Step 3:** Implement. **Step 4:** Run; expect PASS; update the affected golden cases one by one after reading their diffs.
- [ ] **Step 5:** Commit: `feat: name people once per page in discussions`.

### Task 6: find rendering

**Files:**
- Modify: `src/tools/find.ts` (rendering after `withinLimit`, around :909-934; row storage :55-66)
- Test: `test/tools/find.test.ts`, `test/tools/find.slug_hit_continuation.test.ts`, golden

**Interfaces:**
- Consumes: `compactPostLine`, `postLine`, `NameRegistry`.
- Produces: `type CandForm = "full" | "compact" | "minimal"` stored per row in the cursor state; `function minimalCandLine(c: Cand): string` returning `"<title>" · post_id X · "<first author>" · <date>` for posts (users: name · user_slug · karma; tags: name · tag_slug; sequences: title · sequence_id).

- [ ] **Step 1: Failing tests:**
  - `find five titles best match`: each item prints 1 full record, 3 compact, 6 minimal; no line says "call find".
  - No best match: all candidates compact.
  - A continuation (`find continuation`) prints the same forms it stored.
  - Tag candidates' excerpt line ≤ 100 characters after `> `.
  - The search request sent is identical to v1.0.0's (assert on `h.forum` requests, as `find.test.ts` already does).
- [ ] **Step 2–4:** Run (FAIL), implement, run (PASS), update find golden cases after reading diffs.
- [ ] **Step 5:** Commit: `feat: find prints the best match in full and the rest compactly`.

### Task 7: get_post slim header for section and match

**Files:**
- Modify: `src/tools/get_post.ts` (`contextLines`, `textHead`, around :543-593), `src/render/records.ts` (`textOutlineLine` gains `capTokens?: number`)
- Test: `test/tools/get_post.test.ts`, golden `get_post section`, `get_post match`, `get_post long header section`

**Interfaces:**
- Produces: `const SECTION_OUTLINE_CAP_TOKENS = 150` in `src/tools/get_post.ts`.

- [ ] **Step 1: Failing tests:**
  - `get_post section` prints exactly, after Request and Notes: `v1.0.0 · section 2 of 4 · full header: get_post {post: "outlinePost000001", include_body: false}` then `Outline (4): 1 A · 2 B · 3   B.1 · 4 C`, then the fence.
  - `get_post long header section`: header lines total ≤ 200 tokens; outline line ≤ 150 tokens and ends `…` when cut.
  - A `match` call prints the first line without `section … of …` and no outline.
  - Continuation pages unchanged (existing test).
- [ ] **Step 2–4:** FAIL, implement, PASS, golden diffs read and updated.
- [ ] **Step 5:** Commit: `feat: slim get_post header for section and match calls`.

### Task 8: Drop restated lines (first_use, recent_discussion, user filters)

**Files:**
- Modify: `src/tools/first_use.ts`, `src/tools/get_feed.ts` (recent_discussion item builder ~:302-310, :758), `src/tools/search.ts`, `src/tools/list_posts.ts`, `src/tools/list_comments.ts`
- Test: `test/tools/first_use*.test.ts`, `test/tools/get_feed*.test.ts`, `test/tools/search.test.ts`, golden

- [ ] **Step 1: Failing tests:**
  - `first_use example 4`: "Earliest verified" line unchanged; ruled-out list prints `candidate 5: phrase added by an edit (above)` style references for hits among the candidates and full lines for the two that are not; an anonymous ruled-out hit is counted and unnamed (existing test stays green).
  - `get_feed recent_discussion`: a comment under its own post has no `on "…"` line; the `recent_discussion same post` case cut at `max_tokens` 2,000 resumes with a `header` naming the post with its post_id.
  - search under `user`: no hit line names the filtered user; a coauthored list_posts hit prints `coauthor; primary …`.
- [ ] **Step 2–4:** FAIL, implement, PASS, golden.
- [ ] **Step 5:** Commit: `feat: drop lines that restate the reply`.

### Task 9: get_comments outline share on small pages

**Files:**
- Modify: `src/config.ts` (`render.getCommentsSmallPage: { below: 10_000, outlineShare: 0.15 }`), `src/tools/get_comments.ts:886` only
- Test: `test/tools/get_comments.test.ts`, `test/config.test.ts`

- [ ] **Step 1: Failing tests:** at `max_tokens` 5,000 the "Other threads" block costs ≤ `floor(0.15 × 4,750)` tokens; at 10,000 and 15,000 it is as in v1.0.0; `CHAIN_SHARE`, get_post's and get_sequence's outline caps unchanged (assert `CONFIG.render.shares.outline === 0.25`); signals share unchanged.
- [ ] **Step 2–4:** FAIL, implement, PASS, golden (`get_comments many signals 5000` and its follow page).
- [ ] **Step 5:** Commit: `feat: smaller other-threads outline on small get_comments pages`.

### Task 10: Diff hunks and timestamps

**Files:**
- Modify: `src/domain/revisions.ts` (hunk building), `src/tools/get_history.ts:647-690` (`diffText`, `diffShown`), `src/text/dates.ts` (`instant`)
- Test: `test/domain/revisions.test.ts`, `test/tools/get_history*.test.ts`, `test/text/dates.test.ts`, golden

**Interfaces:**
- Produces: `interface Hunk { section: number | null; paragraph: number; text: string }`; `function diffHunks(d: DiffResult, maxWords: 60): Hunk[]`. Each hunk becomes its own `PageItem` with `fence: "diff vA → vB, section N · paragraph M"`.

- [ ] **Step 1: Failing tests:**
  - `get_history two-word edit`: one hunk, ≤ 60 words, containing the whole changed sentence and both marks.
  - A change inside a 200-word sentence: a word window, marks balanced (`{+` count equals `+}` count; same for `[-`/`-]`).
  - Fence labels carry the location; no `section … · paragraph …` line appears inside a fence.
  - `instant` prints `2024-11-02T15:00:00Z` for `.000` and keeps `2024-11-02T15:00:00.400Z`.
  - Lean4 diff golden: changed paragraphs under 60 words print as today minus the context paragraph.
- [ ] **Step 2–4:** FAIL, implement (split windows on diff tokens, never the joined string), PASS, golden.
- [ ] **Step 5:** Commit: `feat: sentence-level diff hunks, each in its own fence`.

### Task 11: Shorter notes

**Files:**
- Modify: `src/render/messages.ts` (`CAVEAT`), and every test that quotes a caveat string (`grep -rn "CAVEAT\[" test`)
- Test: `test/render/messages.test.ts`

- [ ] **Step 1: Failing test:** the five texts from the spec's table, verbatim, and `estimateTokens(CAVEAT[id])` below its v1.0.0 value for every id. Write the remaining texts (C-TAGGED, C-PRE2019, C-FRONTPAGE-APPROX, C-HIDDEN-KARMA-ORDER, C-EVENTS, C-NO-TEX, C-REACT-SNAPSHOT, C-DEPTH, C-DRIFT, C-COAUTHOR-SEARCH, C-CHANGEMETRICS) into the test, each keeping every fact of the old text; list them in the final report.
- [ ] **Step 2–4:** FAIL, implement, PASS. Golden: every case with a Notes line changes; read each diff to confirm only the Notes line moved, then update case by case.
- [ ] **Step 5:** Commit: `feat: shorter notes`.

### Task 12: Descriptions and the forum-text warning

**Files:**
- Modify: `src/params/vocabulary.ts` (`FORUM_TEXT`), `DESCRIPTION_QUOTE` in each `src/tools/*.ts`, `test/conformance/descriptions.test.ts` (`PHRASES` and the rest), `scripts/smoke.ts` (unchanged logic; it imports `FORUM_TEXT`)
- Create: `docs/superpowers/description-cuts.md` (every cut sentence and the reply or error line that states it)

- [ ] **Step 1: Change tests first.** In `descriptions.test.ts`: set the new `FORUM_TEXT` text from the spec; remove C-SEARCH, C-DEPTH, C-DRIFT and C-EVENTS from the description `PHRASES` only where `description-cuts.md` shows a reply line that prints them; keep every phrase whose mechanism changes the first call. Add: total description tokens ≤ 6,000; each ≤ 4,096 characters and ends with `\n\n` + `FORUM_TEXT`.
- [ ] **Step 2:** Run; expect FAIL.
- [ ] **Step 3:** Rewrite the 16 descriptions under the rule in the spec's change 7, writing `description-cuts.md` as you go. A sentence with no matching reply or error line stays.
- [ ] **Step 4:** Run `npx vitest run test/conformance test/flows`; expect PASS.
- [ ] **Step 5: Description check.** Build two `tools/list` JSON files (v1.0.0 from the baseline commit, and the branch). For each question in README "Using it: example questions" and each flow in `test/flows/examples.test.ts`, dispatch two fresh subagents, one per JSON, each given only that JSON and the question, asked for their first tool call as JSON. Record both answers next to the expected call in `docs/superpowers/description-check.md`. Any question where the new descriptions do worse than the old: fix the description and re-run that question.
- [ ] **Step 6:** Commit: `feat: shorter tool descriptions and forum-text warning`.

### Task 13: Version, docs and final verification

**Files:**
- Modify: `src/config.ts` (`VERSION`), `package.json`, `package-lock.json`, `manifest.json`, `README.md` (User-Agent line, Capabilities wording on post records, URLs, notes, diff output, find output)

- [ ] **Step 1:** Set the version to the one Sean picked (1.1.0 by default) everywhere `test/delivery/manifest.test.ts` checks; run that test; expect PASS.
- [ ] **Step 2:** Update README sections that describe changed formats; `grep -n "votes\|tags with relevance\|URL" README.md` to find them.
- [ ] **Step 3:** Run `npm run typecheck`, `npm test`, `npm run pack`, `npm run smoke`; each must exit 0. Paste the tail of each output into the report.
- [ ] **Step 4:** Run `npm run measure -- --compare docs/superpowers/token-baseline-1.0.0.json`; put the table in the report.
- [ ] **Step 5:** Commit: `chore: release 1.1.0 docs and version`. Do not push or tag.

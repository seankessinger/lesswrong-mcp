// Hand-made entries for the golden cases of the rules in docs/design.md (all names, ids and text invented): each builder returns the fixture entries
// one case needs, matched before the families' own (see `extra` in goldenCases.ts).
import { forestEntries, gqlEntry, searchEntry, rawCommentRef, rawCommentTree, rawPostCard, rawPostFull, rawPostRef, rawRevRow, rawTagRef, rawUserRef } from "./builders";
import type { FixtureEntry } from "./fixtures";

/** `n` invented people, `Writer One` .. */
const people = (n: number) =>
  Array.from({ length: n }, (_, i) =>
    rawUserRef({ _id: `tcWriter${String(i + 1).padStart(9, "0")}`, slug: `tc-writer-${i + 1}`, displayName: `Writer ${["One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"][i]}` }),
  );

/** `n` invented tags. */
const tags = (n: number) =>
  Array.from({ length: n }, (_, i) => rawTagRef({ _id: `tcTag${String(i + 1).padStart(13, "0")}`, name: `Tc Topic ${i + 1}`, slug: `tc-topic-${i + 1}` }));

/** list_posts (default new): one post by ten authors, carrying seven tags. */
export function tenAuthorsEntries(): FixtureEntry[] {
  const [first, ...rest] = people(10);
  const t = tags(7);
  const post = {
    ...rawPostCard({ _id: "tcTenAuthorsPost1", title: "A study by many hands", slug: "a-study-by-many-hands", af: false, user: first, userId: first!._id, coauthors: rest }),
    tags: t, tagRelevance: Object.fromEntries(t.map((x) => [x._id, 3])), contents: { plaintextDescription: "An invented excerpt." },
  };
  return [gqlEntry({ root: "posts", view: "new", terms: { sortedBy: "new" }, limit: 20, offset: 0 }, { results: [post], totalCount: 1 }, "tokenFixtures")];
}

/**
 * list_posts (default new) with limit 10: ten posts by four people (two posts coauthored), each carrying three or four of six
 * tags and a two-sentence excerpt; the shape of an ordinary page of a busy tag or a front page.
 */
export function tenPostsEntries(): FixtureEntry[] {
  const p = people(4);
  const t = tags(6);
  const posts = Array.from({ length: 10 }, (_, i) => {
    const author = p[i % 4]!;
    const own = [t[i % 6]!, t[(i + 1) % 6]!, t[(i + 3) % 6]!, ...(i % 2 === 0 ? [t[(i + 4) % 6]!] : [])];
    return {
      ...rawPostCard({
        _id: `tcTenPosts${String(i + 1).padStart(7, "0")}`, title: `Invented essay number ${i + 1} on lantern repair`, slug: `invented-essay-number-${i + 1}-on-lantern-repair`,
        af: i % 3 === 0, postedAt: `2024-05-${String(20 - i).padStart(2, "0")}T12:00:00.000Z`, baseScore: 40 + 7 * i, voteCount: 20 + 3 * i, afBaseScore: i % 3 === 0 ? 12 + i : 0,
        commentCount: 5 + 2 * i, afCommentCount: i % 3 === 0 ? 2 : 0, frontpageDate: i === 4 ? null : `2024-05-${String(20 - i).padStart(2, "0")}T14:00:00.000Z`,
        user: author, userId: author._id, coauthors: i === 2 || i === 7 ? [p[(i + 1) % 4]!] : [],
      }),
      tags: own, tagRelevance: Object.fromEntries(own.map((x, j) => [x._id, 4 - j])),
      contents: { plaintextDescription: `An invented excerpt for essay ${i + 1}: the lantern wick, its oil and the glass are each taken in turn. The essay then weighs three ways of mending a cracked chimney and settles on none.` },
    };
  });
  return [gqlEntry({ root: "posts", view: "new", terms: { sortedBy: "new" }, limit: 20, offset: 0 }, { results: posts, totalCount: 10 }, "tokenFixtures")];
}

/** get_sequence tcSharedSeq000001: five posts, each by the same five coauthors and carrying the same three tags. */
export function sharedCoauthorsSequence(): FixtureEntry[] {
  const SEQ = "tcSharedSeq000001";
  const [first, ...rest] = people(5);
  const t = tags(3);
  const posts = Array.from({ length: 5 }, (_, i) => ({
    ...rawPostCard({
      _id: `tcSeqPost${String(i + 1).padStart(8, "0")}`, title: `Chapter ${i + 1} of the shared work`, slug: `chapter-${i + 1}-of-the-shared-work`, af: false,
      postedAt: `2023-03-0${i + 1}T00:00:00.000Z`, user: first, userId: first!._id, coauthors: rest,
    }),
    tags: t, tagRelevance: Object.fromEntries(t.map((x) => [x._id, 2])),
  }));
  return [
    gqlEntry({ root: "sequence", id: SEQ }, {
      result: {
        _id: SEQ, title: "The shared work", af: false, hidden: false, postsCount: 5, contents: { plaintextDescription: "An invented sequence.", markdown: "An invented sequence." },
        createdAt: "2023-03-01T00:00:00.000Z", canonicalCollectionSlug: null, curatedOrder: null, userProfileOrder: null, user: first,
      },
    }, "tokenFixtures"),
    gqlEntry({ root: "chapters", view: "SequenceChapters", terms: { sequenceId: SEQ }, limit: 500 }, {
      results: [{ _id: "tcSeqChapter000001", title: null, number: null, posts }], totalCount: 1,
    }, "tokenFixtures"),
    gqlEntry({ root: "getSequenceStats", args: { sequenceId: SEQ } }, { totalWordCount: 9000, totalReadTime: 36 }, "tokenFixtures"),
  ];
}

/** find: five post items; each one's search has the exact title first and nine other candidates; one batch read gives all fifty cards. */
export function fiveTitlesBestMatch(): { titles: string[]; entries: FixtureEntry[] } {
  const [author] = people(1);
  const t = tags(2);
  const titles: string[] = [];
  const entries: FixtureEntry[] = [];
  const cards: unknown[] = [];
  const allIds: string[] = [];
  for (let k = 1; k <= 5; k++) {
    const title = `Lantern notes volume ${k}`;
    titles.push(title);
    const ids = Array.from({ length: 10 }, (_, j) => `tcFind${k}Post${String(j).padStart(6, "0")}`);
    const names = ids.map((_, j) => (j === 0 ? title : `${title}, a reply ${j}`));
    entries.push(searchEntry(
      { index: "posts", query: title, page: 0, hitsPerPage: 10, facetFilters: [] },
      { hits: ids.map((id, j) => ({ objectID: id, _id: id, title: names[j]! })), nbHits: 10 }, "tokenFixtures",
    ));
    ids.forEach((id, j) => {
      allIds.push(id);
      cards.push({
        ...rawPostCard({
          _id: id, title: names[j]!, slug: names[j]!.toLowerCase().replace(/[^a-z0-9]+/g, "-"), af: false, postedAt: `2024-0${k}-1${j % 10}T00:00:00.000Z`,
          baseScore: 100 - j, user: author, userId: author!._id,
        }),
        tags: t, tagRelevance: Object.fromEntries(t.map((x) => [x._id, 2])),
      });
    });
  }
  entries.push(gqlEntry({ root: "posts", view: "default", terms: { exactPostIds: allIds }, limit: allIds.length }, { results: cards, totalCount: cards.length }, "tokenFixtures"));
  return { titles, entries };
}

/** get_post tcLongHeaderPost1: twelve tags, three reviews, reactions, a glossary term and thirty headings. */
export function longHeaderPost(): FixtureEntry[] {
  const ID = "tcLongHeaderPost1";
  const [author] = people(1);
  const t = tags(12);
  const markdown = Array.from({ length: 30 }, (_, i) => `# Part ${i + 1}\n\nThe invented text of part ${i + 1}, a few plain words to fill it.`).join("\n\n");
  const reactor = (n: number, reactType: string) => ({ userId: `tcReactor${String(n).padStart(8, "0")}`, displayName: `Reactor ${n}`, karma: 100 * n, reactType });
  const post = {
    ...rawPostFull({
      _id: ID, title: "A long header on an invented subject", slug: "a-long-header-on-an-invented-subject", af: false, postedAt: "2024-04-02T09:00:00.000Z",
      baseScore: 77, voteCount: 41, commentCount: 9, user: author, userId: author!._id, reviewCount: 3,
      extendedScore: { reacts: { insightful: [reactor(1, "created"), reactor(2, "created")], helpful: [reactor(3, "created")] } },
      contents: { version: "1.4.0", editedAt: "2024-04-05T09:00:00.000Z", markdown },
      glossary: [{ _id: "tcGlossTerm0000001", term: "lantern effect", approved: true, deleted: false, contents: { markdown: "a made-up term for this fixture" } }],
    }),
    tags: t, tagRelevance: Object.fromEntries(t.map((x, i) => [x._id, 1 + (i % 4)])),
  };
  const review = (n: number) => ({
    ...rawCommentRef({ _id: `tcReview${String(n).padStart(9, "0")}`, postId: ID, userId: `tcReviewer${n}0000000`, postedAt: `2025-01-0${n}T12:00:00.000Z`, af: false,
      user: rawUserRef({ _id: `tcReviewer${n}0000000`, slug: `tc-reviewer-${n}`, displayName: `Reviewer ${n}` }) }),
    baseScore: 30 - n, reviewingForReview: "2024",
  });
  return [
    gqlEntry({ root: "post", id: ID }, { result: post }, "tokenFixtures"),
    gqlEntry({ root: "comments", view: "reviews", terms: { postId: ID }, limit: 50 }, { results: [review(1), review(2), review(3)] }, "tokenFixtures"),
  ];
}

/** get_feed recent_discussion: one post item whose three recent comments sit under that same post, one by the post's author. */
export function recentDiscussionSamePost(): FixtureEntry[] {
  const POST = "tcRecentDiscPost1";
  const [author, second, third] = people(3);
  const postRef = {
    _id: POST, title: "A post that people keep discussing", slug: "a-post-that-people-keep-discussing", af: false, question: false, rejected: false,
    unlisted: false, shortform: false, hideAuthor: false, isEvent: false, hiddenRelatedQuestion: false, groupId: null, debate: false,
  };
  const comment = (n: number, who: typeof author, text: string) => ({
    ...rawCommentTree({ _id: `tcRecentCmnt0000${n}`, postId: POST, userId: who!._id, user: who, postedAt: `2026-10-22T0${9 - n}:00:00.000Z`, af: false, baseScore: 5 - n,
      voteCount: 3, afBaseScore: null, contents: { markdown: text, wordCount: 6 } }),
    post: postRef, tag: null, parentComment: null,
  });
  const item = {
    type: "postCommented",
    postCommented: {
      ...rawPostCard({ ...postRef, postedAt: "2026-10-01T00:00:00.000Z", baseScore: 64, voteCount: 30, commentCount: 12, afBaseScore: null, afCommentCount: 0,
        lastCommentedAt: "2026-10-22T08:00:00.000Z", user: author, userId: author!._id }),
      recentComments: [comment(1, second, "An invented remark from a reader."), comment(2, author, "An invented answer from the author."), comment(3, third, "Another invented remark.")],
    },
    shortformCommented: null, tagDiscussed: null, tagRevised: null,
  };
  return [gqlEntry({ root: "RecentDiscussionFeed" }, { cutoff: "2026-10-22T06:00:00.000Z", endOffset: 1, results: [item] }, "tokenFixtures")];
}

/** get_history tcEditedPost0001: two versions of a 400-word paragraph; the second changes two words. */
export function twoWordEdit(): FixtureEntry[] {
  const base = ["river", "stone", "lamp", "garden", "window", "paper", "orchard", "bridge", "candle", "meadow"];
  const words = Array.from({ length: 400 }, (_, i) => `${base[i % base.length]}${i % 7 === 0 ? "," : ""}`);
  const before = words.join(" ") + ".";
  const after = words.map((w, i) => (i === 200 ? "harbor" : i === 201 ? "ladder" : w)).join(" ") + ".";
  return twoVersionPost(before, after);
}

/**
 * get_history tcEditedPost0001 "A paragraph with a small fix": two versions of its text, `before` (v1.0.0, tcEditRev00000001) and `after`
 * (v1.1.0, tcEditRev00000002), each row's word count that of its text.
 */
export function twoVersionPost(before: string, after: string): FixtureEntry[] {
  const DOC = "tcEditedPost00001";
  const [author] = people(1);
  const wordCount = (t: string) => t.split(/\s+/u).filter(Boolean).length;
  const rows = [
    rawRevRow({ _id: "tcEditRev00000002", documentId: DOC, collectionName: "Posts", version: "1.1.0", editedAt: "2024-06-02T10:00:00.000Z", updateType: "minor",
      commitMessage: "", changeMetrics: { added: 14, removed: 12 }, wordCount: wordCount(after), userId: author!._id, user: author }),
    rawRevRow({ _id: "tcEditRev00000001", documentId: DOC, collectionName: "Posts", version: "1.0.0", editedAt: "2024-06-01T10:00:00.000Z", updateType: "initial",
      commitMessage: "", changeMetrics: { added: 2600, removed: 0 }, wordCount: wordCount(before), userId: author!._id, user: author }),
  ];
  const post = {
    ...rawPostRef({ _id: DOC, title: "A paragraph with a small fix", slug: "a-paragraph-with-a-small-fix", af: false }), debate: false, collabEditorDialogue: false,
    postedAt: "2024-06-01T10:00:00.000Z", contents: { version: "1.1.0", editedAt: "2024-06-02T10:00:00.000Z" },
  };
  const text = (row: (typeof rows)[number], markdown: string) => gqlEntry({ root: "revision", id: row._id }, {
    result: { _id: row._id, documentId: DOC, fieldName: "contents", version: row.version, editedAt: row.editedAt, wordCount: row.wordCount, markdown },
  }, "tokenFixtures");
  return [
    gqlEntry({ root: "post", id: DOC }, { result: post }, "tokenFixtures"),
    gqlEntry({ root: "revisions", view: "revisionsOnDocument", terms: { documentId: DOC, fieldName: "contents" }, offset: 0 }, { results: rows, totalCount: 2 }, "tokenFixtures"),
    gqlEntry({ root: "revisions", view: "revisionsOnDocument", terms: { documentId: DOC, fieldName: "contents" } }, { results: rows, totalCount: 2 }, "tokenFixtures"),
    text(rows[0]!, after),
    text(rows[1]!, before),
  ];
}

/** get_comments on AGI Ruin: forty one-comment threads, twenty-five of them with disagree reactions, ids `tcThreadNN00000000`. */
export function manySignalsForest(): FixtureEntry[] {
  const writers = people(8);
  const rows = Array.from({ length: 40 }, (_, i) => {
    const who = writers[i % writers.length]!;
    const signalled = i < 25;
    return rawCommentTree({
      _id: `tcThread${String(i).padStart(9, "0")}`, postId: "uMQ3cqWDPHhjtiesc", tagId: null, userId: who._id, user: who, postedAt: `2023-05-${String(1 + (i % 28)).padStart(2, "0")}T10:00:00.000Z`,
      af: false, deleted: false, deletedPublic: false, deletedReason: null, rejected: false, authorIsUnreviewed: false, hideAuthor: false, hideKarma: false,
      debateResponse: false, answer: false, retracted: false, moderatorHat: false, reviewingForReview: null, shortform: false, isPinnedOnProfile: false,
      parentCommentId: null, topLevelCommentId: null, lastEditedAt: null, baseScore: 40 - i, voteCount: 10, afBaseScore: 0,
      extendedScore: signalled
        ? { agreement: -2, agreementVoteCount: 4, reacts: { disagree: [1, 2, 3].map((n) => ({ userId: `tcReactor${String(n).padStart(8, "0")}`, displayName: `Reactor ${n}`, karma: 50 * n, reactType: "created" })) } }
        : null,
      contents: { wordCount: 24, markdown: `Invented remark number ${i + 1}: a short paragraph of plain words that stands in for a real comment, long enough to cost some tokens in the reply.` },
    });
  });
  return forestEntries({ post: "uMQ3cqWDPHhjtiesc" }, rows);
}

/** The invented person of the two user-filter cases: GetUserBySlug and `user(id)` both answer for them. */
const FILTER_USER = rawUserRef({ _id: "tcFilterUser00001", slug: "tc-filter-user", displayName: "Filter User" });
function filterUserEntries(): FixtureEntry[] {
  const doc = { ...FILTER_USER, createdAt: "2016-01-01T00:00:00.000Z", karma: 4200, afKarma: 0, postCount: 8, commentCount: 8, groups: [], jobTitle: null, organization: null, biography: { plaintextDescription: "An invented bio." } };
  return [gqlEntry({ root: "GetUserBySlug", args: { slug: "tc-filter-user" } }, doc, "tokenFixtures"), gqlEntry({ root: "user", id: FILTER_USER._id }, { result: doc }, "tokenFixtures")];
}

/** search with a user filter: eight post hits by one person, found by "lantern". */
export function searchUserManyHits(): FixtureEntry[] {
  const t = tags(2);
  const ids = Array.from({ length: 8 }, (_, i) => `tcFilterPost${String(i + 1).padStart(5, "0")}`);
  const titles = ids.map((_, i) => `Lantern field note ${i + 1}`);
  const hits = ids.map((id, i) => ({
    objectID: id, _id: id, title: titles[i], authorDisplayName: FILTER_USER.displayName, body: `A note about a lantern, number ${i + 1}.`,
    _snippetResult: { body: { value: `A note about a **lantern**, number ${i + 1}.`, matchLevel: "full" } },
  }));
  const cards = ids.map((id, i) => ({
    ...rawPostCard({ _id: id, title: titles[i]!, slug: `lantern-field-note-${i + 1}`, af: false, postedAt: `2024-02-0${i + 1}T00:00:00.000Z`, baseScore: 60 - i, user: FILTER_USER, userId: FILTER_USER._id }),
    tags: t, tagRelevance: Object.fromEntries(t.map((x) => [x._id, 2])),
  }));
  return [
    ...filterUserEntries(),
    searchEntry({ index: "posts", query: "lantern", page: 0, hitsPerPage: 10, facetFilters: [[`userId:${FILTER_USER._id}`]] }, { hits, nbHits: 8 }, "tokenFixtures"),
    gqlEntry({ root: "posts", view: "default", terms: { exactPostIds: ids }, limit: ids.length }, { results: cards, totalCount: cards.length }, "tokenFixtures"),
  ];
}

/** list_comments for the same person: eight comments, each on one of two invented posts. */
export function listCommentsUserFilter(): FixtureEntry[] {
  const postRef = (n: number) => ({
    _id: `tcFilterPost${String(n).padStart(5, "0")}`, title: `Lantern field note ${n}`, slug: `lantern-field-note-${n}`, af: false, question: false, rejected: false,
    unlisted: false, shortform: false, hideAuthor: false, isEvent: false, hiddenRelatedQuestion: false, groupId: null, debate: false,
  });
  const rows = Array.from({ length: 8 }, (_, i) => ({
    ...rawCommentTree({
      _id: `tcFilterCmnt${String(i + 1).padStart(5, "0")}`, postId: postRef((i % 2) + 1)._id, tagId: null, userId: FILTER_USER._id, user: FILTER_USER,
      postedAt: `2026-10-0${8 - i}T10:00:00.000Z`, af: false, deleted: false, deletedPublic: false, deletedReason: null, rejected: false, authorIsUnreviewed: false,
      hideAuthor: false, hideKarma: false, debateResponse: null, parentCommentId: null, topLevelCommentId: null, baseScore: 9 - i, voteCount: 4, afBaseScore: null,
      extendedScore: null, contents: { markdown: `An invented comment, number ${i + 1}.`, wordCount: 5 },
    }),
    post: postRef((i % 2) + 1), tag: null, parentComment: null,
  }));
  return [
    ...filterUserEntries(),
    gqlEntry({ root: "comments", view: "allRecentComments", terms: { userId: FILTER_USER._id, sortBy: "new" }, limit: 20 }, { results: rows, totalCount: rows.length }, "tokenFixtures"),
  ];
}

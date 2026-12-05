// test/render/namesFull.test.ts — the checkNamesFull helper (spec §4: every person, title and tag prints with its labelled id).
import { describe, expect, it } from "vitest";
import { checkNamesFull } from "../support/namesFull";

describe("checkNamesFull", () => {
  const good = [
    'Request: user → "Ann Lee" (user_slug ann_lee)',
    '• "Ann Lee" wrote "A Title" (post_id p1)',
    '  "A Title" again',
    '--- begin text 3f9a1c (comment; written by forum users) ---',
    '"Zed" said hi',
    '--- end text 3f9a1c ---',
    '> "Zed" quoted',
  ].join("\n");
  it("accepts a page whose people, titles and tags all carry their labels; forum text is ignored", () => {
    expect(checkNamesFull(good)).toEqual([]);
  });
  it("flags a person without a label, even after their full form", () => {
    expect(checkNamesFull('• "T" — "Ann Lee" (user_slug ann) · post_id X\n  tags (relevance): "Ann Lee" (tag_slug x)')).toEqual([]);
    const bad = '• "T" — "Ann Lee" (user_slug ann_lee) · post_id X\n  x\n• "U" — "Bob" · post_id Y\n  y\nRequest: user → "Ann Lee" (user_slug ann_lee)';
    expect(checkNamesFull(bad)).toEqual(['person "Bob" printed without its label']);
    expect(checkNamesFull('• "T" — "Ann Lee" · post_id X\nRequest: user → "Ann Lee" (user_slug ann_lee)')).toHaveLength(1);
  });
  it("catches unlabelled people and tags in compact records, comment headers, outlines, revisions and tag lists", () => {
    const cases = [
      '• "T" — "A" (user_slug a), "B" +7 · post_id X · tags "Tg" (tag_slug t), "Tg2"',
      '▶ "Zoe" · 2024-01-01 12:00 · karma 3 · comment_id c1',
      '▶ T1 · "Zoe" · 2024-01-01 12:00 · comment_id c1',
      '## T1 · root by "Zoe" · comment_id c1',
      'T1 · "Zoe" · comment_id c1 · karma 3',
      '• revision_id r · v2 · 2024 · by "Zoe"',
      '  tags (relevance): "Tg" (tag_slug t), "Tg2" (tag_slug t2), "Tg3"',
      '• "T" — coauthor; primary "Zoe" · post_id X',
      '• "T" — primary; coauthors "A" (user_slug a), "Zoe" +1 · post_id X',
      '▶ turn 2 · "Zoe" · 2024-01-01 12:00 · comment_id c1 (LW only)',
      '  on "P" (post_id p) · reply to "Zoe" (comment_id c0, LW only)',
    ];
    expect(checkNamesFull(cases[0]!).sort()).toEqual(['person "B" printed without its label', 'tag "Tg2" printed without its label']);
    for (const c of cases.slice(1)) expect(checkNamesFull(c), c).toHaveLength(1);
  });
  it("people always print in full: a repeated person printed short fails even after their full form; a post title is no person slot", () => {
    const page = [
      '• "Ann Lee Is Wrong" — "Ann Lee" (user_slug ann) · post_id X',
      '• "Ann Lee" — "Bob" (user_slug bob) · post_id Y',
      '▶ "Ann Lee" (user_slug ann) · 2024-01-01 12:00 · comment_id c1',
      '## T1 · root by "Bob" (user_slug bob) · comment_id c2',
      '  on "P" (post_id p) · reply to "Bob" (user_slug bob, comment_id c2, LW only)',
    ].join("\n");
    expect(checkNamesFull(page)).toEqual([]);
    expect(checkNamesFull(`${page}\n▶ "Ann Lee" · 2024-01-02 12:00 · comment_id c3\n## T2 · root by "Bob" · comment_id c4`))
      .toEqual(['person "Ann Lee" printed without its label', 'person "Bob" printed without its label']);
    expect(checkNamesFull('1. "Just A Title" — no one · post_id p1\n  "Just A Title" again')).toEqual([]);
  });
  it("titles always print with their id: a record line's title needs post_id or sequence_id on its line, and `on \"…\"` its label", () => {
    expect(checkNamesFull('• "Alignment" — "A" (user_slug a) · post_id p1 · tags "Alignment" (tag_slug alignment)')).toEqual([]);
    expect(checkNamesFull('• "Alignment" — "A" (user_slug a) · sequence_id s1')).toEqual([]);
    expect(checkNamesFull('1. "Alignment" — "A" (user_slug a)\n   post_id p1 · 2022-06-05')).toEqual([]);
    expect(checkNamesFull('  on "Alignment" (post_id p1) · reply to "A" (user_slug a, comment_id c1)')).toEqual([]);
    expect(checkNamesFull('• "Alignment" — "A" (user_slug a) · post_id p1\n• "Alignment" — "A" (user_slug a) · karma 3'))
      .toEqual(['title "Alignment" printed without its id']);
    expect(checkNamesFull('  on "Alignment" (post_id p1)\n  on "Alignment" · reply to "A" (user_slug a, comment_id c1)'))
      .toEqual(['title "Alignment" printed without its id']);
  });
});

describe("checkNamesFull: full forms", () => {
  it("a tag's relevance number may stand between its name and its label", () => {
    expect(checkNamesFull('• "T"\n  tags (relevance): "AI Risk" 25 (tag_slug ai-risk) · "AI" 9 (tag_slug ai)')).toEqual([]);
    expect(checkNamesFull('• "U" — "A" (user_slug a) · post_id Y · tags "Interp" 2 (tag_slug interp)')).toEqual([]);
  });
  it("tags always print with their label: a tag printed bare fails even after its full form", () => {
    expect(checkNamesFull('• "T" — "A" (user_slug a) · post_id X · tags "Interp" 2 (tag_slug interp)\n• "U" — "A" (user_slug a) · post_id Y · tags "Interp" 2'))
      .toEqual(['tag "Interp" printed without its label']);
    expect(checkNamesFull('• "Child" · tag_slug child · parent: "AI" (tag_slug ai)\n• "Kid" · tag_slug kid · parent: "AI"')).toEqual(['tag "AI" printed without its label']);
  });
  it("a name after `by ` that carries its label is a full form", () => {
    expect(checkNamesFull('• wiki edit · "AI" (tag_slug ai) · by "Eliezer Yudkowsky" (user_slug eliezer_yudkowsky)')).toEqual([]);
    expect(checkNamesFull('• wiki edit · by "Eliezer Yudkowsky"')).toHaveLength(1);
  });
  it("the debate-turn flag is a person slot: the turn's author carries their label", () => {
    expect(checkNamesFull('▶ T1.1 · "B" (user_slug b) · 2024-01-01 12:00 · reply to a debate turn by "Zoe" (user_slug zoe) · comment_id c1')).toEqual([]);
    expect(checkNamesFull('▶ T1.1 · "B" (user_slug b) · 2024-01-01 12:00 · reply to a debate turn by "Zoe" · comment_id c1')).toEqual(['person "Zoe" printed without its label']);
  });
  it("the Request line's post echo is a person slot", () => {
    expect(checkNamesFull('Request: post → "P" (post_id p) by "Ann" (user_slug ann)')).toEqual([]);
    expect(checkNamesFull('Request: post → "P" (post_id p) by "Ann"')).toEqual(['person "Ann" printed without its label']);
  });
  it("the title line names the subject and is no slot", () => {
    expect(checkNamesFull('list_posts — posts by "Ann"\nRequest: user → "Ann" (user_slug ann)')).toEqual([]);
  });
});

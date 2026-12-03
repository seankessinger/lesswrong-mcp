// Layer 4. The requests of `get_reactions`. The item request is the item's resolution (`ids/resolve`'s ops, with
// `REACTION_FIELDS` as their selections), asking for the votes of one post (`p`), comment (`c`), wiki page (`t`) or lens (`m`) with
// the references that name it, so it is also the item's visibility check; a tag id is asked as a page and as a lens. A page's own likers are read from its `extendedScore`, never
// from `Tag.usersWhoLiked`, which adds the likes on its lenses, and `allVotes` and `currentUserVote` are never
// selected. The reactor request (`ids`) names the people of the reactions and likes shown, by id, in one list.
// Pure: built from the shared builders.
import type { GqlOp } from "../../types";
import { usersByIdsOp } from "./shared";

/** The selection written inside `result { … }` for each kind of item. */
export const REACTION_FIELDS: Readonly<{ post: string; comment: string; tag: string; mdoc: string }> = Object.freeze({
  post: "...POST_REF baseScore voteCount afBaseScore afVoteCount extendedScore user { _id slug displayName deleted deleteContent }",
  comment: "...COMMENT_REF baseScore voteCount afBaseScore afVoteCount extendedScore post { ...POST_REF } tag { ...TAG_REF }",
  tag: "...TAG_REF baseScore voteCount extendedScore",
  mdoc: "...MDOC_REF baseScore voteCount extendedScore",
});

/** The people behind `ids` (alias `ids`, each once, in first-seen order); `undefined` for none, since an empty list is never sent. */
export function reactorIdsOp(ids: readonly string[]): GqlOp | undefined {
  return usersByIdsOp("ids", ids, "_id slug displayName deleteContent");
}

import { z } from 'zod';

/**
 * RV-23 Repeated changes: hunks of a session's diff that make the same edit, found from Git's diff with no model
 * call, so the result is the same for every agent. Kept in its own file so the IPC list only gains a few lines.
 */

const Id = z.string().min(1).max(200);

export const REPEAT_LIMITS = {
  /** Hunks looked at per session diff; the rest are counted and left out. */
  hunks: 4_000,
  /** Bytes of `git diff -U0` read; the rest is counted and left out. */
  patchBytes: 4 * 1024 * 1024,
  /** Files over this many bytes are left out and counted. */
  bigFile: 1_048_576,
  /** A hunk with more tokens than this on a side is not shaped and belongs to no group. */
  tokens: 400,
  /** A hunk whose token diff must change more tokens than this is a rewrite, not an edit: not shaped either. */
  editTokens: 64,
  /** Places a group needs (Formatting only needs this many changed lines; Moved unchanged needs one pair). */
  minPlaces: 3,
  /** Left behind: at most this many places. */
  leftBehind: 50,
  /** Not quite the same: at most this many per group. */
  odd: 200,
  /** Characters of a place's text sent to the renderer per side. */
  placeText: 2_000,
} as const;

export const RepeatKind = z.enum(['replacement', 'same-edit', 'line-added', 'line-removed', 'formatting', 'moved']);
export type RepeatKind = z.infer<typeof RepeatKind>;

/** Character ranges `[start, end)` within `oldText` or `newText` that the group's edit changed. */
const Ranges = z.array(z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()])).max(400);

export const RepeatPlace = z.object({
  /** Hash of path, normalised old and new text and the occurrence in the file; an edit to the place gives a new id. */
  id: z.string().min(1).max(80),
  path: z.string().max(4096),
  /** First line on each side; 0 when the hunk has no lines on that side. */
  oldLine: z.number().int().nonnegative(),
  newLine: z.number().int().nonnegative(),
  oldText: z.string().max(REPEAT_LIMITS.placeText),
  newText: z.string().max(REPEAT_LIMITS.placeText),
  marks: z.object({ old: Ranges, new: Ranges }),
  reviewed: z.boolean(),
});
export type RepeatPlace = z.infer<typeof RepeatPlace>;

export const RepeatOdd = z.object({
  path: z.string().max(4096),
  newLine: z.number().int().nonnegative(),
  oldText: z.string().max(REPEAT_LIMITS.placeText),
  newText: z.string().max(REPEAT_LIMITS.placeText),
  /** What else it changes, for example "also changes `timeout` to `timeoutMs`". */
  extra: z.string().max(400),
});
export type RepeatOdd = z.infer<typeof RepeatOdd>;

export const RepeatGroupState = z.enum(['not-reviewed', 'reviewed', 'changed-since']);
export type RepeatGroupState = z.infer<typeof RepeatGroupState>;

export const RepeatGroup = z.object({
  /** Stable for the same edit: a hash of the kind and the edit, never of the places. */
  id: z.string().min(1).max(80),
  kind: RepeatKind,
  replacements: z.array(z.object({ from: z.string().max(400), to: z.string().max(400) })).max(50),
  /** The line added or removed, or the first line of a moved block. */
  sample: z.string().max(400),
  places: z.array(RepeatPlace).max(REPEAT_LIMITS.hunks),
  files: z.number().int().nonnegative(),
  /** Moved unchanged: pairs of blocks and their lines. Zero for other kinds. */
  blocks: z.number().int().nonnegative(),
  lines: z.number().int().nonnegative(),
  odd: z.array(RepeatOdd).max(REPEAT_LIMITS.odd),
  /** More hunks were not quite the same than are listed. */
  oddCut: z.number().int().nonnegative(),
  state: RepeatGroupState,
  /** Changed since review: places the group marked that changed, and places not marked yet. */
  changed: z.number().int().nonnegative(),
  /** Exactly one replacement of one identifier by another, so Left behind can look for the old name. */
  canLookBehind: z.boolean(),
  /** Files that become Reviewed (RV-15) when this group is marked. */
  finishes: z.number().int().nonnegative(),
});
export type RepeatGroup = z.infer<typeof RepeatGroup>;

export const RepeatsView = z.object({
  groups: z.array(RepeatGroup).max(REPEAT_LIMITS.hunks),
  coveredLines: z.number().int().nonnegative(),
  changedLines: z.number().int().nonnegative(),
  /** Per file with grouped changes: the first line of each change outside every group (empty: all in groups). */
  rest: z.array(z.object({ path: z.string().max(4096), lines: z.array(z.number().int().nonnegative()).max(REPEAT_LIMITS.hunks) })).max(REPEAT_LIMITS.hunks),
  /** Hunks not looked at (beyond the limits) and binary or large files left out. */
  skipped: z.object({ hunks: z.number().int().nonnegative(), files: z.number().int().nonnegative() }),
  /** The tree id of the snapshot the groups were worked out from. */
  tree: z.string().max(80),
});
export type RepeatsView = z.infer<typeof RepeatsView>;

export const LeftBehind = z.object({
  name: z.string().max(400),
  places: z
    .array(z.object({ path: z.string().max(4096), line: z.number().int().positive(), text: z.string().max(400), inChangedFile: z.boolean() }))
    .max(REPEAT_LIMITS.leftBehind),
  /** More places than listed, or the search stopped at its time limit. */
  cut: z.boolean(),
});
export type LeftBehind = z.infer<typeof LeftBehind>;

export const RepeatsInputs = {
  get: z.object({ sessionId: Id }),
  leftBehind: z.object({ sessionId: Id, groupId: z.string().min(1).max(80) }),
  mark: z.object({ sessionId: Id, groupId: z.string().min(1).max(80), placeIds: z.array(z.string().min(1).max(80)).max(REPEAT_LIMITS.hunks), on: z.boolean() }),
};

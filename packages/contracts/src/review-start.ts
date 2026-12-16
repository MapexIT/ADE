import { z } from 'zod';

/**
 * AP-14 Review with a skill: what ADE reads about a pull request that waits for the user's review, to start a session
 * on it. Kept in its own file so the IPC list only gains a few lines.
 */

const Id = z.string().min(1).max(200);

export const REVIEW_PULL_LIMITS = {
  /** Characters of the pull request's description kept. */
  body: 8000,
  /** Changed files listed by name (GitHub gives 100 a page); the rest are counted. */
  files: 100,
} as const;

/** A full commit hash, SHA-1 or SHA-256. */
export const CommitSha = z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/);

export const ReviewPull = z.object({
  url: z.string().url(),
  /** "owner/repo". */
  repo: z.string(),
  number: z.number().int().positive(),
  title: z.string(),
  author: z.string(),
  draft: z.boolean(),
  /** The author's description, cut to `REVIEW_PULL_LIMITS.body`. */
  body: z.string(),
  bodyCut: z.boolean(),
  base: z.string(),
  baseSha: CommitSha,
  head: z.string(),
  headSha: CommitSha,
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  changedFiles: z.number().int().nonnegative(),
  files: z.array(z.string()).max(REVIEW_PULL_LIMITS.files),
  /** Open workspaces with a remote for this repository, most recently opened first. */
  workspaces: z.array(z.object({ id: Id, name: z.string() })),
  /** A review session of this pull request that has not ended. */
  session: z.object({ id: Id, workspaceId: Id, title: z.string() }).nullable(),
});
export type ReviewPull = z.infer<typeof ReviewPull>;

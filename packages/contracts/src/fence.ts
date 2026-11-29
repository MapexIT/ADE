import { z } from 'zod';

/**
 * CN-10 Fence: the paths a session may change, as patterns relative to the repository. A fence does not stop an
 * agent and is never a sandbox: ADE reports what crosses it. Kept in its own file so the IPC list only gains a
 * few lines.
 */

const Id = z.string().min(1).max(200);

export const FENCE_LIMITS = { globs: 20, glob: 200, paths: 50, outside: 200, overlaps: 3, overlapWith: 5 } as const;

/** How a crossing was seen: in a reported edit while the turn ran, or in Git between the turn's checkpoints. */
export const FenceSource = z.enum(['reported', 'git']);
export type FenceSource = z.infer<typeof FenceSource>;

/** One pattern: `/` between folders, `*`, `**` and `?` only, and never leaving the repository. */
export const FenceGlob = z
  .string()
  .trim()
  .min(1)
  .max(FENCE_LIMITS.glob)
  .regex(/^[^\\\0]+$/, 'use / between folders')
  .refine((g) => !g.startsWith('/') && !/^[A-Za-z]:/.test(g) && !g.split('/').includes('..'), 'stay inside the repository');
export type FenceGlob = z.infer<typeof FenceGlob>;

export const FenceGlobs = z.array(FenceGlob).max(FENCE_LIMITS.globs);

export const FenceOutsideFile = z.object({
  path: z.string(),
  /** The turn whose crossing named the file; null when it changed before the fence covered it. */
  turnId: z.string().nullable(),
  turnIndex: z.number().int().nullable(),
  source: FenceSource,
});
export type FenceOutsideFile = z.infer<typeof FenceOutsideFile>;

export const FenceOverlap = z.object({
  sessionId: z.string(),
  title: z.string(),
  /** The other session's patterns or changed files that meet this fence. */
  with: z.array(z.string()).max(FENCE_LIMITS.overlapWith),
});
export type FenceOverlap = z.infer<typeof FenceOverlap>;

export const FenceView = z.object({
  globs: FenceGlobs,
  /** Files the session has changed so far (against its base). */
  changed: z.number().int().nonnegative(),
  /** Changed files outside the fence now; files put back or covered by a wider fence drop out. */
  outside: z.array(FenceOutsideFile).max(FENCE_LIMITS.outside),
  overlaps: z.array(FenceOverlap).max(FENCE_LIMITS.overlaps),
});
export type FenceView = z.infer<typeof FenceView>;

export const FenceInputs = {
  /** `draft`: patterns typed but not saved yet; matches and overlaps are worked out for them instead. */
  get: z.object({ sessionId: Id, draft: FenceGlobs.optional() }),
  suggest: z.object({ sessionId: Id }),
  set: z.object({ sessionId: Id, globs: FenceGlobs, tellAgent: z.boolean().default(false) }),
  restore: z.object({
    sessionId: Id,
    turnId: z.string().min(1).max(200),
    paths: z.array(z.string().min(1).max(4096)).min(1).max(FENCE_LIMITS.paths),
  }),
};

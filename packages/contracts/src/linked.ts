import { z } from 'zod';

/**
 * ST-12: linked repositories. A session may work in up to three more local Git repositories besides its own. Each
 * gets a worktree with the session's branch name; the agent is told about them through ACP's `additionalDirectories`
 * where it advertises it, otherwise in the first prompt.
 */
const Id = z.string().min(1).max(200);
const Path = z.string().min(1).max(4096);

export const LINKED_LIMITS = { repos: 3 } as const;

/** Said by every feature that does not understand linked repositories, instead of half working. */
export const LINKED_REFUSED = 'Not available for sessions with linked repositories.';

/** Said where linked repositories are chosen. */
export const LINKED_REMOTE_NOTE = 'Remote workspaces cannot be linked in this version.';

/** Said in the session header when the agent was told about the folders only in the prompt. */
export const LINKED_PROMPT_ONLY = 'Linked folders passed in the prompt, not enforced by the agent';

/** Said in the session header when the agent took the folders as extra workspace roots. */
export const LINKED_BY_AGENT = 'Linked folders passed to the agent as extra workspace roots';

/** 1 to 3: a linked repository. 0 is the session's own repository (used in landing results). */
export const LinkPosition = z.number().int().min(0).max(LINKED_LIMITS.repos);
export type LinkPosition = z.infer<typeof LinkPosition>;

/** One linked repository of a session, fixed when the session is created. */
export const LinkedRepo = z.object({
  position: z.number().int().min(1).max(LINKED_LIMITS.repos),
  workspaceId: Id,
  name: z.string().max(200),
  rootPath: Path,
  baseCommit: z.string().max(100),
  branch: z.string().max(300),
  worktreePath: Path,
});
export type LinkedRepo = z.infer<typeof LinkedRepo>;

/** How the agent was told about the linked folders: as ACP workspace roots, or only in the first prompt. */
export const LinkedDirectories = z.enum(['agent', 'prompt']);
export type LinkedDirectories = z.infer<typeof LinkedDirectories>;

export const LinkedEventFields = {
  /** The linked repositories, recorded once when the session is created. */
  set: { repos: z.array(LinkedRepo).min(1).max(LINKED_LIMITS.repos) },
  /** Each time the agent starts: how it was told about the linked folders. */
  directories: { how: LinkedDirectories },
  /** One repository of a linked session landed (0 is the session's own). The session ends when nothing is left. */
  landed: {
    position: LinkPosition,
    name: z.string().max(200),
    mode: z.enum(['apply', 'commit']),
    files: z.array(z.string().max(4096)).max(20_000),
    how: z.enum(['clean', 'three-way']).nullable(),
    commit: z.string().max(100).nullable(),
    /** The files as they were then, to tell what the agent changed after it. */
    snapshot: z.string().max(100).optional(),
  },
} as const;

/** A repository of a linked session as Review shows it. */
export const LinkedRepoView = z.object({
  position: LinkPosition,
  workspaceId: Id,
  name: z.string(),
  rootPath: z.string(),
  branch: z.string().nullable(),
  worktreePath: z.string().nullable(),
  /** Set once this repository landed. */
  landed: z.object({ mode: z.enum(['apply', 'commit']), at: z.string() }).nullable(),
  /** The worktree folder is gone (removed by hand, or the session ended). */
  missing: z.boolean(),
});
export type LinkedRepoView = z.infer<typeof LinkedRepoView>;

export const LinkedView = z.object({
  /** The session's own repository first (position 0), then each linked one. Empty for a session without links. */
  repos: z.array(LinkedRepoView),
  /** How the agent was last told about the linked folders; null before the agent started. */
  directories: LinkedDirectories.nullable(),
});
export type LinkedView = z.infer<typeof LinkedView>;

/** Why one repository cannot land now, in words; null when it can. */
export const LandAllRepoCheck = z.object({
  position: LinkPosition,
  name: z.string(),
  files: z.number().int().nonnegative(),
  alreadyLanded: z.boolean(),
  problem: z.string().nullable(),
});
export type LandAllRepoCheck = z.infer<typeof LandAllRepoCheck>;

export const LandAllCheck = z.object({
  ok: z.boolean(),
  repos: z.array(LandAllRepoCheck),
  /** One sentence for the confirmation: what lands, or what stops it. */
  summary: z.string(),
});
export type LandAllCheck = z.infer<typeof LandAllCheck>;

export const LandAllResult = z.object({
  landed: z.array(z.object({ position: LinkPosition, name: z.string() })),
  notLanded: z.array(z.object({ position: LinkPosition, name: z.string(), reason: z.string() })),
  /** What happened, naming which repositories landed and which did not. */
  summary: z.string(),
});
export type LandAllResult = z.infer<typeof LandAllResult>;

export const LinkedInputs = {
  view: z.object({ sessionId: Id }),
  landAllCheck: z.object({ sessionId: Id, mode: z.enum(['apply', 'commit']) }),
  landAll: z.object({ sessionId: Id, mode: z.enum(['apply', 'commit']), message: z.string().max(10_000).optional() }),
};

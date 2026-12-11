import { z } from 'zod';
import { FenceGlobs } from './fence.ts';

/**
 * PL-15 Territory: a live map of where in the repository each live session works, and a forecast of collisions
 * before a session starts. Folders of the checkout's HEAD, sized by tracked bytes, carry claims: a session changing,
 * reading or fencing files there, a plan task not yet started that names them, or a landing not yet committed.
 * Read only: nothing here writes to the repository. Kept in its own file so the IPC list only gains a few lines.
 */

const Id = z.string().min(1).max(200);

export const TERRITORY_LIMITS = {
  /** Tracked files read from HEAD; the rest are left out and the view says so. */
  files: 200_000,
  /** Live sessions shown. */
  sessions: 40,
  /** Paths kept per owner and kind (changed, read, landed). */
  paths: 2000,
  /** Plan tasks not yet started. */
  planTasks: 120,
  /** Landings not yet committed. */
  landings: 60,
  /** File paths named per claim on a folder, for the side panel. */
  claimPaths: 20,
} as const;

/** The map's layers, in toolbar order. */
export const TerritoryLayer = z.enum(['changed', 'read', 'fenced', 'planned', 'landed']);
export type TerritoryLayer = z.infer<typeof TerritoryLayer>;

/** Who claims ground: a live session, a plan task not yet started, or a landing not yet committed. */
export const TerritoryOwnerType = z.enum(['session', 'plan-task', 'landing']);
export type TerritoryOwnerType = z.infer<typeof TerritoryOwnerType>;

export const TerritoryFileStat = z.object({
  path: z.string(),
  added: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
});
export type TerritoryFileStat = z.infer<typeof TerritoryFileStat>;

export const TerritoryOwner = z.object({
  /** The session id; `plan:<plan path>#<task id>` for a plan task; `landing:<id>` for a landing. */
  id: z.string(),
  type: TerritoryOwnerType,
  /** The session behind a session or a landing (null for plan tasks and for landings whose session is gone). */
  sessionId: z.string().nullable(),
  title: z.string(),
  agentId: z.string().nullable(),
  /** The session's state (sessions only). */
  state: z.string().nullable(),
  /** False when the session's agent has not said which files it read ("Reads not reported"); null for others. */
  readsReported: z.boolean().nullable(),
  /** A session's fence, or a plan task's paths (CN-10 patterns). */
  globs: FenceGlobs,
  /** Files a session changed from its base to its newest checkpoint, or that a landing put in the checkout. */
  changed: z.array(TerritoryFileStat).max(TERRITORY_LIMITS.paths),
  /** Files the session's agent read (PL-10 read set). */
  read: z.array(z.string()).max(TERRITORY_LIMITS.paths),
  /** The plan a task belongs to (plan tasks only). */
  plan: z.object({ path: z.string(), title: z.string(), taskId: z.string() }).nullable(),
});
export type TerritoryOwner = z.infer<typeof TerritoryOwner>;

/** One owner's claim on a folder: how many tracked files of its kind lie there, and lines for changes. */
export const TerritoryClaim = z.object({
  ownerId: z.string(),
  kind: TerritoryLayer,
  files: z.number().int().nonnegative(),
  added: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
  /** Up to `claimPaths` of the files (or the patterns, for a fence or plan task that matches no tracked file yet). */
  paths: z.array(z.string()).max(TERRITORY_LIMITS.claimPaths),
});
export type TerritoryClaim = z.infer<typeof TerritoryClaim>;

export const TerritoryFolder = z.object({
  /** Repository-relative with `/` between folders; '' is the repository itself. */
  path: z.string(),
  /** Tracked bytes and files in the folder and everything under it. */
  bytes: z.number().nonnegative(),
  files: z.number().int().nonnegative(),
  /** Tracked bytes and files directly in the folder (the "Files here" cell). */
  ownBytes: z.number().nonnegative(),
  ownFiles: z.number().int().nonnegative(),
  /** Claims on the folder and everything under it. */
  claims: z.array(TerritoryClaim),
  /** Claims on files directly in the folder (and on new paths whose folders do not exist at HEAD yet). */
  ownClaims: z.array(TerritoryClaim),
});
export type TerritoryFolder = z.infer<typeof TerritoryFolder>;

export const TerritoryView = z.object({
  workspaceId: z.string(),
  /** The checkout's HEAD the map is drawn from; null in a repository without commits. */
  head: z.string().nullable(),
  computedAt: z.string(),
  /** True on Windows: patterns ignore case there (CN-10). */
  caseInsensitive: z.boolean(),
  totalFiles: z.number().int().nonnegative(),
  totalBytes: z.number().nonnegative(),
  /** More files are tracked than the map reads (`TERRITORY_LIMITS.files`). */
  truncated: z.boolean(),
  /** Every folder with tracked files, parents before children. */
  folders: z.array(TerritoryFolder),
  owners: z.array(TerritoryOwner),
  /** Live sessions in the workspace (more than `owners` holds when over the limit). */
  liveSessions: z.number().int().nonnegative(),
});
export type TerritoryView = z.infer<typeof TerritoryView>;

export const TerritoryChanged = z.object({ workspaceId: z.string() });
export type TerritoryChanged = z.infer<typeof TerritoryChanged>;

export const TerritoryInputs = {
  view: z.object({ workspaceId: Id }),
};

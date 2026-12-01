import { z } from 'zod';
import { AgentId, PermissionProfile } from './entities.ts';

/**
 * CO-15 bulk start: many sessions (or workflow runs) at once, one per work item or task line. Each one goes through
 * the normal start path (`sessions.create` or `workflows.start`); a bulk run only remembers which item became which
 * session or run, and why a start failed. Kept in its own file so the IPC list only gains a few lines.
 */

const Id = z.string().min(1).max(200);

/** At most this many items per bulk start (the same number as `BULK_LIMIT` in `@ade/session-core`). */
export const BULK_MAX_ITEMS = 50;

export const BulkSourceKind = z.enum(['work-items', 'tasks']);
export type BulkSourceKind = z.infer<typeof BulkSourceKind>;

/** One item to start, with its prompt already filled from the template in the dialog (so the preview is what runs). */
export const BulkItemInput = z.object({
  /** Stable within the run: the work item's reference, or `task:<n>`. */
  key: z.string().min(1).max(200),
  /** The session title (also the workflow run's `{{workItem.title}}`). */
  title: z.string().trim().min(1).max(200),
  /** The filled template: the first prompt, or the workflow's `{{workItem.description}}`. */
  prompt: z.string().trim().min(1).max(100_000),
  /** The branch the preview showed; the host adds `-2`, `-3` when it is taken by then. Agent runs only. */
  branch: z.string().regex(/^agent\/[a-z0-9][a-z0-9-]{0,99}$/).optional(),
  /** CO-04: the linked work item. */
  workItem: z
    .object({ ref: z.string().min(1).max(200), url: z.string().max(2000).nullable(), acceptance: z.string().max(20_000).default('') })
    .optional(),
  /** Tasks only: the line itself, passed to workflows as `{{workItem.task}}`. */
  task: z.string().max(2000).optional(),
});
export type BulkItemInput = z.input<typeof BulkItemInput>;

export const BulkTarget = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('agent'),
    agentId: AgentId,
    permissionProfile: PermissionProfile,
    baseRef: z.string().max(200).optional(),
    hostSandbox: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('workflow'),
    workflowId: z.string().min(1).max(300),
    agentOverrides: z.partialRecord(AgentId, AgentId).default({}),
  }),
]);
export type BulkTarget = z.input<typeof BulkTarget>;

export const BulkStartInput = z.object({
  workspaceId: Id,
  source: BulkSourceKind,
  target: BulkTarget,
  items: z.array(BulkItemInput).min(1).max(BULK_MAX_ITEMS),
});
export type BulkStartInput = z.input<typeof BulkStartInput>;

/**
 * `pending`: not tried yet (the run is still starting earlier items); `started`: a session or run exists (its own state says where it is); `failed`: the start was refused, or the
 * session stopped before its first turn (worktree, setup or agent start); `cancelled`: it was queued and the user
 * cancelled it before it started.
 */
export const BulkItemStatus = z.enum(['pending', 'started', 'failed', 'cancelled']);
export type BulkItemStatus = z.infer<typeof BulkItemStatus>;

export const BulkItem = z.object({
  key: z.string(),
  title: z.string(),
  branch: z.string().nullable(),
  workItemRef: z.string().nullable(),
  status: BulkItemStatus,
  sessionId: z.string().nullable(),
  runId: z.string().nullable(),
  /** Why the start failed, in words. */
  error: z.string().nullable(),
  /** How often a start was tried (Retry adds one). */
  attempts: z.number().int(),
});
export type BulkItem = z.infer<typeof BulkItem>;

export const BulkRun = z.object({
  id: z.string(),
  workspaceId: z.string(),
  source: BulkSourceKind,
  kind: z.enum(['agent', 'workflow']),
  /** The agent's id, or the workflow's id. */
  targetId: z.string(),
  /** "Claude Code", or the workflow's name. */
  targetLabel: z.string(),
  createdAt: z.string(),
  items: z.array(BulkItem),
});
export type BulkRun = z.infer<typeof BulkRun>;

export const BulkInputs = {
  list: z.object({ workspaceId: Id }),
  retry: z.object({ runId: Id, key: z.string().min(1).max(200) }),
  /** Cancels the run's sessions that are still queued (all, or only `keys`). Started ones are never touched. */
  cancelQueued: z.object({ runId: Id, keys: z.array(z.string().min(1).max(200)).max(BULK_MAX_ITEMS).optional() }),
  /** Forgets the run (its sessions and runs stay as they are). */
  dismiss: z.object({ runId: Id }),
};

export const BulkChanged = z.object({ workspaceId: z.string(), run: BulkRun.nullable(), runId: z.string() });
export type BulkChanged = z.infer<typeof BulkChanged>;

import { z } from 'zod';
import { AgentId, SessionState } from './entities.ts';

/**
 * CN-11 Worktrees: the physical side of every session (disk, processes, ports, what removing it would lose). Nothing
 * here is a session event type; slim and remove write `notice` events and audit entries. Kept in its own file so
 * the IPC list only gains a few lines.
 */

const Id = z.string().min(1).max(200);
const Path = z.string().min(1).max(4096);

export const WORKTREE_LIMITS = {
  /** Ignored folders kept per measurement, largest first. */
  folders: 30,
  /** A process's command line, after redaction. */
  commandLine: 300,
  /** Files named in a verdict. */
  files: 50,
  /** Rows one request may act on. */
  targets: 100,
  /** Processes one Stop may end. */
  processes: 50,
  /** Slim offers ignored folders of at least this size. */
  slimMinBytes: 1024 * 1024,
} as const;

export const WorktreeFolder = z.object({ path: z.string(), bytes: z.number().nonnegative() });
export type WorktreeFolder = z.infer<typeof WorktreeFolder>;

/** A measurement: hard links counted once, `.git` skipped, symbolic links never followed. */
export const WorktreeSize = z
  .object({
    total: z.number().nonnegative(),
    work: z.number().nonnegative(),
    rebuildable: z.number().nonnegative(),
    measuredAt: z.string(),
    folders: z.array(WorktreeFolder).max(WORKTREE_LIMITS.folders),
    /** The folder vanished or could not be read while it was walked. */
    unavailable: z.boolean().default(false),
  })
  .nullable();
export type WorktreeSize = z.infer<typeof WorktreeSize>;

/** How ADE knows a process belongs to a worktree. */
export const ProcessReason = z.enum(['started-by-ade', 'runs-from-folder', 'working-folder']);
export type ProcessReason = z.infer<typeof ProcessReason>;

export const WorktreeProcess = z.object({
  pid: z.number().int().nonnegative(),
  parentPid: z.number().int().nonnegative(),
  name: z.string().max(260),
  /** Secrets redacted, cut at 300 characters. Never stored. */
  commandLine: z.string().max(WORKTREE_LIMITS.commandLine),
  memoryBytes: z.number().nonnegative().nullable(),
  /** Epoch milliseconds; the guard against a reused pid on Stop. */
  startedAt: z.number().nullable(),
  reason: ProcessReason,
  /** ADE's own agent process for this session. */
  isAgent: z.boolean(),
});
export type WorktreeProcess = z.infer<typeof WorktreeProcess>;

export const WorktreePort = z.object({
  port: z.number().int().min(1).max(65535),
  pid: z.number().int().nonnegative(),
  processName: z.string(),
  /** When the owning process started (epoch ms), if known. */
  startedAt: z.number().nullable(),
  /** The row that holds it ("Fix login"), or null for a process outside ADE's worktrees. */
  ownerTitle: z.string().nullable(),
  ownerSessionId: z.string().nullable(),
  /** Other sessions whose commands referred to this port after the owner started. */
  calledBy: z.array(z.object({ sessionId: z.string(), title: z.string(), count: z.number().int().positive() })),
});
export type WorktreePort = z.infer<typeof WorktreePort>;

export const LossKind = z.enum(['nothing', 'elsewhere', 'only-here', 'unavailable']);
export type LossKind = z.infer<typeof LossKind>;

export const LossVerdict = z.object({
  kind: LossKind,
  /** For `elsewhere`: "pushed to origin/sc-123" or "in pull request #12". For `unavailable`: the reason. */
  where: z.string().nullable(),
  uncommitted: z.number().int().nonnegative(),
  untracked: z.number().int().nonnegative(),
  commitsOnlyHere: z.number().int().nonnegative(),
  files: z.array(z.string()).max(WORKTREE_LIMITS.files),
});
export type LossVerdict = z.infer<typeof LossVerdict>;

export const WorktreeRow = z.object({
  /** Null for the checkout row ("Your checkout", read-only). */
  sessionId: z.string().nullable(),
  title: z.string(),
  agentId: AgentId.nullable(),
  path: z.string(),
  branch: z.string().nullable(),
  state: SessionState.nullable(),
  endedAt: z.string().nullable(),
  /** The session landed (its `session.landed` event), when it did. */
  landedAt: z.string().nullable(),
  lastEventAt: z.string().nullable(),
  size: WorktreeSize,
  processes: z.array(WorktreeProcess),
  ports: z.array(z.number().int()),
  verdict: LossVerdict,
  canSlim: z.boolean(),
  slimReason: z.string().nullable(),
  /** Slimmed; setup runs before the session's next prompt. */
  needsSetup: z.boolean(),
});
export type WorktreeRow = z.infer<typeof WorktreeRow>;

/** `agent-worktree`: a Claude Code worktree in `.claude/worktrees` of the repository or of the folder it is in. */
export const LeftoverKind = z.enum(['folder-without-session', 'session-without-folder', 'prunable-record', 'temporary', 'agent-worktree']);
export type LeftoverKind = z.infer<typeof LeftoverKind>;

export const WorktreeLeftover = z.object({
  kind: LeftoverKind,
  path: z.string(),
  bytes: z.number().nonnegative().nullable(),
  ageMs: z.number().nonnegative().nullable(),
  inUse: z.boolean(),
  sessionId: z.string().nullable(),
  /**
   * For a temporary worktree: Baseline, Integrate or Workflow run. For a session: its title. For an agent worktree:
   * where it was found ("In the repository" or "In the folder above").
   */
  label: z.string().nullable(),
  /** An agent worktree's uncommitted and untracked files; null when Git could not tell. Removal needs zero. */
  changes: z.number().int().nonnegative().nullable().optional(),
});
export type WorktreeLeftover = z.infer<typeof WorktreeLeftover>;

/** CN-14: one spare worktree with the workspace setup already run in it. Not a session. */
export const WarmSpare = z.object({
  id: z.string().max(40),
  path: z.string(),
  /** The commit it was made at. */
  commit: z.string(),
  createdAt: z.string(),
  bytes: z.number().nonnegative().nullable(),
  state: z.enum(['preparing', 'ready']),
  /** Its fingerprint state in words ("Setup matches the checkout", "Setup out of date: the lockfile changed"). */
  stateText: z.string(),
  /** Its setup inputs differ from the checkout's: a claim reruns the setup, and ADE rebuilds it when idle. */
  stale: z.boolean(),
});
export type WarmSpare = z.infer<typeof WarmSpare>;

export const WARM_COUNT_MAX = 3;
export const WarmCount = z.number().int().min(0).max(WARM_COUNT_MAX);

/** CN-14 per workspace: how many spares to keep, the spares, and why none is being made (in words). */
export const WarmView = z.object({
  count: WarmCount,
  /** False for remote workspaces. */
  available: z.boolean(),
  note: z.string().nullable(),
  spares: z.array(WarmSpare).max(10),
});
export type WarmView = z.infer<typeof WarmView>;

/** CN-14: a spare as the host keeps it (per workspace, in settings). */
export const WarmRecord = z.object({
  id: z.string().min(1).max(40),
  path: z.string().min(1).max(4096),
  commit: z.string().min(1).max(100),
  createdAt: z.string().max(40),
  bytes: z.number().nonnegative().nullable(),
  inputs: z.record(z.string(), z.string()),
});
export type WarmRecord = z.infer<typeof WarmRecord>;

export const WorktreesView = z.object({
  workspaceId: z.string(),
  rows: z.array(WorktreeRow),
  leftovers: z.array(WorktreeLeftover),
  freeBytes: z.number().nonnegative().nullable(),
  lowSpace: z.boolean(),
  /** Ports held by processes outside the worktrees that a session's command referred to. */
  strayPorts: z.array(WorktreePort),
  /** Every port held by a worktree's process, with who called it. */
  ports: z.array(WorktreePort),
  portsAvailable: z.boolean(),
  portsReason: z.string().nullable(),
  processesAvailable: z.boolean(),
  processesReason: z.string().nullable(),
  /** Why the top bar shows its dot, in words; empty when it does not. */
  attention: z.array(z.string()),
  /** Rows (by path) being measured now, then the ones waiting. */
  measuring: z.array(z.string()),
  /** The slower refresh on Windows when listing processes takes too long (VERIFY in docs/DECISIONS.md). */
  pollMs: z.number().int().positive(),
  /** CN-14 Warm worktrees; null for a workspace whose view was built without them. */
  warm: WarmView.nullable().optional(),
});
export type WorktreesView = z.infer<typeof WorktreesView>;

/** Processes and ports only, for the 5 s poll. */
export const WorktreesLive = WorktreesView.pick({
  workspaceId: true,
  ports: true,
  strayPorts: true,
  portsAvailable: true,
  portsReason: true,
  processesAvailable: true,
  processesReason: true,
  attention: true,
}).extend({ rows: z.array(WorktreeRow.pick({ path: true, processes: true, ports: true, canSlim: true, slimReason: true })) });
export type WorktreesLive = z.infer<typeof WorktreesLive>;

export const SlimPreview = z.object({
  sessionId: z.string(),
  folders: z.array(WorktreeFolder),
  totalBytes: z.number().nonnegative(),
});
export type SlimPreview = z.infer<typeof SlimPreview>;

/** Per machine. */
export const WorktreeSettings = z.object({ lowSpaceGb: z.number().min(0).max(100_000).default(10) });
export type WorktreeSettings = z.infer<typeof WorktreeSettings>;

export const WorktreesChanged = z.object({ workspaceId: z.string() });
export type WorktreesChanged = z.infer<typeof WorktreesChanged>;

/** Terminals the pty process runs, so their processes count as "Started by ADE". */
const Terminals = z.array(z.object({ sessionId: Id, pid: z.number().int().positive() })).max(200).default([]);

export const WorktreesInputs = {
  view: z.object({ workspaceId: Id, terminals: Terminals }),
  live: z.object({ workspaceId: Id, terminals: Terminals }),
  attention: z.object({ workspaceId: Id }),
  measure: z.object({ workspaceId: Id, paths: z.array(Path).min(1).max(WORKTREE_LIMITS.targets) }),
  cancelMeasure: z.object({ workspaceId: Id }),
  slimPreview: z.object({ workspaceId: Id, sessionIds: z.array(Id).min(1).max(WORKTREE_LIMITS.targets), terminals: Terminals }),
  /** The folders echoed back from the preview, so the host deletes only what was previewed and is still ignored. */
  slim: z.object({ workspaceId: Id, terminals: Terminals, items: z.array(z.object({ sessionId: Id, folders: z.array(z.string().min(1).max(4096)).min(1).max(200) })).min(1).max(WORKTREE_LIMITS.targets) }),
  remove: z.object({ workspaceId: Id, sessionId: Id, terminals: Terminals }),
  stopProcess: z.object({
    workspaceId: Id,
    path: Path,
    processes: z.array(z.object({ pid: z.number().int().positive(), startedAt: z.number().nullable() })).min(1).max(WORKTREE_LIMITS.processes),
    terminals: Terminals,
  }),
  removeLeftover: z.object({ workspaceId: Id, path: Path }),
  prune: z.object({ workspaceId: Id }),
  settingsGet: z.object({}),
  settingsSet: z.object({ settings: WorktreeSettings }),
  warmSet: z.object({ workspaceId: Id, count: WarmCount }),
  warmRemove: z.object({ workspaceId: Id, id: z.string().min(1).max(40) }),
};

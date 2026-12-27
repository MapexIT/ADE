import { z } from 'zod';
import { SessionIdentity } from './session-identity.ts';

/** Agents ADE knows how to launch. `fake` is the scripted test agent and is never shown in production builds. */
export const AgentId = z.enum(['codex', 'claude-code', 'opencode', 'gemini', 'fake']);
export type AgentId = z.infer<typeof AgentId>;

export const PRODUCT_AGENTS = ['codex', 'claude-code', 'opencode', 'gemini'] as const satisfies readonly AgentId[];

export const AGENT_LABELS: Record<AgentId, string> = {
  codex: 'Codex',
  'claude-code': 'Claude Code',
  opencode: 'OpenCode',
  gemini: 'Gemini CLI',
  fake: 'Fake agent',
};

export const SessionState = z.enum([
  'queued',
  'starting',
  'working',
  'waiting-on-user',
  'ready',
  'interrupted',
  'landed',
  'discarded',
]);
export type SessionState = z.infer<typeof SessionState>;

export const PermissionProfile = z.enum(['ask', 'auto-edit', 'autonomous', 'read-only']);
export type PermissionProfile = z.infer<typeof PermissionProfile>;

export const SandboxState = z.enum(['sandboxed', 'commands-sandboxed', 'not-sandboxed']);
export type SandboxState = z.infer<typeof SandboxState>;

/** CN-07: what wraps the agent process. `bubblewrap` on Linux; `wsl` (WSL2 plus bubblewrap inside it) on Windows. */
export const Containment = z.enum(['none', 'bubblewrap', 'wsl']);
export type Containment = z.infer<typeof Containment>;

export const AgentHealth = z.enum(['ready', 'needs-sign-in', 'not-installed']);
export type AgentHealth = z.infer<typeof AgentHealth>;

/** Capabilities come from the ACP `initialize` response. Nothing here is hard-coded per agent. */
export const AgentCapabilities = z.object({
  protocolVersion: z.number().int(),
  loadSession: z.boolean(),
  /** `session/resume`: the agent goes on with a conversation without sending it all again. */
  resumeSession: z.boolean().optional(),
  promptImage: z.boolean(),
  promptEmbeddedContext: z.boolean(),
  mcpHttp: z.boolean(),
  authMethods: z.array(z.object({ id: z.string(), name: z.string() })),
  agentName: z.string().optional(),
  agentVersion: z.string().optional(),
  /** WA-12: the agent marks which sub-agent each update comes from (see `reportsSubagents` in acp-client). */
  subagents: z.boolean().optional(),
  /** SR-12: the agent advertises ACP's unstable `session/fork` (`agentCapabilities.sessionCapabilities.fork`). */
  fork: z.boolean().optional(),
  /** ST-12: the agent advertises ACP's `sessionCapabilities.additionalDirectories` (extra workspace roots on session/new). */
  additionalDirectories: z.boolean().optional(),
});
export type AgentCapabilities = z.infer<typeof AgentCapabilities>;

/** SR-10: a conversation the agent's own CLI keeps (ACP `session/list`). */
/**
 * AP-16: the address a notification about a pull request opens in the browser: only an https://github.com/ page, at
 * most 2000 characters, without a user name or password; anything else gives null. Pure.
 */
export function gitHubOpenUrl(url: unknown): string | null {
  if (typeof url !== 'string' || url.length > 2000) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname === 'github.com' && !u.port && !u.username && !u.password && u.pathname.length > 1 ? u.href : null;
  } catch {
    return null;
  }
}

/** AP-15: a notification ADE gave, kept for the notifications drawer for 30 days or until deleted. */
export const Notice = z.object({
  id: z.number().int(),
  at: z.string(),
  title: z.string(),
  body: z.string(),
  sessionId: z.string().nullable(),
  reviewUrl: z.string().nullable(),
  /** AP-16: a GitHub page the notification is about (`gitHubOpenUrl`), opened in the browser. */
  openUrl: z.string().nullable().default(null),
  seen: z.boolean(),
});
export type Notice = z.infer<typeof Notice>;

/**
 * AP-17: attention windows as they stand. `minutes` 0 is off. `nextAt` is the next delivery (ISO), null while off.
 * `held` counts the notifications waiting for it; `summary` is how they would be delivered now ("6 updates: ...").
 */
export const AttentionStatus = z.object({
  minutes: z.number().int().min(0),
  nextAt: z.string().nullable(),
  held: z.number().int().min(0),
  summary: z.string(),
});
export type AttentionStatus = z.infer<typeof AttentionStatus>;

export const CliSession = z.object({
  agentId: AgentId,
  sessionId: z.string(),
  title: z.string().nullable(),
  updatedAt: z.string().nullable(),
  cwd: z.string(),
  /** Where it ran: a subfolder or another worktree of the repository, or another folder (as that machine names it); absent at the root. */
  where: z.string().optional(),
  /** Started outside this repository: listed under All folders, like Ctrl A in `claude --resume`. */
  outside: z.boolean().optional(),
});
export type CliSession = z.infer<typeof CliSession>;

export const AgentInstall = z.object({
  id: AgentId,
  path: z.string(),
  version: z.string().nullable(),
  health: AgentHealth,
  detectedAt: z.string(),
});
export type AgentInstall = z.infer<typeof AgentInstall>;

export const AgentStatus = z.object({
  id: AgentId,
  label: z.string(),
  health: AgentHealth,
  path: z.string().nullable(),
  version: z.string().nullable(),
  reason: z.string().nullable(),
  /** CN-12: full access (Autonomous) may be confirmed for a session no OS sandbox contains. */
  fullAccessWithoutSandbox: z.boolean().optional(),
});
export type AgentStatus = z.infer<typeof AgentStatus>;

/** ST-07: how ADE would install a coding CLI on this machine: the OS package manager when it has the package, else npm. */
export const InstallManager = z.enum(['winget', 'pacman', 'zypper', 'npm']);
export type InstallManager = z.infer<typeof InstallManager>;
export const AgentInstallPlan = z.object({
  agentId: AgentId,
  /** Null when nothing on this machine can install it; `problem` then says why. */
  manager: InstallManager.nullable(),
  /** The exact command, for display. */
  command: z.string().nullable(),
  /** Runs through pkexec, so the system asks for a password. */
  elevated: z.boolean(),
  problem: z.string().nullable(),
});
export type AgentInstallPlan = z.infer<typeof AgentInstallPlan>;
export const AgentInstallState = z.object({
  agentId: AgentId,
  state: z.enum(['running', 'done', 'failed']),
  manager: InstallManager,
  command: z.string(),
  /** The last part of the installer's output. */
  output: z.string(),
  error: z.string().nullable(),
});
export type AgentInstallState = z.infer<typeof AgentInstallState>;

export const Workspace = z.object({
  id: z.string(),
  /** For a remote workspace (HI-17), the host's stand-in path; show `remote` to people instead. */
  rootPath: z.string(),
  name: z.string(),
  createdAt: z.string(),
  lastOpenedAt: z.string(),
  /** HI-17: where a remote workspace lives (SSH host and remote folder); null for a folder on this machine. */
  remote: z.object({ host: z.string(), path: z.string() }).nullable().default(null),
  /** HI-19: the folder was moved or deleted (or its drive is not there). Only `workspace.list` says so. */
  missing: z.boolean().optional(),
});
export type Workspace = z.infer<typeof Workspace>;

export const SessionMode = z.object({ id: z.string(), name: z.string(), description: z.string().nullable() });
export type SessionMode = z.infer<typeof SessionMode>;

export const Usage = z.object({
  inputTokens: z.number().nullable(),
  outputTokens: z.number().nullable(),
  costUsd: z.number().nullable(),
  /** WA-13: tokens in the agent's context window now (ACP `usage_update.used`). Older events have none. */
  contextUsed: z.number().nullable().default(null),
  /** WA-13: the size of the context window (ACP `usage_update.size`). Older events have none. */
  contextSize: z.number().nullable().default(null),
});
export type Usage = z.infer<typeof Usage>;

export const Session = z.object({
  id: z.string(),
  workspaceId: z.string(),
  agentId: AgentId,
  title: z.string(),
  state: SessionState,
  baseCommit: z.string().nullable(),
  branch: z.string().nullable(),
  worktreePath: z.string().nullable(),
  permissionProfile: PermissionProfile,
  sandboxState: SandboxState,
  containment: Containment,
  /** CN-08: works in the user's checkout instead of a worktree; `baseCommit` is the snapshot taken before it started. */
  inPlace: z.boolean(),
  /** PL-03: sessions started together from one prompt to compare agents share this id. */
  compareGroup: z.string().nullable(),
  /** HI-16: set on a bench attempt, the bench run it belongs to. Bench attempts never land and stay out of the Scorecard. */
  benchRunId: z.string().nullable(),
  /** PL-22: the loop a step's session belongs to while the loop has not ended; its result loses the mark and can land. */
  loopRunId: z.string().nullish(),
  /** CO-17: `sentinel` when the Sentinel started it for a watched item; absent on sessions the user started. */
  startedBy: z.enum(['sentinel']).nullish(),
  agentSessionId: z.string().nullable(),
  workItemRef: z.string().nullable(),
  createdAt: z.string(),
  endedAt: z.string().nullable(),
  /** PL-11: the session's mark and custom name, from its latest `session.identity` event. Older sessions have none until backfilled. */
  identity: SessionIdentity.optional(),
});
export type Session = z.infer<typeof Session>;

export const Turn = z.object({
  id: z.string(),
  sessionId: z.string(),
  index: z.number().int(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  stopReason: z.string().nullable(),
  startCheckpoint: z.string().nullable(),
  endCheckpoint: z.string().nullable(),
});
export type Turn = z.infer<typeof Turn>;

export const PermissionOptionKind = z.enum(['allow_once', 'allow_always', 'reject_once', 'reject_always']);
export type PermissionOptionKind = z.infer<typeof PermissionOptionKind>;

export const PermissionOption = z.object({ optionId: z.string(), name: z.string(), kind: PermissionOptionKind });
export type PermissionOption = z.infer<typeof PermissionOption>;

export const PermissionDecision = z.union([
  z.object({ outcome: z.literal('selected'), optionId: z.string() }),
  z.object({ outcome: z.literal('cancelled') }),
]);
export type PermissionDecision = z.infer<typeof PermissionDecision>;

/** AP-10: one option of an agent's question; `value` is what goes back to the agent. */
export const QuestionOption = z.object({ value: z.string(), label: z.string(), description: z.string().nullable() });
export type QuestionOption = z.infer<typeof QuestionOption>;

/**
 * AP-10: one question of a form the agent sent (ACP form elicitation, as Claude Code's AskUserQuestion sends it).
 * `id` is the form field it answers.
 */
export const AgentQuestion = z.object({
  id: z.string(),
  header: z.string().nullable(),
  text: z.string(),
  multiSelect: z.boolean(),
  options: z.array(QuestionOption).min(1),
});
export type AgentQuestion = z.infer<typeof AgentQuestion>;

/** AP-10: answers by question id: one value, or several for a multi-select question. */
export const QuestionAnswers = z.record(z.string(), z.union([z.string(), z.array(z.string())]));
export type QuestionAnswers = z.infer<typeof QuestionAnswers>;

export const PermissionRequest = z.object({
  id: z.string(),
  sessionId: z.string(),
  turnId: z.string().nullable(),
  toolCallId: z.string(),
  title: z.string(),
  options: z.array(PermissionOption),
  decision: PermissionDecision.nullable(),
  decidedBy: z.string().nullable(),
  decidedAt: z.string().nullable(),
});
export type PermissionRequest = z.infer<typeof PermissionRequest>;

export const RunConfig = z.object({
  id: z.string(),
  workspaceId: z.string(),
  name: z.string(),
  command: z.array(z.string()).min(1),
  cwd: z.string(),
  source: z.enum(['detected', 'user']),
});
export type RunConfig = z.infer<typeof RunConfig>;

export const Run = z.object({
  id: z.string(),
  runConfigId: z.string().nullable(),
  sessionId: z.string().nullable(),
  worktreePath: z.string(),
  command: z.array(z.string()),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  exitCode: z.number().int().nullable(),
  output: z.string(),
  /** CR-06: the command before it was narrowed to some tests, which the next re-run builds on. */
  base: z.array(z.string()).optional(),
  /** CR-11: the environment set it ran with. */
  envSetId: z.string().optional(),
});
export type Run = z.infer<typeof Run>;

export const AuditEntry = z.object({
  id: z.string(),
  ts: z.string(),
  workspaceId: z.string().nullable(),
  sessionId: z.string().nullable(),
  actor: z.string(),
  action: z.string(),
  detail: z.record(z.string(), z.unknown()),
});
export type AuditEntry = z.infer<typeof AuditEntry>;

export const FileChange = z.object({
  path: z.string(),
  oldPath: z.string().nullable(),
  status: z.enum(['added', 'modified', 'deleted', 'renamed', 'binary']),
  additions: z.number().int(),
  deletions: z.number().int(),
  /** RV-06: the user edited this file in ADE while the agent was idle. */
  editedByUser: z.boolean().default(false),
});
export type FileChange = z.infer<typeof FileChange>;

export const WorkItem = z.object({
  ref: z.string(),
  source: z.enum(['shortcut', 'github']),
  title: z.string(),
  description: z.string(),
  state: z.string(),
  url: z.string().nullable(),
  group: z.string().nullable(),
});
export type WorkItem = z.infer<typeof WorkItem>;

/** CO-01: whose work items to list: ones the user owns, ones they requested, or their teams' (grouped by team). */
export const WorkItemRole = z.enum(['owner', 'requester', 'team']);
export type WorkItemRole = z.infer<typeof WorkItemRole>;

import { z } from 'zod';
import {
  AgentId,
  AgentInstallPlan,
  AgentInstallState,
  AgentStatus,
  AuditEntry,
  FileChange,
  PermissionProfile,
  Run,
  RunConfig,
  Session,
  SessionState,
  Turn,
  WorkItem,
  WorkItemRole,
  CliSession,
  Notice,
  AttentionStatus,
  QuestionAnswers,
  Workspace,
} from './entities.ts';
import { MessageOrigin, PromptBlock, ReasoningSettings, SessionEvent, SessionUsage, ToolKind } from './events.ts';
import { Lesson, LessonAdvice, LessonDraft, LessonFiles, LessonRehearsal } from './lessons.ts';
import { defineApi, defineTopics, method } from './rpc.ts';
import { sharingApi, sharingMainApi, SkillName, SkillOwner } from './sharing.ts';
import { AwakeStatus, awakeMainApi } from './awake.ts'; // PL-16
import { UpdateState, updatesMainApi } from './updates.ts'; // PK-03
import { AppErrorList, appErrorsMainApi } from './app-errors.ts'; // HI-20
import { IntegrateChanged, IntegrateInputs, IntegrateLandItem, IntegrateLandResult, IntegrateOverview, IntegrateTrial } from './integrate.ts';
import { FenceGlobs, FenceInputs, FenceView } from './fence.ts';
import { Scorecard, ScorecardInput } from './scorecard.ts';
import { CatchUpInputs, CatchUpItem } from './catch-up.ts';
import { LeftBehind, RepeatsInputs, RepeatsView } from './repeats.ts'; // RV-23
import { SensitiveInputs, SensitiveLookupPreview, SensitiveLookupResult, SensitiveSettings, SensitiveView } from './sensitive.ts';
import { PlanChanged, PlanDraft, PlanInputs, PlanListItem, PlanStarted, PlanStartPreview, PlanView, PLAN_LIMITS } from './plan.ts';
import { BriefPreview, ContextFill, ContextInputs, ContextView } from './context.ts';
import { PrBoard, PrBringInResult, PrChanged, PrChecksPreview, PrCommentsPreview, PrInputs, PrMergePreview, PrRemoteCommits, PrSendResult } from './pull-requests.ts';
import { AgentQuota, ArmedResume, QuotaChanged, QuotaInputs, QuotaSessionView, QuotaSettings, SwitchPreview } from './quota.ts';
import { UsageInputs, UsageView } from './usage.ts';
import { CliLimits, CliLimitsInputs } from './cli-limits.ts';
import { BaselineChanged, BaselineInputs, BaselineSettings, BaselineView } from './baseline.ts';
// CN-11
import { SlimPreview, WarmView, WorktreeSettings, WorktreesChanged, WorktreesInputs, WorktreesLive, WorktreesView } from './worktrees.ts';
import { TurnCard, TurnSearchChanged, TurnSearchInputs, TurnSearchSettings, TurnSearchView } from './turn-search.ts';
import { StaleDiff, StalePrompt, StaleReadsChanged, StaleReadsInputs, StaleReadsView } from './stale-reads.ts';
import { SetSessionIdentity } from './session-identity.ts';
import { BulkChanged, BulkInputs, BulkRun, BulkStartInput } from './bulk.ts';
import { StreamRecent } from './observe.ts';
// HI-16
import { LoopChanged, LoopChoices, LoopInputs, LoopRun } from './loop-run.ts'; // PL-22
import { BenchChanged, BenchChoices, BenchCompare, BenchInputs, BenchRun } from './bench.ts';
// RV-22
import { LandingPatch, LandingsChanged, LandingsInputs, LandingsSettings, LandingsView, TakeBackPreview, TakeBackResult, TryRun } from './landings.ts';
import { LandedBlame, LandedBlameInputs } from './landed-blame.ts'; // RV-28
// PL-12
import { DriftChanged, DriftInputs, DriftPieces, DriftPrompt, DriftView } from './drift.ts';
// SR-12
import { AsideAsked, AsideChunk, AsideInputs } from './aside.ts';
// PL-15
import { TerritoryChanged, TerritoryInputs, TerritoryView } from './territory.ts';
import { FolderLook, folderRequests, NewFolderCheck } from './folders.ts'; // ST-13
import { remoteRequests, RemoteCheckResult, RemoteFolder, RemoteSignInPrompt, RemoteStatus, RemoteTestResult } from './remote.ts'; // HI-17
// RV-24
import { AcceptanceInputs, AcceptanceRunResult, AcceptanceView } from './acceptance.ts';
// RV-25
import { CoverageChanged, CoverageInputs, CoveragePrompt, CoverageView } from './coverage.ts';
// CO-16
import { CrosstalkDelivered, CrosstalkInputs, PendingNote } from './crosstalk.ts';
import { SendPlanComments } from './plan-review.ts'; // AP-13
import { ReviewBudgetChanged, ReviewBudgetInputs, ReviewBudgetView } from './review-budget.ts'; // PL-21
import { CommitSha, ReviewPull } from './review-start.ts'; // AP-14
import { SentinelActivityPage, SentinelActivityQuery, SentinelHomes, SentinelItem, SentinelListInput, SentinelProject, SentinelRepo, SentinelView, SentinelWatch } from './sentinel.ts'; // CO-17
// RV-26
import { GitBlameLine, GitComparison, GitForecast, GitHistoryEntry, GitListedCommit, GitOpResult, GitOpsInputs, GitRebasePlan, GitReflogEntry, GitState, GitTrustItem, GitWorkingDiff } from './git-ops.ts'; // HI-18
import { TrialChanged, TrialInputs, TrialOffer, TrialPreflight, TrialStopResult, TrialView } from './trial.ts';
import { TourInputs, TourView } from './tour.ts'; // RV-27
import { LandAllCheck, LandAllResult, LINKED_LIMITS, LinkedInputs, LinkedView } from './linked.ts'; // ST-12

const Id = z.string().min(1).max(200);

export { SkillName };
const AbsPath = z.string().min(1).max(4096);
const Ok = z.object({ ok: z.literal(true) });

const McpName = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'use letters, digits, dashes and underscores');
const McpValues = z.record(z.string(), z.string()).default({});

/**
 * ST-05 / CO-10: an MCP server: a command (stdio) or a URL (streamable HTTP). Values may name environment variables
 * (`$NAME` or `${NAME}`), read from ADE's environment at launch, so no secret has to be written down.
 */
export const McpServerConfig = z.union([
  z.object({ name: McpName, command: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]), env: McpValues }),
  z.object({ name: McpName, url: z.url({ protocol: /^https?$/ }), headers: McpValues }),
]);
export type McpServerConfig = z.infer<typeof McpServerConfig>;

/** CO-13: where a server comes from: the user's own list, the repository's .ade/workspace.yaml, or ADE itself. */
export const McpSource = z.enum(['personal', 'workspace', 'built-in']);
export type McpSource = z.infer<typeof McpSource>;

/** CO-13: one server as the MCP manager lists it. Values of env and headers are never included, only their names. */
export const McpServerEntry = z.object({
  source: McpSource,
  name: z.string(),
  kind: z.enum(['stdio', 'http']),
  /** The command line or the URL. */
  target: z.string(),
  enabled: z.boolean(),
  editable: z.boolean(),
  checkable: z.boolean(),
  /** Variables or connections it needs that are missing; a server with any is not passed to agents. */
  missing: z.array(z.string()),
  keys: z.array(z.string()),
  note: z.string().nullable(),
  /** CO-16: a built-in server switched per workspace (the open one) rather than for the whole machine. */
  perWorkspace: z.boolean().optional(),
  /** The full definition, for editing (personal servers only). */
  config: McpServerConfig.nullable(),
});
export type McpServerEntry = z.infer<typeof McpServerEntry>;

export const McpCheck = z.object({
  ok: z.boolean(),
  tools: z.array(z.object({ name: z.string(), description: z.string().nullable() })),
  error: z.string().nullable(),
  ms: z.number(),
  checkedAt: z.string(),
});
export type McpCheck = z.infer<typeof McpCheck>;

/** HI-12: a branch in the branch graph. `ahead` and `behind` count commits against the checkout's HEAD. */
export const GitBranch = z.object({
  name: z.string(),
  kind: z.enum(['local', 'remote']),
  head: z.string(),
  current: z.boolean(),
  upstream: z.string().nullable(),
  ahead: z.number().int().nullable(),
  behind: z.number().int().nullable(),
  /** The worktree this branch is checked out in, if any. */
  worktree: z.string().nullable(),
  session: z.object({ id: z.string(), title: z.string(), state: SessionState, agentId: z.string() }).nullable(),
});
export type GitBranch = z.infer<typeof GitBranch>;

export const GitCommit = z.object({
  hash: z.string(),
  parents: z.array(z.string()),
  author: z.string(),
  /** Unix seconds. */
  time: z.number(),
  subject: z.string(),
  /** Branch, remote and tag names pointing here; `HEAD` marks the checkout. */
  refs: z.array(z.object({ name: z.string(), kind: z.enum(['head', 'local', 'remote', 'tag']) })),
});
export type GitCommit = z.infer<typeof GitCommit>;

export const GitGraph = z.object({
  head: z.string().nullable(),
  currentBranch: z.string().nullable(),
  branches: z.array(GitBranch),
  commits: z.array(GitCommit),
  truncated: z.boolean(),
});
export type GitGraph = z.infer<typeof GitGraph>;

/** HI-12: one commit in full, with the files it changed against its first parent (or against nothing, for a root). */
export const GitCommitDetail = z.object({
  hash: z.string(),
  parents: z.array(z.string()),
  author: z.string(),
  time: z.number(),
  committer: z.string(),
  committerTime: z.number(),
  message: z.string(),
  files: z.array(FileChange),
});
export type GitCommitDetail = z.infer<typeof GitCommitDetail>;

const CommitHash = z.string().regex(/^[0-9a-f]{7,64}$/, 'a commit hash');

/** Secrets main keeps in the OS credential store and hands to the host in memory (rule 7). */
export const ConnectorSecret = z.enum(['shortcut', 'github', 'telegram', 'telegram-password']);
export type ConnectorSecret = z.infer<typeof ConnectorSecret>;

/** The secrets that are tokens (connectors and the Telegram bot), as opposed to the Telegram sign-in password. */
export const ConnectorToken = z.enum(['shortcut', 'github', 'telegram']);
/** A token as stored: spaces and line breaks around it are dropped, since a pasted token often brings a newline. */
export const SecretToken = z.string().trim().min(1, 'The token is empty.').max(10_000);
/** A password as stored: exactly as typed. Spaces are part of a password, at either end too. */
export const SecretPassword = z.string().min(1).max(10_000);
/** `main.credentials.set`: a token is trimmed before it is stored, the password never is. Never logged or echoed. */
export const CredentialSetInput = z.discriminatedUnion('key', [
  z.object({ key: ConnectorToken, secret: SecretToken }),
  z.object({ key: z.literal('telegram-password'), secret: SecretPassword }),
]);
export type CredentialSetInput = z.infer<typeof CredentialSetInput>;

/**
 * CO-12: the Telegram notifier. `active` is true while ADE is listening to the bot; `chats` counts the chats signed
 * in with /auth (in memory only, for at most three hours each). Never carries the token or the password.
 */
export const TelegramStatus = z.object({
  tokenStored: z.boolean(),
  passwordSet: z.boolean(),
  enabled: z.boolean(),
  active: z.boolean(),
  bot: z.string().nullable(),
  chats: z.number().int().nonnegative(),
  lastError: z.string().nullable(),
});
export type TelegramStatus = z.infer<typeof TelegramStatus>;

/** SM-22: the agent CLIs a smart terminal can report on. */
export const AgentCli = z.enum(['claude-code', 'codex', 'opencode', 'gemini']);
export type AgentCli = z.infer<typeof AgentCli>;

/**
 * SM-22: an agent CLI in a smart PowerShell or bash terminal finished its turn or exited. Decided in the pty process
 * from keystrokes and output; it never carries the output.
 */
export const AgentCliFinished = z.object({
  id: z.string(),
  cli: AgentCli,
  outcome: z.enum(['turn', 'exit']),
  exitCode: z.number().int().nullable(),
  durationMs: z.number().int().min(0),
  at: z.number(),
});
export type AgentCliFinished = z.infer<typeof AgentCliFinished>;

/** SM-22: what the renderer hands the host to send one Telegram alert. No terminal output, ever. */
export const TerminalAlert = z.object({
  terminalTitle: z.string().min(1).max(200),
  workspaceId: Id.nullable(),
  sessionId: Id.nullable(),
  cli: AgentCli,
  outcome: z.enum(['turn', 'exit']),
  exitCode: z.number().int().nullable(),
  durationMs: z.number().int().min(0).max(30 * 24 * 3600_000),
});
export type TerminalAlert = z.infer<typeof TerminalAlert>;

/** GN-02: one text box on the prompt board. Position and size are in board pixels. */
export const PromptBox = z.object({
  id: z.string().min(1).max(64),
  title: z.string().max(200),
  text: z.string().max(100_000),
  x: z.number().min(0).max(20_000),
  y: z.number().min(0).max(20_000),
  w: z.number().min(160).max(4000),
  h: z.number().min(96).max(4000),
  /** Selected boxes are the prompt's input, in reading order (top to bottom, then left to right). */
  selected: z.boolean(),
});
export type PromptBox = z.infer<typeof PromptBox>;

/** GN-01 / GN-02: a session's composer, kept across restarts: chat or board, and the generation method. */
export const ComposerState = z.object({
  mode: z.enum(['chat', 'board']),
  reasoning: ReasoningSettings,
});
export type ComposerState = z.infer<typeof ComposerState>;

/** GN-02: the prompt board, shared by every session of a workspace and kept across restarts. */
export const PromptBoxes = z.array(PromptBox).max(100);

/** WA-10: loop watch. Stored under the settings key `loops`; read with `LoopSettings.parse(value ?? {})`. */
export const LoopSettings = z.object({ enabled: z.boolean().default(true), stopTurn: z.boolean().default(false) });
export type LoopSettings = z.infer<typeof LoopSettings>;

/** RV-16: turn receipts. Stored under the settings key `receipts`; read with `ReceiptSettings.parse(value ?? {})`. */
export const ReceiptSettings = z.object({ enabled: z.boolean().default(true), notify: z.boolean().default(true) });
export type ReceiptSettings = z.infer<typeof ReceiptSettings>;

/** AP-12: desktop notifications are muted while this setting is true (Needs you keeps listing everything). */
export const NOTIFICATIONS_MUTED_SETTING = 'notifications.muted';
/** AP-12: Needs you items that wait for an answer and so cannot be dismissed. */
export const ANSWER_KINDS = ['permission', 'question', 'gate', 'paused', 'note'] as const;

export const NeedsYouItem = z.object({
  id: z.string(),
  /** The session the item belongs to; for workflow items, the run's latest session or an empty string. */
  sessionId: z.string(),
  sessionTitle: z.string(),
  kind: z.enum(['permission', 'question', 'setup-failed', 'interrupted', 'limit', 'gate', 'paused', 'loop', 'review', 'reviewed', 'quota', 'note']),
  /** AP-07: set for pull requests waiting on the user's review (`sessionId` is then empty). */
  url: z.string().url().optional(),
  /** AP-08: for `reviewed` items, what people's reviews add up to (automatic reviews do not count). */
  outcome: z.enum(['approved', 'changes-requested', 'commented']).optional(),
  /** AP-08: for `reviewed` items, the pull request and its latest review; a newer review brings a dismissed one back. */
  reviewKey: z.string().optional(),
  /** Set for workflow gates and paused runs. */
  runId: z.string().optional(),
  nodeId: z.string().optional(),
  title: z.string(),
  createdAt: z.string(),
  /** HI-16: the request comes from a bench attempt. */
  bench: z.boolean().optional(),
  /** PL-22: a loop that paused and waits for the user; it opens on the Loops page. */
  loopRunId: z.string().optional(),
  /** The workspace of the item's session, workflow run or loop, which may not be the open one. */
  workspaceId: z.string().optional(),
  /** CO-16: for `note` items, the note waiting for Deliver, Edit or Drop (`sessionId` is the target). */
  note: PendingNote.optional(),
  /** For `interrupted` and `setup-failed` items: the start never finished, so Try again (`sessions.retryStart`) is offered. */
  retry: z.boolean().optional(),
});
export type NeedsYouItem = z.infer<typeof NeedsYouItem>;

/**
 * AP-07, AP-08: how ADE looks for pull requests that need the user. `cli`: the GitHub CLI is not-installed, still being
 * checked (at start-up), installed but signed out, or ready. `seq` grows with every report, so an older one never
 * replaces a newer one. `via`: what the last round used (the user's own gh login, gh with the stored token, the
 * REST API with the stored token, or nothing). `checkedAt`: when the last round ended; `ok`: whether GitHub answered.
 */
export const GitHubWatchStatus = z.object({
  cli: z.enum(['not-installed', 'checking', 'needs-sign-in', 'ready']),
  via: z.enum(['gh', 'gh-token', 'token', 'none']),
  checkedAt: z.string().nullable(),
  ok: z.boolean(),
  found: z.number().int().nonnegative(),
  seq: z.number().int().nonnegative(),
});
export type GitHubWatchStatus = z.infer<typeof GitHubWatchStatus>;

export const FileEntry = z.object({ path: z.string(), name: z.string(), isDir: z.boolean() });
export type FileEntry = z.infer<typeof FileEntry>;

/** `notText`: the file holds a NUL byte or is not valid UTF-8, so the editor opens it read-only (saving would corrupt it). */
export const FileContent = z.object({ path: z.string(), content: z.string(), mtimeMs: z.number(), notText: z.boolean().optional() });
export type FileContent = z.infer<typeof FileContent>;

/** ST-03: which files the lists for attaching show: every file, or only those Git tracks. */
export const AttachScope = z.enum(['all', 'git']);
export type AttachScope = z.infer<typeof AttachScope>;
/** Relative paths with `/`: in the session's worktree, and those only in the user's checkout. `truncated`: there are more. */
export const AttachableFiles = z.object({ files: z.array(z.string()), checkout: z.array(z.string()), truncated: z.boolean() });
export type AttachableFiles = z.infer<typeof AttachableFiles>;
/** A file as it goes with a message: its text, a picture, or only where it is (`text` says so) when neither can be sent. */
export const FileToAttach = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('image'), data: z.string(), mimeType: z.string() }),
]);
export type FileToAttach = z.infer<typeof FileToAttach>;

/** ST-12: a linked repository of a session, 1 to 3. */
const LinkedRepoPosition = z.number().int().min(1).max(LINKED_LIMITS.repos);

/** SM-23: the agent CLI that runs, or ran, in a terminal. */
const HeldInTerminal = z.object({
  agentId: AgentId,
  /** The command line that started the CLI, the folder it started in and when. */
  command: z.string().max(10_000),
  cwd: AbsPath,
  startedAt: z.number().nullable(),
  /** The session the terminal belongs to, if any. */
  sessionId: Id.nullable(),
});

export const CreateSessionInput = z.object({
  workspaceId: Id,
  agentId: AgentId,
  title: z.string().max(200).optional(),
  /** The first message. SR-10: may be empty only when continuing a CLI conversation (the user writes next). */
  prompt: z.array(PromptBlock),
  permissionProfile: PermissionProfile,
  baseRef: z.string().max(200).optional(),
  bringChanges: z.boolean().default(false),
  workItemRef: z.string().max(200).optional(),
  modeId: z.string().max(200).optional(),
  /** WF-09: a model from the agent's model option; the session fails to start when the agent does not offer it. */
  modelId: z.string().max(200).optional(),
  /** SK-01: skills (by name) copied into the agent's skills folder in the worktree for this session only. */
  skills: z.array(SkillName).max(20).optional(),
  /**
   * CN-07: run inside the host sandbox. Left out, Linux uses it whenever it works and Windows does not (WSL
   * sessions are opt-in because the agent must be installed inside the distribution).
   */
  hostSandbox: z.boolean().optional(),
  /** CN-08: work in the real checkout after a snapshot. Needs the "run in place" setting; one session at a time. */
  inPlace: z.boolean().optional(),
  /**
   * CN-12: the user confirmed Autonomous for a session no OS sandbox contains. Only for agents that allow it
   * (`AgentStatus.fullAccessWithoutSandbox`); without it, Autonomous needs a sandboxed session.
   */
  fullAccess: z.boolean().optional(),
  /** GN-01: how the first prompt is generated. Anything but IO reasons once the session is ready, then sends. */
  reasoning: ReasoningSettings.optional(),
  /** SR-10: continue this conversation from the agent's own CLI (its ACP session id) instead of starting a new one. */
  continueFrom: z.string().min(1).max(300).optional(),
  /** ED-05: the first-prompt lessons to send; left out, every enabled one is sent. */
  lessonIds: z.array(Id).max(100).optional(),
  /** CO-15: the branch a bulk start previewed; `-2`, `-3` is added when it is taken. Left out, it is named from the title. */
  branch: z.string().regex(/^agent\/[a-z0-9][a-z0-9-]{0,99}$/).optional(),
  /** PL-15: the session's fence (CN-10), set as soon as the session exists (Territory's "Start session here"). */
  fence: FenceGlobs.optional(),
  /** AP-14: the pull request this session reviews, so Needs you offers it again instead of a second one. */
  reviewOf: z.string().url().max(500).optional(),
  /** ST-12: up to three more local repositories (open workspaces) the session also works in, each in its own worktree. */
  linkedWorkspaceIds: z.array(Id).max(LINKED_LIMITS.repos).optional(),
});
export type CreateSessionInput = z.input<typeof CreateSessionInput>;

/** CN-07: whether this machine can run sessions inside an OS-enforced sandbox, and why not. */
export const ContainmentStatus = z.object({
  kind: z.enum(['bubblewrap', 'wsl', 'none']),
  available: z.boolean(),
  /** Why it is unavailable, in words for the user. */
  reason: z.string().nullable(),
  /** The WSL distribution sessions run in. */
  distro: z.string().nullable(),
  /** Whether new sessions use it unless the user says otherwise. */
  defaultOn: z.boolean(),
  /** Agents that can be started inside it (WSL needs each agent installed in the distribution). */
  agents: z.array(AgentId),
});
export type ContainmentStatus = z.infer<typeof ContainmentStatus>;

/** RV-10: which run configurations are a workspace's checks, and whether they run after every turn. */
export const CheckSettings = z.object({ configIds: z.array(Id).max(20), afterTurn: z.boolean() });
export type CheckSettings = z.infer<typeof CheckSettings>;

export const CheckResult = z.object({
  configId: z.string(),
  name: z.string(),
  command: z.array(z.string()),
  exitCode: z.number().int().nullable(),
  /** The end of the output. */
  output: z.string(),
  runId: z.string(),
  finishedAt: z.string(),
});
export type CheckResult = z.infer<typeof CheckResult>;

/** RV-11: how far the user's checkout moved since the session started, and what would conflict. */
export const BaseStatus = z.object({
  base: z.string(),
  head: z.string(),
  branch: z.string().nullable(),
  behind: z.number().int(),
  conflicts: z.array(z.string()),
});
export type BaseStatus = z.infer<typeof BaseStatus>;

/** RV-14: a second agent's read-only pre-review. */
export const ReviewAssessment = z.object({
  agentId: AgentId,
  ranking: z.array(z.object({ path: z.string(), risk: z.enum(['high', 'medium', 'low']), reason: z.string() })),
  /** The agent's reply, shown when it could not be read as a ranking. */
  raw: z.string(),
  createdAt: z.string(),
});
export type ReviewAssessment = z.infer<typeof ReviewAssessment>;

/** RV-15: one file's diff against the base, as `git diff --raw` identifies it: "<oldMode> <newMode> <oldSha> <newSha>". */
export const ReviewFingerprint = z.string().regex(/^[0-7]{6} [0-7]{6} [0-9a-f]{40,64} [0-9a-f]{40,64}$/);
/** RV-15: not reviewed, reviewed as it is now, or changed since it was reviewed. */
export const ReviewState = z.enum(['unreviewed', 'reviewed', 'changed']);
export type ReviewState = z.infer<typeof ReviewState>;
/** RV-15: the review state of every file in a session's change set (all turns). */
export const ReviewProgress = z.object({
  files: z.array(z.object({ path: z.string(), fingerprint: ReviewFingerprint, state: ReviewState, markedAt: z.string().nullable() })),
  reviewed: z.number().int(),
  total: z.number().int(),
});
export type ReviewProgress = z.infer<typeof ReviewProgress>;

/** CO-05 and CO-08: what ADE does to a session's work item. Shortcut moves name workflow state ids. Off by default. */
export const SyncSettings = z.object({
  moveOnStart: z.number().int().nullable(),
  moveOnPullRequest: z.number().int().nullable(),
  moveOnMerge: z.number().int().nullable(),
  /** Post a summary (and the pull request link) to the work item when the session lands or opens a pull request. */
  progressNotes: z.boolean(),
  /** Add "Closes <issue>" to pull requests for GitHub issues, so GitHub closes them on merge. */
  closeIssues: z.boolean(),
});
export type SyncSettings = z.infer<typeof SyncSettings>;

/** CO-06 and CO-07: a session's pull request as GitHub reports it. */
export const PullRequestStatus = z.object({
  url: z.string(),
  number: z.number().int().nullable(),
  state: z.string(),
  reviewDecision: z.string().nullable(),
  checks: z.array(z.object({ name: z.string(), bucket: z.string(), link: z.string(), workflow: z.string() })),
});
export type PullRequestStatus = z.infer<typeof PullRequestStatus>;

/** CO-09: a Shortcut iteration or a GitHub Projects board, with the sessions working on each item. */
export const BoardSettings = z.object({
  source: z.enum(['shortcut', 'github']),
  /** CO-09: the repository chosen first ("owner/name"); the board shows only its items. */
  githubRepo: z.string().max(200).nullable().default(null),
  /** The project's owner and number; both null shows the repository's open issues and pull requests. */
  githubOwner: z.string().max(100).nullable(),
  githubProject: z.number().int().positive().nullable(),
});
export type BoardSettings = z.infer<typeof BoardSettings>;

export const Board = z.object({
  title: z.string(),
  columns: z.array(
    z.object({
      name: z.string(),
      items: z.array(
        z.object({
          ref: z.string(),
          title: z.string(),
          url: z.string().nullable(),
          sessions: z.array(z.object({ id: z.string(), title: z.string(), state: z.string() })),
        }),
      ),
    }),
  ),
});
export type Board = z.infer<typeof Board>;

/**
 * CO-14: what ADE can see of the user's GitHub and Shortcut set-up, so an empty work item screen can say what
 * is missing. Read locally from `gh` and `git config`; nothing is sent anywhere.
 */
export const ConnectionStatus = z.object({
  github: z.object({
    cli: z.object({ installed: z.boolean(), version: z.string().nullable() }),
    /** The account `gh` (or a stored token) signs in as; null when it is not signed in. */
    account: z.object({ login: z.string(), id: z.number().int().nullable(), name: z.string().nullable(), email: z.string().nullable() }).nullable(),
    tokenStored: z.boolean(),
    /** Why the account could not be read, as `gh` put it. */
    problem: z.string().nullable(),
  }),
  shortcut: z.object({ tokenStored: z.boolean() }),
  /** The identity Git commits with, from the open repository's config (or the global one). */
  git: z.object({ installed: z.boolean(), name: z.string().nullable(), email: z.string().nullable() }),
});
export type ConnectionStatus = z.infer<typeof ConnectionStatus>;

/** SM-11: one command from a terminal, a run or an agent. */
export const HistoryEntry = z.object({
  command: z.string(),
  cwd: z.string().nullable(),
  /** `powershell` and `bash`: the shell's own saved history file (PSReadLine's HistorySavePath, `$HISTFILE`). */
  source: z.enum(['terminal', 'run', 'agent', 'powershell', 'bash']),
  sessionId: z.string().nullable(),
  exitCode: z.number().int().nullable(),
  at: z.string(),
});
export type HistoryEntry = z.infer<typeof HistoryEntry>;

/** SM-18: one problem ADE recognised in a finished command block (an error, a warning or a failed test). */
export const ProblemTool = z.enum(['tsc', 'eslint', 'cc', 'msbuild', 'rustc', 'python', 'pytest', 'jstest', 'gotest']);
export type ProblemTool = z.infer<typeof ProblemTool>;
export const Problem = z.object({
  tool: ProblemTool,
  severity: z.enum(['error', 'warning', 'failure']),
  /** Relative to the worktree root with `/` when `inside`; otherwise the path as the tool printed it. */
  path: z.string().max(1024).nullable(),
  inside: z.boolean(),
  line: z.number().int().positive().nullable(),
  column: z.number().int().positive().nullable(),
  code: z.string().max(200).nullable(),
  message: z.string().max(500),
  /** Tool, path and code (or the normalised message); never the line, so a moved problem keeps its identity. */
  fingerprint: z.string().max(1500),
});
export type Problem = z.infer<typeof Problem>;

/** SM-18: the problems of one run of a command in one scope (a session worktree, or the checkout when null). */
export const ProblemSnapshot = z.object({
  commandKey: z.string().max(500),
  sessionId: z.string().nullable(),
  exitCode: z.number().int().nullable(),
  turnCount: z.number().int().nullable(),
  cut: z.boolean(),
  at: z.string(),
  problems: z.array(Problem).max(500),
});
export type ProblemSnapshot = z.infer<typeof ProblemSnapshot>;

/** TM-01: the longest name the user can give a terminal tab. */
export const TERMINAL_NAME_MAX = 60;
/** TM-01: a name the user gave a terminal; null goes back to the name ADE gives it. */
export const TerminalName = z.string().trim().min(1).max(TERMINAL_NAME_MAX);

/** SM-13: the terminals of a workspace with their scrollback, restored on request. */
export const TerminalLayout = z.object({
  terminals: z
    .array(
      z.object({
        kind: z.enum(['smart', 'plain']),
        shell: z.string().max(40).nullable(),
        cwd: AbsPath,
        sessionId: z.string().nullable(),
        title: z.string().max(200),
        scrollback: z.string().max(200_000),
        /** SM-22: Telegram alerts for this terminal; left out (older layouts) means on. */
        telegram: z.boolean().optional(),
        /** TM-01: the name the user gave the terminal; left out when it has none. */
        name: TerminalName.optional(),
      }),
    )
    .max(12),
  activeIndex: z.number().int().min(-1),
  savedAt: z.string(),
});
export type TerminalLayout = z.infer<typeof TerminalLayout>;

/** CR-11: a named set of variables for runs. Secret values live in the OS credential store, never here. */
export const EnvSet = z.object({
  id: Id,
  name: z.string().trim().min(1).max(100),
  vars: z
    .array(
      z.object({
        name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'use letters, digits and underscores').max(100),
        /** Plain value; empty for secrets. */
        value: z.string().max(10_000),
        secret: z.boolean(),
      }),
    )
    .max(100),
});
export type EnvSet = z.infer<typeof EnvSet>;

export const ScratchLanguage = z.enum(['javascript', 'typescript', 'python', 'csharp']);
export type ScratchLanguage = z.infer<typeof ScratchLanguage>;

/** ED-04: which instruction files each agent reads in a repository, and where they disagree. */
export const InstructionStatus = z.object({
  agents: z.array(
    z.object({
      agentId: AgentId,
      files: z.array(z.object({ path: z.string(), scope: z.enum(['project', 'user', 'nested']), note: z.string().nullable() })),
    }),
  ),
  problems: z.array(z.string()),
});
export type InstructionStatus = z.infer<typeof InstructionStatus>;

/** HI-06: sessions whose conversation matches a search, with snippets. */
export const SessionSearchResult = z.object({
  sessionId: z.string(),
  title: z.string(),
  agentId: AgentId,
  state: z.string(),
  matches: z.array(z.object({ kind: z.enum(['you', 'agent', 'tool', 'notice']), snippet: z.string(), at: z.string() })),
});
export type SessionSearchResult = z.infer<typeof SessionSearchResult>;

/** ED-03: a diagnostic from a language server, zero-based like LSP. */
export const LspDiagnostic = z.object({
  line: z.number().int(),
  character: z.number().int(),
  endLine: z.number().int(),
  endCharacter: z.number().int(),
  severity: z.enum(['error', 'warning', 'info', 'hint']),
  message: z.string(),
  source: z.string().nullable(),
});
export type LspDiagnostic = z.infer<typeof LspDiagnostic>;

const LspPosition = z.object({ path: AbsPath, line: z.number().int().min(0), character: z.number().int().min(0) });

/** TM-07: a named command for this workspace's terminals. */
export const SavedCommand = z.object({
  id: Id,
  name: z.string().trim().min(1).max(100),
  command: z.string().trim().min(1).max(2000),
});
export type SavedCommand = z.infer<typeof SavedCommand>;

/** AP-06: a workspace rule that answers matching permission requests without asking. */
export const PermissionRule = z.object({
  id: Id,
  decision: z.enum(['allow', 'deny']),
  /** The request's tool kind, or any. */
  kind: z.union([ToolKind, z.literal('any')]),
  /** Matched against the request title and command, ignoring case. `*` matches anything. */
  pattern: z.string().trim().min(1).max(500),
});
export type PermissionRule = z.infer<typeof PermissionRule>;

/** AP-09: what kind of command a shape is. `never` is not offered as an allow rule. */
export const RuleRisk = z.enum(['read', 'project', 'exact', 'never']);
export type RuleRisk = z.infer<typeof RuleRisk>;
export const RuleCaveat = z.enum(['repo-script', 'not-a-sandbox']);
export type RuleCaveat = z.infer<typeof RuleCaveat>;
export const RuleExample = z.object({ text: z.string().max(300), count: z.number().int().positive() });
export type RuleExample = z.infer<typeof RuleExample>;
export const RuleConflict = z.object({
  text: z.string().max(300),
  ts: z.string(),
  sessionTitle: z.string().max(200),
  decided: z.enum(['allowed', 'rejected']),
});
export type RuleConflict = z.infer<typeof RuleConflict>;
/** AP-09: a rule replayed over the requests the user decided by hand in this repository. */
export const RuleRehearsal = z.object({
  /** Requests the user answered by hand, in the history window. */
  considered: z.number().int().nonnegative(),
  /** Of those, the ones this rule would have answered. */
  wouldAnswer: z.number().int().nonnegative(),
  agree: z.number().int().nonnegative(),
  conflict: z.number().int().nonnegative(),
  conflicts: z.array(RuleConflict).max(5),
  covers: z.array(RuleExample).max(10),
  moreCovers: z.number().int().nonnegative(),
  /** The text matches, but the chain rule keeps asking. */
  heldBack: z.number().int().nonnegative(),
  /** Agent ids among the answered requests. */
  agents: z.array(z.string()).max(10),
});
export type RuleRehearsal = z.infer<typeof RuleRehearsal>;
export const RuleSuggestion = z.object({
  /** `<decision>:<shape key>`. */
  key: z.string().max(200),
  decision: z.enum(['allow', 'deny']),
  kind: z.literal('execute'),
  /** Recommended: the narrowest pattern that covers the evidence. */
  pattern: z.string().max(500),
  /** `<stem> *` when `pattern` is exact and the risk allows it. */
  wider: z.string().max(500).nullable(),
  risk: RuleRisk,
  caveats: z.array(RuleCaveat).max(4),
  evidence: z.object({
    allowed: z.number().int().nonnegative(),
    rejected: z.number().int().nonnegative(),
    sessions: z.number().int().nonnegative(),
    agents: z.array(z.string()).max(10),
    lastTs: z.string(),
    lastRequestId: z.string(),
  }),
  rehearsal: RuleRehearsal,
});
export type RuleSuggestion = z.infer<typeof RuleSuggestion>;
export const RuleUsage = z.object({
  ruleId: Id,
  answered: z.number().int().nonnegative(),
  lastTs: z.string().nullable(),
  /** The rule is at least 30 days old and has not answered in 30 days. */
  unused: z.boolean(),
  /** Commands it answered that the user never approved by hand. */
  unseen: z.array(RuleExample).max(10),
  rehearsal: RuleRehearsal,
});
export type RuleUsage = z.infer<typeof RuleUsage>;
/** Stored under the settings key `ruleAdvice`; read with `RuleAdviceSettings.parse(value ?? {})`. */
export const RuleAdviceSettings = z.object({
  enabled: z.boolean().default(true),
  threshold: z.number().int().min(2).max(20).default(3),
});
export type RuleAdviceSettings = z.infer<typeof RuleAdviceSettings>;
export const RuleAdvice = z.object({
  suggestions: z.array(RuleSuggestion).max(10),
  usage: z.array(RuleUsage).max(200),
  requests: z.number().int().nonnegative(),
});
export type RuleAdvice = z.infer<typeof RuleAdvice>;

export const SessionDetail = z.object({
  session: Session,
  turns: z.array(Turn),
  events: z.array(SessionEvent),
  queued: z.array(z.object({ id: z.string(), content: z.array(PromptBlock) })),
  /** SR-02, PL-02: why the queue is not sent by itself: the user cancelled the turn, or no agent slot is free. */
  queueHeld: z.enum(['cancelled', 'failed', 'slot']).nullable(),
  /** WA-14: since when ADE is connecting to the session's agent, or null when it is not. */
  connecting: z.string().nullable(),
});
export type SessionDetail = z.infer<typeof SessionDetail>;
/** A session's turns and queue, without its events (refreshed at every turn boundary). */
export const SessionBrief = SessionDetail.omit({ events: true });
export type SessionBrief = z.infer<typeof SessionBrief>;
/**
 * WA-01: a conversation to show, folded in the host (`OpenedSession` in session-core): `view` holds every timeline item,
 * the older ones without their heavy part. Passed on as the host built it.
 */
export const OpenedDetail = SessionBrief.extend({ opened: z.custom<unknown>((v) => typeof v === 'object' && v !== null) });

export const DiffText = z.object({ path: z.string(), oldText: z.string(), newText: z.string(), binary: z.boolean() });
export type DiffText = z.infer<typeof DiffText>;

/** RV-17: where a changed line came from. `unreported`: a turn changed it but no reported edit explains it. */
export const TraceKind = z.enum(['agent', 'user', 'unreported', 'unknown']);
export type TraceKind = z.infer<typeof TraceKind>;
export const TraceLine = z.object({
  /** 1-based; on the new side in the file now, on the old side in the base version. */
  line: z.number().int().positive(),
  side: z.enum(['new', 'old']),
  turnIndex: z.number().int().nonnegative().nullable(),
  toolCallId: z.string().nullable(),
  kind: TraceKind,
});
export type TraceLine = z.infer<typeof TraceLine>;
export const TraceFile = z.object({ path: z.string(), binary: z.boolean(), lines: z.array(TraceLine).max(200_000) });
export type TraceFile = z.infer<typeof TraceFile>;
export const TraceDetail = z.object({
  turnIndex: z.number().int().nonnegative(),
  startedAt: z.string().nullable(),
  prompt: z.string().nullable(),
  toolCall: z.object({ toolCallId: z.string(), title: z.string(), kind: ToolKind, status: z.enum(['pending', 'in_progress', 'completed', 'failed']) }).nullable(),
  preceding: z.object({ kind: z.enum(['message', 'thought']), text: z.string() }).nullable(),
  permissions: z.array(z.object({ title: z.string(), decision: z.string(), decidedBy: z.string(), forToolCall: z.boolean() })).max(10),
  commands: z.array(z.string()).max(20),
});
export type TraceDetail = z.infer<typeof TraceDetail>;
export const PromptGroup = z.object({
  kind: z.enum(['turn', 'unreported', 'user', 'unknown']),
  turnIndex: z.number().int().nonnegative().nullable(),
  prompt: z.string().nullable(),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  hunks: z.array(
    z.object({ path: z.string(), line: z.number().int().nonnegative(), side: z.enum(['new', 'old']), additions: z.number().int().nonnegative(), deletions: z.number().int().nonnegative() }),
  ),
});
export type PromptGroup = z.infer<typeof PromptGroup>;
export const ChangesByPrompt = z.object({
  groups: z.array(PromptGroup),
  /** Binary files: changed, but they have no lines to trace. */
  binary: z.array(z.string()),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
});
export type ChangesByPrompt = z.infer<typeof ChangesByPrompt>;

/** HI-21: a session's digest in both formats, already redacted, with what was redacted and a file name for each. */
export const SessionDigest = z.object({
  html: z.string(),
  markdown: z.string(),
  htmlName: z.string().max(200),
  markdownName: z.string().max(200),
  redacted: z.object({ secrets: z.number().int().nonnegative(), paths: z.number().int().nonnegative() }),
});
export type SessionDigest = z.infer<typeof SessionDigest>;

export const ProtocolMessage = z.object({
  ts: z.string(),
  direction: z.enum(['in', 'out']),
  body: z.string(),
});
export type ProtocolMessage = z.infer<typeof ProtocolMessage>;

export const WorkflowSummary = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  source: z.enum(['template', 'repository']),
  path: z.string().nullable(),
  /** WF-10: how the workflow is meant to start. */
  trigger: z.enum(['manual', 'work-item', 'failed-check', 'ready-session', 'terminal-command']),
  /** Agents its steps name, so a picker can offer stand-ins for agents that are not ready (WF-09). */
  agents: z.array(AgentId),
  nodes: z.array(z.object({ id: z.string(), type: z.string(), title: z.string(), detail: z.string() })),
  /** WF-17: `cycle` marks the edge that closes a cycle; `maxRounds` is then how often the run may go round it. */
  edges: z.array(z.object({ from: z.string(), to: z.string(), when: z.enum(['pass', 'fail']).nullable(), cycle: z.boolean().default(false), maxRounds: z.number().int().nullable().default(null) })),
  problems: z.array(z.object({ level: z.enum(['error', 'warning']), message: z.string(), nodeId: z.string().nullable() })),
});
export type WorkflowSummary = z.infer<typeof WorkflowSummary>;

export const WorkflowRunStatus = z.enum(['running', 'waiting-gate', 'paused', 'succeeded', 'failed', 'cancelled']);
export type WorkflowRunStatus = z.infer<typeof WorkflowRunStatus>;

/** WF-06: one workflow run as the run view shows it. */
export const WorkflowRunView = z.object({
  id: z.string(),
  workspaceId: z.string(),
  workflowId: z.string(),
  workflowName: z.string(),
  status: WorkflowRunStatus,
  current: z.string().nullable(),
  /** WF-16: every step running or waiting at a gate (parallel branches). */
  active: z.array(z.string()).default([]),
  /** WF-17: rounds used per cycle, keyed by the index of the edge that closes it. */
  rounds: z.record(z.string(), z.number()).default({}),
  pauseReason: z.string().nullable(),
  nodes: z.array(
    z.object({
      id: z.string(),
      type: z.string(),
      title: z.string(),
      detail: z.string(),
      status: z.enum(['pending', 'running', 'passed', 'failed', 'waiting', 'skipped', 'stopped']),
      attempts: z.number(),
      sessionId: z.string().nullable(),
      startedAt: z.number().nullable(),
      endedAt: z.number().nullable(),
      summary: z.string(),
    }),
  ),
  edges: WorkflowSummary.shape.edges,
  used: z.object({ turns: z.number(), minutes: z.number(), loops: z.number(), costUsd: z.number() }),
  budgets: z.object({ minutes: z.number().optional(), turns: z.number().optional(), loops: z.number().optional(), costUsd: z.number().optional() }),
  log: z.array(z.string()),
  createdAt: z.string(),
});
export type WorkflowRunView = z.infer<typeof WorkflowRunView>;

export const HandOffSample = z.object({ summary: z.string().max(200_000).default(''), diff: z.string().max(400_000).default(''), checkOutput: z.string().max(200_000).default('') });

export const StartWorkflowInput = z.object({
  workspaceId: Id,
  workflowId: z.string().min(1).max(300),
  workItem: z.record(z.string(), z.string().max(20_000)).default({}),
  /** WF-09: run a node written for one agent with another, for example when that agent is not installed. */
  agentOverrides: z.partialRecord(AgentId, AgentId).default({}),
  /** Seeds the first step's hand-off, for example a failed command's output as `{{checkOutput}}`. */
  handOff: HandOffSample.partial().optional(),
});
export type StartWorkflowInput = z.input<typeof StartWorkflowInput>;

export const WorkflowDetail = z.object({ summary: WorkflowSummary, yaml: z.string(), definition: z.unknown() });
export type WorkflowDetail = z.infer<typeof WorkflowDetail>;



/** SK-02: one skill as the library shows it. */
export const Skill = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  /** repository: `.ade/skills`; personal: ADE's own library; installed: an agent's own skills folder. */
  location: z.enum(['repository', 'personal', 'installed']),
  /** For installed skills, the agent folder it was found in. */
  agentFolder: z.string().nullable(),
  path: z.string(),
  /** SK-05: agents whose user skills folder holds a copy ADE synced. */
  syncedTo: z.array(z.enum(['claude-code', 'codex', 'opencode', 'gemini'])),
  /** SK-02: for installed skills, the agent CLIs that load it from where it was found. */
  readBy: z.array(z.enum(['claude-code', 'codex', 'opencode', 'gemini'])).default([]),
  problems: z.array(z.string()),
  /** HI-15: who made it, from the `owner` and `owner-machine` metadata an export stamps; null when unknown. */
  owner: SkillOwner.nullable(),
});
export type Skill = z.infer<typeof Skill>;

/** Requests served by the host utility process. */
export const hostApi = defineApi({
  'app.ping': method(z.object({}), z.object({ pid: z.number(), startedAt: z.string() })),

  'workspace.list': method(z.object({}), z.array(Workspace)),
  // ST-13: any folder as a workspace, and new folders, here or on a remote computer.
  'folder.look': method(folderRequests.look, FolderLook),
  'folder.check': method(folderRequests.check, NewFolderCheck),
  'folder.create': method(folderRequests.create, Workspace),
  'folder.makeRepository': method(folderRequests.makeRepository, Workspace),
  'workspace.open': method(z.object({ path: AbsPath }), Workspace),
  /** HI-19: points a workspace whose folder was moved at its new place. Its sessions keep working. */
  'workspace.relocate': method(z.object({ workspaceId: Id, path: AbsPath }), Workspace),
  /** HI-19: takes a workspace off the list. Nothing on disk changes; opening the folder again brings it back. */
  'workspace.remove': method(z.object({ workspaceId: Id }), Ok),
  'workspace.setupFile': method(z.object({ workspaceId: Id }), z.object({ exists: z.boolean(), content: z.string() })),

  'settings.get': method(z.object({ key: z.string().min(1).max(100) }), z.object({ value: z.unknown() })),
  'settings.set': method(z.object({ key: z.string().min(1).max(100), value: z.unknown() }), Ok),

  /** With a remote workspace (HI-17): the agents on its machine. Rejects, in words, when that is not connected. */
  'agents.status': method(z.object({ refresh: z.boolean().default(false), workspaceId: z.string().optional() }), z.array(AgentStatus)),
  'agents.installPlans': method(z.object({}), z.array(AgentInstallPlan)),
  /** Starts the install and returns at once; progress arrives on the `agents.install` topic. */
  'agents.install': method(z.object({ agentId: AgentId }), AgentInstallState),
  'agents.installStates': method(z.object({}), z.array(AgentInstallState)),
  'containment.status': method(z.object({ refresh: z.boolean().default(false) }), ContainmentStatus),
  'commands.list': method(z.object({ workspaceId: Id }), z.array(SavedCommand)),
  'commands.save': method(z.object({ workspaceId: Id, commands: z.array(SavedCommand).max(100) }), Ok),
  'rules.list': method(z.object({ workspaceId: Id }), z.array(PermissionRule)),
  'rules.save': method(z.object({ workspaceId: Id, rules: z.array(PermissionRule).max(200) }), Ok),
  /** AP-09: rule suggestions from the user's decisions, and each rule's usage and rehearsal. */
  'rules.advice': method(z.object({ workspaceId: Id }), RuleAdvice),
  'rules.rehearse': method(z.object({ workspaceId: Id, rule: PermissionRule }), RuleRehearsal),
  'rules.adopt': method(z.object({ workspaceId: Id, key: z.string().min(1).max(200), rule: PermissionRule }), Ok),
  'rules.dismissSuggestion': method(z.object({ workspaceId: Id, key: z.string().min(1).max(200), forever: z.boolean() }), Ok),
  /** ED-05: lessons in the user's own words, delivered to every agent; suggestions from repeated corrections. */
  /** The lessons for all workspaces, then the workspace's own (`workspaceId` null: no workspace is open). `save` takes the same list. */
  'lessons.list': method(z.object({ workspaceId: Id.nullable() }), z.array(Lesson)),
  'lessons.save': method(z.object({ workspaceId: Id.nullable(), lessons: z.array(Lesson).max(100) }), Ok),
  'lessons.advice': method(z.object({ workspaceId: Id }), LessonAdvice),
  /** `key` is a suggestion's key, or "manual" for a lesson added without evidence. */
  'lessons.adopt': method(z.object({ workspaceId: Id.nullable(), key: z.string().min(1).max(200), lesson: LessonDraft }), Lesson),
  'lessons.dismiss': method(z.object({ workspaceId: Id, key: z.string().min(1).max(200), forever: z.boolean() }), Ok),
  'lessons.rehearse': method(z.object({ workspaceId: Id, pattern: z.string().trim().min(1).max(500) }), LessonRehearsal),
  /** Writes the marked block into AGENTS.md (and CLAUDE.md when asked) in the checkout, as an uncommitted change. */
  'lessons.writeFiles': method(z.object({ workspaceId: Id, alsoClaude: z.boolean().default(false) }), LessonFiles),

  'sessions.list': method(z.object({ workspaceId: Id }), z.array(Session)),
  'sessions.get': method(z.object({ sessionId: Id }), SessionDetail),
  'sessions.brief': method(z.object({ sessionId: Id }), SessionBrief),
  /** WA-01: a conversation with its newest part whole; `sessions.items` brings older items whole when the timeline nears them. */
  'sessions.open': method(z.object({ sessionId: Id }), OpenedDetail),
  'sessions.items': method(z.object({ sessionId: Id, keys: z.array(z.string().max(300)).max(400) }), z.array(z.custom<unknown>((v) => typeof v === 'object' && v !== null))),
  /** WA-16: the newest stored lines of the workspace's activity stream (the backfill when the stream opens). */
  'observe.recent': method(z.object({ workspaceId: Id }), StreamRecent),
  'sessions.create': method(
    CreateSessionInput.refine((i) => i.prompt.length > 0 || !!i.continueFrom, { message: 'A first message is needed', path: ['prompt'] }),
    Session,
  ),
  /** HI-13: deletes ended (landed or discarded) sessions and their stored history; all ended ones without ids. */
  'sessions.deleteEnded': method(z.object({ workspaceId: Id, sessionIds: z.array(Id).min(1).max(500).optional() }), z.object({ deleted: z.array(Id) })),
  /** SR-10: conversations started in the agents' own CLIs in this repository, newest first, that ADE can continue. */
  'sessions.cliList': method(
    z.object({ workspaceId: Id }),
    z.object({ sessions: z.array(CliSession), problems: z.array(z.object({ agentId: AgentId, message: z.string() })) }),
  ),
  'sessions.prompt': method(z.object({ sessionId: Id, content: z.array(PromptBlock).min(1), origin: MessageOrigin.optional() }), Ok),
  /**
   * GN-01: sends a prompt through a reasoning method. `io` behaves like `sessions.prompt`; the others reason in the
   * background (progress arrives as `reasoning.*` events) and then send the result. `reasoning` is true when that
   * background run started.
   */
  'sessions.promptReasoned': method(
    z.object({ sessionId: Id, content: z.array(PromptBlock).min(1), settings: ReasoningSettings }),
    z.object({ reasoning: z.boolean() }),
  ),
  'sessions.queue': method(z.object({ sessionId: Id, content: z.array(PromptBlock).min(1), origin: MessageOrigin.optional() }), z.object({ id: z.string() })),
  'sessions.unqueue': method(z.object({ sessionId: Id, id: Id }), Ok),
  /** Replaces a queued message. It must still say something: blank text with no attachment is refused. */
  'sessions.editQueued': method(
    z.object({
      sessionId: Id,
      id: Id,
      content: z
        .array(PromptBlock)
        .min(1)
        .refine((blocks) => blocks.some((b) => b.type !== 'text' || b.text.trim().length > 0), 'A queued message cannot be empty'),
    }),
    Ok,
  ),
  /** SR-02: sends a queue that is held, or was left over, from its first message on. */
  'sessions.sendQueued': method(z.object({ sessionId: Id }), Ok),
  'sessions.cancel': method(z.object({ sessionId: Id }), Ok),
  /** WA-10: "Not a loop": no more loop warnings in the session's current turn. */
  'sessions.dismissLoop': method(z.object({ sessionId: Id }), Ok),
  /** RV-16: "Mark as checked": closes every open item of that turn's receipt. */
  'sessions.acknowledgeReceipt': method(z.object({ sessionId: Id, turnId: z.string().min(1).max(200) }), Ok),
  /** TM-04: stops a command the agent is running through ADE. `killed` is false when it had already ended. */
  'sessions.killCommand': method(z.object({ sessionId: Id, terminalId: z.string().min(1).max(200) }), z.object({ killed: z.boolean() })),
  'sessions.interrupt': method(z.object({ sessionId: Id, content: z.array(PromptBlock).min(1) }), Ok),
  /** AP-10: answers the agent's questions, or skips them (`answers` empty). */
  'sessions.answerQuestion': method(z.object({ sessionId: Id, requestId: z.string().min(1).max(200), answers: QuestionAnswers, skip: z.boolean().default(false) }), Ok),
  /** AP-11: Auto Answers for a session: questions are answered with the recommended option and the turn goes on. */
  'sessions.setAutoAnswers': method(z.object({ sessionId: Id, enabled: z.boolean() }), Ok),
  'sessions.answerPermission': method(
    z.object({ sessionId: Id, requestId: Id, optionId: z.string().min(1).max(500).nullable(), note: z.string().max(10_000).optional(), /** CN-12: the user confirmed that this answer gives the agent full access. */ fullAccess: z.boolean().optional() }),
    Ok,
  ),
  /** AP-13: declines a plan with the agent's reject option and one note listing every comment, in document order. */
  'sessions.sendPlanComments': method(SendPlanComments, Ok),
  'sessions.setMode': method(z.object({ sessionId: Id, modeId: z.string().min(1) }), Ok),
  /** WA-19: changes one of the settings the agent offers for the session (model, effort, fast mode...). */
  'sessions.setOption': method(z.object({ sessionId: Id, optionId: z.string().min(1).max(200), value: z.union([z.string().max(500), z.boolean()]) }), Ok),
  /** PL-11: rename a session or change its mark. */
  'sessions.setIdentity': method(SetSessionIdentity, Session),
  /** ST-12: `repo` 1 to 3 is a linked repository (all turns only); left out, the session's own repository. */
  'sessions.changes': method(z.object({ sessionId: Id, turnIndex: z.number().int().nullable(), repo: LinkedRepoPosition.optional() }), z.array(FileChange)),
  /**
   * WA-12: the sub-agents of Claude Code running as a CLI in a terminal, from the transcripts Claude Code writes for
   * that folder. `cwd` must be an open workspace or a session worktree.
   */
  'subagents.cliTranscript': method(
    z.object({ cwd: AbsPath }),
    z.discriminatedUnion('status', [
      z.object({ status: z.literal('found'), sessionFile: z.string(), updatedAt: z.number(), events: z.array(SessionEvent) }),
      z.object({ status: z.literal('none'), reason: z.string() }),
    ]),
  ),
  /**
   * WA-12: the end of a background task's output file. The host finds the path itself, from what the agent reported
   * for that task (session events, or the Claude Code transcript for `cwd`), and reads it only under the OS temp
   * folder or the worktree. The text is redacted.
   */
  'background.output': method(
    z.discriminatedUnion('source', [
      z.object({ source: z.literal('session'), sessionId: Id, toolCallId: z.string().min(1).max(200) }),
      z.object({ source: z.literal('cli'), cwd: AbsPath, toolCallId: z.string().min(1).max(200) }),
    ]),
    z.discriminatedUnion('status', [
      z.object({ status: z.literal('found'), lines: z.number().int().nonnegative(), tail: z.array(z.string()), size: z.number(), updatedAt: z.number(), truncated: z.boolean() }),
      z.object({ status: z.literal('none'), reason: z.string() }),
    ]),
  ),
  'sessions.diff': method(
    z.object({ sessionId: Id, path: z.string().min(1), turnIndex: z.number().int().nullable(), repo: LinkedRepoPosition.optional() }),
    DiffText,
  ),
  'sessions.undoTurn': method(z.object({ sessionId: Id, turnIndex: z.number().int().nonnegative() }), Ok),
  'sessions.land': method(
    z.object({ sessionId: Id, mode: z.enum(['apply', 'commit']), files: z.array(z.string()).min(1), message: z.string().optional(), /** ST-12: a linked repository (1 to 3); left out, the session's own. */ repo: LinkedRepoPosition.optional() }),
    // RV-22: how an apply went; a three-way apply leaves Git's merged files staged.
    Ok.extend({ how: z.enum(['clean', 'three-way']).nullable().optional() }),
  ),
  'sessions.discard': method(z.object({ sessionId: Id }), z.object({ patchPath: z.string().nullable() })),
  /** ST-12: the session's own and linked repositories, and how the agent was told about the linked folders. */
  'sessions.links': method(LinkedInputs.view, LinkedView),
  /** ST-12: checks every repository that has not landed (clean target, no conflicts) without changing anything. */
  'sessions.landAllCheck': method(LinkedInputs.landAllCheck, LandAllCheck),
  /** ST-12: checks again, then lands every repository in order; only when every check passes. Names what landed. */
  'sessions.landAll': method(LinkedInputs.landAll, LandAllResult),
  /**
   * PL-13: closes a session from any state that has not ended: drops its queued messages, cancels a running turn (or
   * stops the agent), then discards it as RV-08 does (worktree removed, final patch kept 30 days).
   */
  'sessions.close': method(z.object({ sessionId: Id }), z.object({ patchPath: z.string().nullable() })),
  'sessions.protocol': method(z.object({ sessionId: Id }), z.array(ProtocolMessage)),
  /** PL-03: one prompt to two or three agents, each in its own worktree. */
  'sessions.compare': method(
    CreateSessionInput.omit({ agentId: true, inPlace: true, modelId: true, modeId: true }).extend({ agentIds: z.array(AgentId).min(2).max(3), prompt: z.array(PromptBlock).min(1) }),
    z.array(Session),
  ),
  /** SR-07: the same worktree continues with another agent, given the last message and the diff. */
  /** Try again: an interrupted session whose start never finished (setup, worktree, agent start or its timeout) starts again. */
  'sessions.retryStart': method(z.object({ sessionId: Id }), Session),
  /** PL-02: the concurrency cap and the sessions holding a slot now, across every workspace (the cap is global). */
  // The sessions the user is looking at now (shown, window focused): a finished turn there needs no notice.
  'sessions.viewing': method(z.object({ sessionIds: z.array(Id).max(50) }), Ok),
  // WA-14: starts the agent of a session at rest before the message being written is sent. Does nothing when it runs,
  // or when a start needs more than the agent itself (a setup, a free slot, a sign-in).
  'sessions.connect': method(z.object({ sessionId: Id }), Ok),
  'sessions.slots': method(z.object({}), z.object({ cap: z.number().int(), live: z.number().int() })),
  'sessions.handOff': method(z.object({ sessionId: Id, agentId: AgentId, note: z.string().max(10_000).optional() }), Session),
  /** SR-08: stops ADE's agent process so the agent's own UI can resume the conversation. */
  'sessions.baseStatus': method(z.object({ sessionId: Id }), BaseStatus),
  /** RV-11: moves the session onto the checkout's current commit; conflicts stay as markers for the agent. */
  'sessions.rebase': method(z.object({ sessionId: Id, askAgent: z.boolean().default(false) }), BaseStatus),
  /** RV-12: commit the selected files, push the branch and open a pull request with the GitHub CLI. */
  'sessions.pullRequest': method(
    z.object({
      sessionId: Id,
      files: z.array(z.string()).min(1),
      title: z.string().trim().min(1).max(250),
      body: z.string().max(60_000).default(''),
      message: z.string().max(10_000).optional(),
      draft: z.boolean().default(false),
    }),
    z.object({ url: z.string() }),
  ),
  /** RV-13: asks the session's own agent for a commit message (one turn in the timeline). */
  'sessions.draftCommitMessage': method(z.object({ sessionId: Id, hint: z.string().max(2000).optional() }), z.object({ message: z.string() })),
  /** RV-14: another agent pre-reviews the diff read-only and ranks files by risk. */
  'sessions.reviewAssist': method(z.object({ sessionId: Id, agentId: AgentId, focus: z.string().max(2000).optional() }), ReviewAssessment),
  'sessions.reviewAssessment': method(z.object({ sessionId: Id }), ReviewAssessment.nullable()),
  'sessions.reviewProgress': method(z.object({ sessionId: Id }), ReviewProgress),
  'sessions.markReviewed': method(
    z.object({ sessionId: Id, files: z.array(z.object({ path: z.string().min(1).max(4096), fingerprint: ReviewFingerprint })).min(1).max(5000) }),
    ReviewProgress,
  ),
  'sessions.unmarkReviewed': method(z.object({ sessionId: Id, paths: z.array(z.string().min(1).max(4096)).min(1).max(5000) }), ReviewProgress),
  'sessions.diffSinceReviewed': method(z.object({ sessionId: Id, path: z.string().min(1).max(4096) }), DiffText),
  /** RV-17: the turn, tool call and kind of every line the session changed in one file. */
  'sessions.trace': method(z.object({ sessionId: Id, path: z.string().min(1).max(4096) }), TraceFile),
  /** RV-17: the prompt, tool call, preceding agent message, approvals and commands behind a traced line. */
  'sessions.traceDetail': method(z.object({ sessionId: Id, turnIndex: z.number().int().nonnegative(), toolCallId: z.string().max(200).nullable() }), TraceDetail),
  /** RV-17: every hunk of the session grouped by the prompt whose turn wrote it. */
  'sessions.changesByPrompt': method(z.object({ sessionId: Id }), ChangesByPrompt),
  /** HI-21: the session digest to save, built and redacted in the host; nothing is written or sent. */
  'sessions.digest': method(z.object({ sessionId: Id }), SessionDigest),
  'sessions.pullRequestStatus': method(z.object({ sessionId: Id }), PullRequestStatus.nullable()),
  /** RV-12: commits what changed since and pushes it to the open pull request's branch. */
  'sessions.pushUpdate': method(z.object({ sessionId: Id, message: z.string().trim().min(1).max(10_000) }), Ok),
  /** CO-06: the pull request's review comments, as one prompt. */
  'sessions.sendReviewComments': method(z.object({ sessionId: Id }), z.object({ count: z.number().int() })),
  /** CO-07: failing GitHub Actions jobs and their logs, as one prompt. */
  'sessions.sendFailedChecks': method(z.object({ sessionId: Id }), z.object({ count: z.number().int() })),
  'sync.settings': method(z.object({ workspaceId: Id }), SyncSettings),
  'sync.save': method(z.object({ workspaceId: Id, settings: SyncSettings }), Ok),
  'connectors.status': method(z.object({ workspaceId: Id.nullable() }), ConnectionStatus),
  'connectors.shortcutStates': method(z.object({}), z.array(z.object({ id: z.number().int(), name: z.string(), type: z.string() }))),
  'board.settings': method(z.object({ workspaceId: Id }), BoardSettings),
  'board.save': method(z.object({ workspaceId: Id, settings: BoardSettings }), Ok),
  'board.get': method(z.object({ workspaceId: Id }), Board),
  /** CO-09: repositories to pick from: this workspace's own GitHub repository first, then the user's. */
  'board.repositories': method(z.object({ workspaceId: Id }), z.object({ current: z.string().nullable(), repos: z.array(z.string()) })),
  /** CO-09: the GitHub projects linked to a repository. `problem` explains an empty list (for example a missing scope). */
  'board.projects': method(
    z.object({ repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/) }),
    z.object({ projects: z.array(z.object({ owner: z.string(), number: z.number(), title: z.string() })), problem: z.string().nullable() }),
  ),
  /** CO-10: personal MCP servers (YAML, the same shape as `mcpServers` in .ade/workspace.yaml) for every session. */
  'mcp.personal': method(z.object({}), z.object({ yaml: z.string() })),
  'mcp.savePersonal': method(z.object({ yaml: z.string().max(20_000) }), Ok),
  /** CO-13: every server a session in this workspace would receive, with its status. */
  'mcp.list': method(
    z.object({ workspaceId: Id.nullable() }),
    z.object({ servers: z.array(McpServerEntry), workspaceFile: z.object({ path: z.string(), exists: z.boolean(), error: z.string().nullable() }).nullable() }),
  ),
  /** Adds a personal server, or replaces the one called `original`. */
  'mcp.save': method(z.object({ original: McpName.nullable(), server: McpServerConfig }), Ok),
  'mcp.remove': method(z.object({ name: McpName }), Ok),
  'mcp.setEnabled': method(z.object({ workspaceId: Id.nullable(), source: McpSource, name: z.string().min(1).max(64), enabled: z.boolean() }), Ok),
  /** Connects to the server, lists its tools and disconnects. A command runs on this machine for the check. */
  'mcp.check': method(z.object({ workspaceId: Id.nullable(), source: McpSource, name: z.string().min(1).max(64) }), McpCheck),
  'history.record': method(
    z.object({ workspaceId: Id.nullable(), sessionId: Id.nullable(), command: z.string().min(1).max(10_000), cwd: z.string().max(4096).nullable(), exitCode: z.number().int().nullable() }),
    Ok,
  ),
  /**
   * SM-18: stores the problems of a finished block and returns the previous snapshot of the same command in the same
   * scope, read before this one is stored, and (for a session) the checkout's latest. Stores nothing for a command
   * that has no problems and never had any.
   */
  'problems.record': method(
    z.object({
      workspaceId: Id,
      sessionId: Id.nullable(),
      commandKey: z.string().trim().min(1).max(500),
      exitCode: z.number().int().nullable(),
      turnCount: z.number().int().nonnegative().nullable(),
      cut: z.boolean(),
      problems: z.array(Problem).max(500),
    }),
    z.object({ previous: ProblemSnapshot.nullable(), checkout: ProblemSnapshot.nullable() }),
  ),
  'history.search': method(z.object({ workspaceId: Id.optional(), query: z.string().max(500) }), z.array(HistoryEntry)),
  /** HI-13: forgets commands typed in terminals (the given ones, or all). Runs and agent commands go with their run or session. */
  'history.clear': method(z.object({ workspaceId: Id.optional(), commands: z.array(z.string().max(10_000)).min(1).max(500).optional() }), z.object({ deleted: z.number().int() })),
  /** SM-10: an agent drafts one command for a question, read-only; it is never run without the user. */
  'terminal.draftCommand': method(
    z.object({ agentId: AgentId, question: z.string().trim().min(1).max(2000), cwd: AbsPath, shell: z.string().max(40) }),
    z.object({ command: z.string().nullable(), reply: z.string() }),
  ),
  'files.readImage': method(z.object({ path: AbsPath }), z.object({ dataUrl: z.string() })),
  'composer.get': method(z.object({ sessionId: Id }), ComposerState.nullable()),
  'composer.save': method(z.object({ sessionId: Id, state: ComposerState }), Ok),
  /** HI-12: the repository's branches and their commits, newest first in topological order. Read-only. */
  'git.graph': method(z.object({ workspaceId: Id, limit: z.number().int().min(20).max(2000).default(400), remotes: z.boolean().default(false) }), GitGraph),
  'git.commit': method(z.object({ workspaceId: Id, hash: CommitHash }), GitCommitDetail),
  /** One file of a commit, before and after (the first parent's version on the left). */
  'git.commitDiff': method(z.object({ workspaceId: Id, hash: CommitHash, path: z.string().min(1).max(4096), oldPath: z.string().max(4096).nullable() }), DiffText),
  // HI-18: the Git page's actions
  'git.state': method(GitOpsInputs.state, GitState),
  /** CN-13: settings and hooks added to the repository that can run programs; ADE runs no Git until they are answered. */
  'git.untrusted': method(z.object({ workspaceId: Id }), z.array(GitTrustItem)),
  'git.answerUntrusted': method(z.object({ workspaceId: Id, ids: z.array(z.string().max(1000)).min(1).max(1000), how: z.enum(['trust', 'turn-off']) }), z.array(GitTrustItem)),
  'git.run': method(GitOpsInputs.run, GitOpResult),
  'git.cancel': method(GitOpsInputs.cancel, z.object({ cancelled: z.boolean() })),
  'git.undo': method(GitOpsInputs.undo, GitOpResult),
  'git.history': method(GitOpsInputs.history, z.array(GitHistoryEntry)),
  'git.workingDiff': method(GitOpsInputs.workingDiff, GitWorkingDiff),
  'git.forecast': method(GitOpsInputs.forecast, GitForecast),
  'git.rebasePlan': method(GitOpsInputs.rebasePlan, GitRebasePlan),
  'git.reflog': method(GitOpsInputs.reflog, z.array(GitReflogEntry)),
  'git.search': method(GitOpsInputs.search, z.array(GitListedCommit)),
  'git.compare': method(GitOpsInputs.compare, GitComparison),
  'git.rangeDiff': method(GitOpsInputs.rangeDiff, DiffText),
  'git.blame': method(GitOpsInputs.blame, z.array(GitBlameLine)),
  'git.patch': method(GitOpsInputs.patch, z.object({ patch: z.string() })),
  'telegram.status': method(z.object({}), TelegramStatus),
  'telegram.setEnabled': method(z.object({ enabled: z.boolean() }), TelegramStatus),
  /** Sends a test message to every signed-in chat. */
  'telegram.test': method(z.object({}), z.object({ sent: z.number().int() })),
  /** SM-22: an agent CLI in a smart terminal finished; sent to every signed-in chat. Nothing is sent while Telegram is off. */
  'telegram.terminalAlert': method(TerminalAlert, z.object({ sent: z.number().int() })),
  'promptBoard.get': method(z.object({ workspaceId: Id }), PromptBoxes),
  'promptBoard.save': method(z.object({ workspaceId: Id, boxes: PromptBoxes }), Ok),
  'layout.get': method(z.object({ workspaceId: Id }), TerminalLayout.nullable()),
  'layout.save': method(z.object({ workspaceId: Id, layout: TerminalLayout }), Ok),
  /** CR-07: writes a snippet into a fresh scratch folder and says how to run it (and whether that is sandboxed). */
  'scratch.prepare': method(
    z.object({ language: ScratchLanguage, code: z.string().max(200_000) }),
    z.object({ dir: z.string(), file: z.string(), command: z.array(z.string()), env: z.record(z.string(), z.string()), sandboxed: z.boolean(), note: z.string().nullable() }),
  ),
  /** CR-05: a selection saved as a file next to nothing, so it can run with the file's interpreter. */
  'scratch.write': method(z.object({ extension: z.string().regex(/^[a-z0-9]{1,8}$/), content: z.string().max(200_000) }), z.object({ path: z.string() })),
  'envSets.list': method(z.object({ workspaceId: Id }), z.array(EnvSet)),
  'envSets.save': method(z.object({ workspaceId: Id, sets: z.array(EnvSet).max(50) }), Ok),
  'instructions.status': method(z.object({ workspaceId: Id }), InstructionStatus),
  'history.sessions': method(z.object({ workspaceId: Id.optional(), query: z.string().trim().min(2).max(500) }), z.array(SessionSearchResult)),
  /** HI-07: the audit log as JSON with secrets and local paths redacted. */
  'audit.export': method(z.object({ workspaceId: Id }), z.object({ fileName: z.string(), content: z.string() })),
  'lsp.open': method(z.object({ path: AbsPath, text: z.string().max(5_000_000) }), z.object({ server: z.string().nullable(), reason: z.string().nullable() })),
  'lsp.change': method(z.object({ path: AbsPath, text: z.string().max(5_000_000) }), Ok),
  'lsp.close': method(z.object({ path: AbsPath }), Ok),
  'lsp.diagnostics': method(z.object({ path: AbsPath }), z.array(LspDiagnostic)),
  'lsp.hover': method(LspPosition, z.object({ contents: z.string() }).nullable()),
  'lsp.definition': method(LspPosition, z.array(z.object({ path: z.string(), line: z.number().int(), character: z.number().int() }))),
  /** HI-08: a screenshot the agent took of the preview, for the timeline. */
  'screenshots.read': method(z.object({ file: z.string().regex(/^[\w-]+\.png$/) }), z.object({ dataUrl: z.string() })),
  'checks.settings': method(z.object({ workspaceId: Id }), CheckSettings),
  'checks.saveSettings': method(z.object({ workspaceId: Id, settings: CheckSettings }), Ok),
  'checks.run': method(z.object({ sessionId: Id }), z.array(CheckResult)),
  'checks.results': method(z.object({ sessionId: Id }), z.array(CheckResult)),
  /** PL-04: live sessions in a workspace that changed the same files. */
  'sessions.overlaps': method(
    z.object({ workspaceId: Id }),
    z.array(z.object({ sessionId: z.string(), otherSessionId: z.string(), files: z.array(z.string()) })),
  ),
  /** SM-23: ADE's agent stops so the CLI can go on in a terminal; `env` is what that terminal must run with. */
  'sessions.detach': method(z.object({ sessionId: Id }), z.object({ agentSessionId: z.string().nullable(), env: z.record(z.string(), z.string()) })),
  /** SM-23: the conversation of the agent CLI that runs, or ran, in a terminal goes on in a session. */
  'sessions.fromTerminal': method(HeldInTerminal, z.object({ session: Session, created: z.boolean() })),
  /** SM-23: fails with the reason when that cannot work; asked before the CLI is closed. */
  'sessions.checkFromTerminal': method(HeldInTerminal, Ok),

  'inbox.list': method(z.object({}), z.array(NeedsYouItem)),
  /** AP-12: dismisses every Needs you item that does not wait for an answer; returns how many went. */
  'inbox.dismissAll': method(z.object({}), z.object({ dismissed: z.number().int() })),
  /** AP-08: squash and merge one of the user's reviewed pull requests (only from its button in Needs you). */
  'github.squashMerge': method(z.object({ url: z.string().url().max(500) }), Ok),
  /** AP-07, AP-08: dismiss a pull request in Needs you: a reviewed one until it is reviewed again, a review request while it stands. */
  'github.dismissReview': method(z.object({ url: z.string().url().max(500) }), Ok),
  /** AP-14: a pull request waiting for the user's review, with the open workspaces that hold its repository. */
  'github.reviewPull': method(z.object({ url: z.string().url().max(500) }), ReviewPull),
  /** AP-14: fetches the pull request's commits into a workspace; `baseRef` is what its review session starts from. */
  'github.prepareReview': method(
    z.object({ url: z.string().url().max(500), workspaceId: Id, headSha: CommitSha, base: z.string().min(1).max(300) }),
    z.object({ baseRef: CommitSha }),
  ),
  /** CO-17: the watched items, with their state, session and what waits for the user. */
  'sentinel.view': method(z.object({}), SentinelView),
  'sentinel.repos': method(z.object({}), z.array(SentinelRepo)),
  'sentinel.projects': method(z.object({}), z.array(SentinelProject)),
  'sentinel.items': method(SentinelListInput, z.array(SentinelItem)),
  /** CO-17: a pull request or issue by its address, for the Watch button in Needs you. */
  'sentinel.lookup': method(z.object({ url: z.string().url().max(500) }), SentinelItem),
  'sentinel.homes': method(z.object({ repo: z.string().max(200).nullable() }), SentinelHomes),
  'sentinel.watch': method(z.object({ item: SentinelItem, workspaceId: Id }), SentinelWatch),
  /** CO-17: stops watching. The item's session finishes its task and ends; `now` ends it at once, its changes kept as a patch. */
  'sentinel.unwatch': method(z.object({ id: Id, now: z.boolean().optional() }), z.object({ stopping: z.boolean() })),
  'sentinel.poll': method(z.object({ id: Id.optional() }), SentinelView),
  /** CO-17: hands the changes that waited for the user to the item's session, or drops them. */
  'sentinel.held': method(z.object({ id: Id, action: z.enum(['handle', 'dismiss']) }), Ok),
  /** CO-17: commits the session's work and pushes it to the pull request's branch, never forced; only from its button. */
  'sentinel.push': method(z.object({ id: Id, message: z.string().trim().min(1).max(5000) }), z.object({ committed: z.boolean(), sha: z.string() })),
  'sentinel.activity': method(SentinelActivityQuery, SentinelActivityPage),
  // AP-15: the notifications drawer.
  'notices.list': method(z.object({}), z.array(Notice)),
  'notices.delete': method(z.object({ ids: z.union([z.array(z.number().int()).max(1000), z.literal('all')]) }), Ok),
  'notices.seen': method(z.object({ ids: z.union([z.array(z.number().int()).max(1000), z.literal('all')]) }), Ok),
  /** AP-17: attention windows: what is held and when it is delivered; `attention.deliver` delivers it now. */
  'attention.status': method(z.object({}), AttentionStatus),
  'attention.deliver': method(z.object({}), AttentionStatus),
  /** AP-07: whether the GitHub CLI is ready and what the pull request check uses; `recheck` runs a round first. */
  'github.watchStatus': method(z.object({ recheck: z.boolean().optional() }), GitHubWatchStatus),

  'files.list': method(z.object({ root: AbsPath }), z.array(FileEntry)),
  /** ST-03: what `@` and Attach file offer for a session, and one of those files made ready to send. */
  'files.attachable': method(z.object({ sessionId: Id, scope: AttachScope }), AttachableFiles),
  'files.attachment': method(z.object({ path: AbsPath, pictures: z.boolean() }), FileToAttach),
  'files.read': method(z.object({ path: AbsPath }), FileContent),
  'files.write': method(
    z.object({ path: AbsPath, content: z.string(), expectedMtimeMs: z.number().nullable(), sessionId: Id.optional() }),
    z.union([z.object({ ok: z.literal(true), mtimeMs: z.number() }), z.object({ ok: z.literal(false), conflict: z.literal(true) })]),
  ),

  'runs.configs': method(z.object({ workspaceId: Id }), z.array(RunConfig)),
  'runs.saveConfig': method(RunConfig.omit({ id: true, source: true }).extend({ id: Id.optional() }), RunConfig),
  /** `workspaceId` names the workspace when the folder is outside it (scratchpad and selection runs). */
  'runs.record': method(Run.omit({ id: true }).extend({ workspaceId: Id.optional() }), Run),
  'runs.history': method(z.object({ workspaceId: Id }), z.array(Run)),
  /** CR-15: deletes the given runs from the workspace's history, or all of them when `runIds` is left out. */
  'runs.delete': method(z.object({ workspaceId: Id, runIds: z.array(Id).min(1).max(500).optional() }), z.object({ deleted: z.number().int() })),
  /**
   * CR-16: deletes a configuration. One you added is removed; a detected one is hidden, since detection would bring
   * it back, until `runs.restoreConfigs`.
   */
  'runs.deleteConfig': method(z.object({ workspaceId: Id, id: Id }), z.object({ removed: z.enum(['deleted', 'hidden']) })),
  'runs.hiddenConfigs': method(z.object({ workspaceId: Id }), z.object({ count: z.number().int() })),
  'runs.restoreConfigs': method(z.object({ workspaceId: Id }), z.object({ restored: z.number().int() })),

  'audit.list': method(z.object({ workspaceId: Id }), z.array(AuditEntry)),

  'workflows.list': method(z.object({ workspaceId: Id.nullable() }), z.array(WorkflowSummary)),
  'workflows.start': method(StartWorkflowInput, WorkflowRunView),
  'workflows.get': method(z.object({ workspaceId: Id, workflowId: z.string().min(1).max(300) }), WorkflowDetail),
  /** WF-01: saves an edited workflow to `.ade/workflows/<file>`. Structural problems are returned, not refused. */
  'workflows.save': method(z.object({ workspaceId: Id, file: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,80}\.ya?ml$/i), definition: z.unknown() }), WorkflowSummary),
  /** WF-11: runs one node on sample input as a one-step run. */
  'workflows.testNode': method(
    z.object({ workspaceId: Id, node: z.unknown(), sample: HandOffSample.default({ summary: '', diff: '', checkOutput: '' }), workItem: z.record(z.string(), z.string()).default({}), agentOverrides: z.partialRecord(AgentId, AgentId).default({}) }),
    WorkflowRunView,
  ),
  'workflows.runs': method(z.object({ workspaceId: Id }), z.array(WorkflowRunView)),
  /** HI-13: deletes finished runs (succeeded, failed or cancelled); all finished ones without ids. */
  'workflows.deleteRuns': method(z.object({ workspaceId: Id, runIds: z.array(Id).min(1).max(500).optional() }), z.object({ deleted: z.number().int() })),
  'workflows.decideGate': method(z.object({ runId: Id, nodeId: z.string(), approved: z.boolean() }), Ok),
  'workflows.resume': method(z.object({ runId: Id, /** A higher cost limit for this run, when it stopped at the old one. */ costLimitUsd: z.number().positive().max(100_000).optional() }), Ok),
  'workflows.retryFrom': method(z.object({ runId: Id, nodeId: z.string() }), Ok),
  'workflows.cancel': method(z.object({ runId: Id }), Ok),
  'skills.list': method(z.object({ workspaceId: Id.nullable() }), z.array(Skill)),
  'skills.read': method(z.object({ workspaceId: Id.nullable(), id: z.string() }), z.object({ skill: Skill, content: z.string() })),
  'skills.save': method(
    z.object({
      workspaceId: Id.nullable(),
      location: z.enum(['repository', 'personal']),
      name: SkillName,
      description: z.string().min(1).max(1024),
      body: z.string().max(200_000),
      overwrite: z.boolean().default(false),
      /** The skill being edited: it is written where it is, whatever its name says. */
      id: z.string().max(300).optional(),
    }),
    Skill,
  ),
  'skills.draft': method(
    z.object({ workspaceId: Id, agentId: AgentId, name: SkillName, description: z.string().min(1).max(4000), fromSessionId: Id.optional() }),
    Session,
  ),
  'skills.sync': method(z.object({ workspaceId: Id.nullable(), id: z.string(), enabled: z.boolean() }), Skill),
  'workItems.sources': method(z.object({}), z.array(z.object({ source: z.enum(['shortcut', 'github']), connected: z.boolean() }))),
  'workItems.list': method(z.object({ source: z.enum(['shortcut', 'github']), query: z.string().optional(), role: WorkItemRole.default('owner') }), z.array(WorkItem)),
  /** PL-06: how ready sessions fit together, a trial merge in order, and landing them in order. */
  'integrate.overview': method(IntegrateInputs.overview, IntegrateOverview),
  'integrate.trial': method(IntegrateInputs.trial, IntegrateTrial),
  'integrate.get': method(IntegrateInputs.get, IntegrateTrial),
  'integrate.current': method(IntegrateInputs.current, IntegrateTrial.nullable()),
  'integrate.cancel': method(IntegrateInputs.cancel, Ok),
  'integrate.resolvePrompt': method(IntegrateInputs.resolvePrompt, z.object({ prompt: z.string(), onto: z.string() })),
  'integrate.resolve': method(IntegrateInputs.resolve, Ok),
  'integrate.landPreview': method(IntegrateInputs.landPreview, z.array(IntegrateLandItem)),
  'integrate.land': method(IntegrateInputs.land, IntegrateLandResult),
  ...sharingApi,
  /** CN-10: the session's fence, a suggestion, saving it and putting crossed files back in the worktree. */
  'fence.get': method(FenceInputs.get, FenceView),
  'fence.suggest': method(FenceInputs.suggest, z.object({ globs: FenceGlobs })),
  'fence.set': method(FenceInputs.set, FenceView),
  'fence.restore': method(FenceInputs.restore, FenceView),
  /** HI-14: how each agent has done in this repository, from stored events. Read-only. */
  'scorecard.get': method(ScorecardInput, Scorecard),
  /** PL-07: what moved in each session since the user last had it on screen, and the reading positions. */
  'catchUp.list': method(CatchUpInputs.list, z.array(CatchUpItem).max(200)),
  'catchUp.seen': method(CatchUpInputs.seen, Ok),
  'catchUp.seenAll': method(CatchUpInputs.seenAll, Ok),
  /** RV-18: sensitive changes in a session's diff, marking them seen, per-workspace settings and the registry look-up. */
  'sensitive.list': method(SensitiveInputs.list, SensitiveView),
  'sensitive.seen': method(SensitiveInputs.seen, SensitiveView),
  'sensitive.settings.get': method(SensitiveInputs.settingsGet, SensitiveSettings),
  'sensitive.settings.set': method(SensitiveInputs.settingsSet, SensitiveSettings),
  'sensitive.lookupPreview': method(SensitiveInputs.lookupPreview, SensitiveLookupPreview),
  'sensitive.lookup': method(SensitiveInputs.lookup, SensitiveLookupResult),
  /** PL-08: plans in .ade/plans/, their derived view, starting tasks as sessions, and drafting one with an agent. */
  'plans.list': method(PlanInputs.list, z.array(PlanListItem).max(PLAN_LIMITS.plans)),
  'plans.get': method(PlanInputs.get, PlanView),
  'plans.forecast': method(PlanInputs.forecast, PlanView),
  'plans.save': method(PlanInputs.save, PlanView),
  'plans.delete': method(PlanInputs.delete, Ok),
  'plans.startPreview': method(PlanInputs.startPreview, z.array(PlanStartPreview).max(PLAN_LIMITS.tasks)),
  'plans.start': method(PlanInputs.start, PlanStarted),
  'plans.link': method(PlanInputs.link, Ok),
  'plans.unlink': method(PlanInputs.unlink, Ok),
  'plans.draft': method(PlanInputs.draft, PlanDraft),
  'plans.markDone': method(PlanInputs.markDone, PlanView),
  /** WA-13: how full the agent's context is, the fresh-start brief and the reminder after a compaction. */
  'context.get': method(ContextInputs.get, ContextView),
  'context.briefPreview': method(ContextInputs.briefPreview, BriefPreview),
  'context.reminderPreview': method(ContextInputs.reminderPreview, z.object({ text: z.string() })),
  'context.freshStart': method(ContextInputs.freshStart, Ok),
  'context.dismissCompaction': method(ContextInputs.dismissCompaction, Ok),
  'context.handoverNote': method(ContextInputs.handoverNote, z.object({ text: z.string() })),
  'context.nearlyFull': method(ContextInputs.nearlyFull, z.array(ContextFill).max(500)),
  /** RV-19: the Pull requests page. Every outward action (send, bring in, mark ready, merge) is its own call. */
  'pullRequests.board': method(PrInputs.board, PrBoard),
  'pullRequests.checksPreview': method(PrInputs.checksPreview, PrChecksPreview),
  'pullRequests.sendChecks': method(PrInputs.sendChecks, PrSendResult),
  'pullRequests.commentsPreview': method(PrInputs.commentsPreview, PrCommentsPreview),
  'pullRequests.sendComments': method(PrInputs.sendComments, PrSendResult),
  'pullRequests.remoteCommits': method(PrInputs.remoteCommits, PrRemoteCommits),
  'pullRequests.bringIn': method(PrInputs.bringIn, PrBringInResult),
  'pullRequests.markReady': method(PrInputs.markReady, Ok),
  'pullRequests.mergePreview': method(PrInputs.mergePreview, PrMergePreview),
  'pullRequests.merge': method(PrInputs.merge, Ok),
  /** SR-11: usage limits the agents printed, the armed resumes, and the brief for continuing with another agent. */
  'quota.get': method(QuotaInputs.get, QuotaSessionView),
  'quota.agents': method(QuotaInputs.agents, z.array(AgentQuota).max(20)),
  'quota.armed': method(QuotaInputs.armed, z.array(ArmedResume).max(500)),
  'quota.arm': method(QuotaInputs.arm, Ok),
  'quota.armAll': method(QuotaInputs.armAll, z.object({ sessionIds: z.array(z.string()).max(500) })),
  'quota.cancel': method(QuotaInputs.cancel, Ok),
  'quota.resumeNow': method(QuotaInputs.resumeNow, Ok),
  'quota.mark': method(QuotaInputs.mark, Ok),
  'quota.dismiss': method(QuotaInputs.dismiss, Ok),
  'quota.switchPreview': method(QuotaInputs.switchPreview, SwitchPreview),
  'quota.settings.get': method(QuotaInputs.settingsGet, QuotaSettings),
  'quota.settings.set': method(QuotaInputs.settingsSet, QuotaSettings),
  /** ST-08: usage per CLI (today, limit window, live sessions, 7 days), from stored events and live reports. */
  'usage.get': method(UsageInputs.get, UsageView),
  /** ST-09: each CLI's plan limits, as the CLI itself reports them when asked (Codex `/status`, Claude Code `/usage`). */
  'clis.limits': method(CliLimitsInputs.get, z.array(CliLimits).max(20)),
  /** RV-20: checks at the session's base commit, the new-failures prompt and the per-workspace auto setting. */
  'baseline.get': method(BaselineInputs.get, BaselineView),
  'baseline.run': method(BaselineInputs.run, BaselineView),
  'baseline.cancel': method(BaselineInputs.cancel, Ok),
  'baseline.rerunHere': method(BaselineInputs.rerunHere, BaselineView),
  'baseline.prompt': method(BaselineInputs.prompt, z.object({ text: z.string() })),
  'baseline.settings.get': method(BaselineInputs.settingsGet, BaselineSettings),
  'baseline.settings.set': method(BaselineInputs.settingsSet, BaselineSettings),
  // CN-11: the Worktrees page.
  'worktrees.view': method(WorktreesInputs.view, WorktreesView),
  'worktrees.live': method(WorktreesInputs.live, WorktreesLive),
  'worktrees.attention': method(WorktreesInputs.attention, z.object({ attention: z.array(z.string()) })),
  'worktrees.measure': method(WorktreesInputs.measure, Ok),
  'worktrees.cancelMeasure': method(WorktreesInputs.cancelMeasure, Ok),
  'worktrees.slimPreview': method(WorktreesInputs.slimPreview, z.array(SlimPreview)),
  'worktrees.slim': method(WorktreesInputs.slim, z.object({ freedBytes: z.number().nonnegative(), refused: z.array(z.string()) })),
  'worktrees.remove': method(WorktreesInputs.remove, z.object({ patchPath: z.string().nullable() })),
  'worktrees.stopProcess': method(WorktreesInputs.stopProcess, z.object({ stopped: z.array(z.number().int()), refused: z.array(z.string()) })),
  'worktrees.removeLeftover': method(WorktreesInputs.removeLeftover, Ok),
  'worktrees.prune': method(WorktreesInputs.prune, z.object({ pruned: z.number().int().nonnegative() })),
  'worktrees.settings.get': method(WorktreesInputs.settingsGet, WorktreeSettings),
  'worktrees.settings.set': method(WorktreesInputs.settingsSet, WorktreeSettings),
  // CN-14: warm worktrees.
  'worktrees.warm.set': method(WorktreesInputs.warmSet, WarmView),
  'worktrees.warm.remove': method(WorktreesInputs.warmRemove, Ok),
  /** RV-21: Find the turn: the search over a session's turn checkpoints for one failed check. */
  'turnSearch.get': method(TurnSearchInputs.get, TurnSearchView),
  'turnSearch.estimate': method(TurnSearchInputs.estimate, TurnSearchView),
  'turnSearch.start': method(TurnSearchInputs.start, TurnSearchView),
  'turnSearch.cancel': method(TurnSearchInputs.cancel, Ok),
  'turnSearch.card': method(TurnSearchInputs.card, TurnCard),
  'turnSearch.prompt': method(TurnSearchInputs.prompt, z.object({ text: z.string() })),
  'turnSearch.settings.get': method(TurnSearchInputs.settingsGet, TurnSearchSettings),
  'turnSearch.settings.set': method(TurnSearchInputs.settingsSet, TurnSearchSettings),
  /** PL-10: files the agent read that changed elsewhere, the difference, Seen and the drafted message (never sent). */
  'staleReads.get': method(StaleReadsInputs.get, StaleReadsView),
  'staleReads.diff': method(StaleReadsInputs.diff, StaleDiff),
  'staleReads.seen': method(StaleReadsInputs.seen, StaleReadsView),
  'staleReads.prompt': method(StaleReadsInputs.prompt, StalePrompt),
  /** CO-15: one session or workflow run per item, each through the normal start path; failures do not stop the rest. */
  'bulk.start': method(BulkStartInput, BulkRun),
  'bulk.list': method(BulkInputs.list, z.array(BulkRun)),
  'bulk.retry': method(BulkInputs.retry, BulkRun),
  'bulk.cancelQueued': method(BulkInputs.cancelQueued, BulkRun),
  'bulk.dismiss': method(BulkInputs.dismiss, Ok),
  // RV-22: Landings, what became of every landing, Try without, Take back and Land again (each after a press).
  'landings.view': method(LandingsInputs.view, LandingsView),
  'landings.patch': method(LandingsInputs.patch, LandingPatch),
  'landings.takeBackPreview': method(LandingsInputs.takeBackPreview, TakeBackPreview),
  'landings.takeBack': method(LandingsInputs.takeBack, TakeBackResult),
  'landings.landAgain': method(LandingsInputs.landAgain, TakeBackResult),
  'landings.tryWithout': method(LandingsInputs.tryWithout, TryRun),
  'landings.findCulprit': method(LandingsInputs.findCulprit, TryRun),
  'landings.cancel': method(LandingsInputs.cancel, Ok),
  'landings.settings.get': method(LandingsInputs.settingsGet, LandingsSettings),
  'landings.settings.set': method(LandingsInputs.settingsSet, LandingsSettings),
  // RV-28: the ADE session, turn, prompt and approval behind each line of a checkout file, from ADE's own records.
  'landings.blame': method(LandedBlameInputs.blame, LandedBlame),
  // RV-26: Try in checkout. Every write to the checkout is a press; no agent event ever writes there.
  'trial.get': method(TrialInputs.get, TrialView),
  'trial.offer': method(TrialInputs.offer, TrialOffer),
  'trial.preflight': method(TrialInputs.preflight, TrialPreflight),
  'trial.start': method(TrialInputs.start, TrialView),
  'trial.update': method(TrialInputs.update, TrialView),
  'trial.stop': method(TrialInputs.stop, TrialStopResult),
  // HI-16: Bench, replaying landed sessions on other configurations. Starting needs the user's press; nothing lands.
  // PL-22: Loops. Starting needs the user's press; nothing lands from a loop.
  'loops.choices': method(LoopInputs.workspace, LoopChoices),
  'loops.list': method(LoopInputs.workspace, z.array(LoopRun)),
  'loops.start': method(LoopInputs.start, LoopRun),
  'loops.pause': method(LoopInputs.pause, LoopRun),
  'loops.resume': method(LoopInputs.resume, LoopRun),
  'loops.change': method(LoopInputs.change, LoopRun),
  'loops.finish': method(LoopInputs.run, LoopRun),
  'loops.stop': method(LoopInputs.run, LoopRun),
  'loops.steer': method(LoopInputs.steer, LoopRun),
  'loops.goBack': method(LoopInputs.goBack, LoopRun),
  'loops.notes': method(LoopInputs.notes, LoopRun),
  'loops.addLesson': method(LoopInputs.lesson, LoopRun),
  'loops.delete': method(LoopInputs.run, Ok),
  'bench.choices': method(BenchInputs.choices, BenchChoices),
  'bench.list': method(BenchInputs.list, z.array(BenchRun)),
  'bench.start': method(BenchInputs.start, BenchRun),
  'bench.runAgain': method(BenchInputs.runAgain, BenchRun),
  'bench.stop': method(BenchInputs.stop, BenchRun),
  'bench.delete': method(BenchInputs.remove, Ok),
  'bench.compare': method(BenchInputs.compare, BenchCompare),
  'bench.fork': method(BenchInputs.fork, Session),
  // PL-15: Territory, who works where in the checkout. Read only.
  'territory.view': method(TerritoryInputs.view, TerritoryView),
  // HI-17: remote workspaces over SSH.
  'remote.hosts': method(remoteRequests.hosts, z.object({ hosts: z.array(z.string()), sshFound: z.boolean() })),
  'remote.test': method(remoteRequests.test, RemoteTestResult),
  'remote.browse': method(remoteRequests.browse, RemoteFolder),
  'remote.open': method(remoteRequests.open, Workspace),
  'remote.status': method(remoteRequests.status, z.array(RemoteStatus)),
  'remote.retry': method(remoteRequests.retry, RemoteStatus),
  'remote.connect': method(remoteRequests.connect, RemoteStatus),
  'remote.disconnect': method(remoteRequests.disconnect, RemoteStatus),
  'remote.reconnect': method(remoteRequests.reconnect, RemoteStatus),
  'remote.check': method(remoteRequests.check, RemoteCheckResult),
  'remote.terminalFolder': method(remoteRequests.terminalFolder, z.object({ cwd: z.string() })),
  'remote.prompts': method(remoteRequests.prompts, z.array(RemoteSignInPrompt)),
  'remote.answer': method(remoteRequests.answer, z.object({ ok: z.boolean() })),
  // RV-23
  /** RV-23: hunks of the session diff that make the same edit, Left behind for a rename, and marking a group as reviewed. */
  'repeats.get': method(RepeatsInputs.get, RepeatsView),
  'repeats.leftBehind': method(RepeatsInputs.leftBehind, LeftBehind),
  'repeats.mark': method(RepeatsInputs.mark, RepeatsView),
  // PL-12: drift between live sessions; Tell the agent only drafts, Intended quietens a finding until its lines change.
  'drift.get': method(DriftInputs.get, DriftView),
  'drift.forSession': method(DriftInputs.forSession, DriftView),
  'drift.pieces': method(DriftInputs.pieces, DriftPieces),
  'drift.prompt': method(DriftInputs.prompt, DriftPrompt),
  'drift.intended': method(DriftInputs.intended, DriftView),
  // SR-12: Ask aside. Nothing here sends anything to the session's running conversation.
  'aside.ask': method(AsideInputs.ask, AsideAsked),
  'aside.list': method(AsideInputs.list, z.array(SessionEvent)),
  'aside.cancel': method(AsideInputs.cancel, Ok),
  'aside.delete': method(AsideInputs.remove, Ok),
  'aside.pin': method(AsideInputs.pin, Ok),
  // RV-24: acceptance criteria and the evidence for each; Run cited tests runs only the cited tests where it can.
  'acceptance.get': method(AcceptanceInputs.get, AcceptanceView),
  'acceptance.set': method(AcceptanceInputs.set, AcceptanceView),
  'acceptance.check': method(AcceptanceInputs.check, AcceptanceView),
  'acceptance.runCited': method(AcceptanceInputs.run, AcceptanceRunResult),
  // RV-25: added lines no test ran; runs happen in a temporary worktree and are recorded as session events.
  'coverage.get': method(CoverageInputs.get, CoverageView),
  'coverage.run': method(CoverageInputs.run, CoverageView),
  'coverage.cancel': method(CoverageInputs.cancel, CoverageView),
  'coverage.prompt': method(CoverageInputs.prompt, CoveragePrompt),
  // RV-27: the review tour of a session, and marking its stops
  'tour.get': method(TourInputs.get, TourView),
  'tour.mark': method(TourInputs.mark, TourView),
  // CO-16: a note one agent left for another reaches it only through these.
  'crosstalk.deliver': method(CrosstalkInputs.deliver, CrosstalkDelivered),
  'crosstalk.drop': method(CrosstalkInputs.drop, Ok),
  // PL-21: the review waiting per workspace, the reading rate learnt here, and Start anyway for a held session.
  'reviewBudget.get': method(ReviewBudgetInputs.get, ReviewBudgetView),
  'reviewBudget.reading': method(ReviewBudgetInputs.reading, Ok),
  'reviewBudget.startAnyway': method(ReviewBudgetInputs.startAnyway, Ok),
});
export type HostApi = typeof hostApi;

export const SessionsChanged = z.object({ workspaceId: z.string(), session: Session });

/** Streams published by the host. */
export const hostTopics = defineTopics({
  'session.event': SessionEvent,
  /** WA-14: live context and cost during a turn, throttled to one a second per session. */
  'session.usage': SessionUsage,
  'session.changed': SessionsChanged,
  'inbox.changed': z.array(NeedsYouItem),
  'notices.changed': z.array(Notice), // AP-15
  'attention.changed': AttentionStatus, // AP-17
  'session.connecting': z.object({ sessionId: Id, since: z.string().nullable() }), // WA-14
  'github.watchStatus': GitHubWatchStatus,
  'workflow.run': WorkflowRunView,
  /** `reviewUrl` (AP-14): the notification is about this review request; opening it offers a review session. */
  /** `openUrl` (AP-16): a GitHub page the notification is about; clicking it opens that page in the browser. */
  /** `target: 'notices'` (AP-17): an attention window's summary; clicking it opens the notifications drawer. */
  'notify': z.object({ sessionId: z.string(), title: z.string(), body: z.string(), target: z.enum(['inbox', 'notices']).optional(), reviewUrl: z.string().optional(), openUrl: z.string().optional() }),
  'telegram.status': TelegramStatus,
  'agents.install': AgentInstallState,
  /** ST-01: an agent turned out to need a sign-in, or no longer does. */
  'agents.changed': z.object({}),
  'integrate.changed': IntegrateChanged,
  'plans.changed': PlanChanged,
  'pullRequests.changed': PrChanged,
  /** SR-11: a session's limit or armed resume changed; agent-wide state may have too. */
  'quota.changed': QuotaChanged,
  'baseline.changed': BaselineChanged,
  'coverage.changed': CoverageChanged, // RV-25
  'worktrees.changed': WorktreesChanged,
  /** HI-18: a Git action finished in this workspace; the graph and lists reload. */
  'git.changed': z.object({ workspaceId: z.string() }),
  'gitTrust.changed': z.object({}), // CN-13
  'turnSearch.changed': TurnSearchChanged,
  'staleReads.changed': StaleReadsChanged,
  /** CO-15: a bulk run changed (an item started, failed, was retried or cancelled); `run` is null once dismissed. */
  'bulk.changed': BulkChanged,
  /** ST-08: usage per CLI changed; at most twice a second, with the whole view. */
  'usage.changed': UsageView,
  // RV-22: something landed, was taken back or landed again, or a Try without run moved on.
  'landings.changed': LandingsChanged,
  'trial.changed': TrialChanged, // RV-26
  // HI-16: a bench run changed (an attempt started, ended or was scored), or was deleted.
  'bench.changed': BenchChanged,
  'loops.changed': LoopChanged, // PL-22
  // PL-15: a turn ended, a session changed state, a fence was set or something landed; an open Territory page reloads.
  'territory.changed': TerritoryChanged,
  'remote.status': RemoteStatus, // HI-17
  /** HI-17: ssh asks something on a connection the user started; ADE's sign-in dialog shows it. */
  'remote.prompt': RemoteSignInPrompt,
  /** HI-17: a sign-in prompt was answered, cancelled, or ssh stopped waiting for it. */
  'remote.promptClosed': z.object({ id: z.string() }),
  'sentinel.changed': SentinelView, // CO-17
  // PL-12
  'drift.changed': DriftChanged,
  'reviewBudget.changed': ReviewBudgetChanged, // PL-21
  // SR-12: a running aside's answer, piece by piece (the whole answer is stored at the end).
  'aside.chunk': AsideChunk,
});
export type HostTopics = typeof hostTopics;

export const ShellKind = z.enum(['pwsh', 'powershell', 'bash', 'zsh', 'fish', 'git-bash']);
export type ShellKind = z.infer<typeof ShellKind>;

export const TerminalKind = z.enum(['smart', 'plain', 'agent-ui']);
export type TerminalKind = z.infer<typeof TerminalKind>;

export const CommandBlock = z.object({
  id: z.string(),
  command: z.string(),
  cwd: z.string().nullable(),
  startedAt: z.number(),
  endedAt: z.number().nullable(),
  exitCode: z.number().int().nullable(),
  output: z.string(),
  /** SM-18: the output passed the size cap and its head was dropped. */
  truncated: z.boolean().default(false),
});
export type CommandBlock = z.infer<typeof CommandBlock>;

/** SM-19: what a watched command should report. */
export const WatchRule = z.object({
  /** Tell when it ends: any end, only a failure, or not at all. */
  end: z.enum(['any', 'fail', 'none']).default('any'),
  quietSeconds: z.number().int().min(5).max(3600).nullable().default(null),
  /** Plain text, matched case-insensitively. Not a regular expression, so no pattern can stall the pty process. */
  match: z.string().min(1).max(200).nullable().default(null),
  /** Set by ADE for a long command in a terminal the user is not looking at. */
  auto: z.boolean().default(false),
});
export type WatchRule = z.infer<typeof WatchRule>;

export const WatchReason = z.enum(['finished', 'failed', 'quiet', 'matched']);
export type WatchReason = z.infer<typeof WatchReason>;

export const WatchFired = z.object({
  id: z.string(),
  blockId: z.string(),
  reason: WatchReason,
  command: z.string().max(500),
  exitCode: z.number().int().nullable(),
  /** The matched line (for the app only; never put in an OS notification). */
  line: z.string().max(300).nullable(),
  /** Seconds of silence for a quiet watch. */
  quietSeconds: z.number().int().nullable().default(null),
  auto: z.boolean().default(false),
  at: z.number(),
});
export type WatchFired = z.infer<typeof WatchFired>;

/** One line typed into a shell (SM-21); a newline would run more than the user saw. */
export const OneLineCommand = z
  .string()
  .min(1)
  .max(4000)
  .refine((c) => !/[\r\n]/.test(c), 'one line only');

export const TerminalInfo = z.object({
  id: z.string(),
  kind: TerminalKind,
  shell: z.string(),
  cwd: z.string(),
  sessionId: z.string().nullable(),
  title: z.string(),
  pid: z.number().nullable(),
  smart: z.boolean(),
  agentState: z.enum(['none', 'working', 'waiting', 'finished']),
  /** WA-12: the agent an agent terminal interface (TM-03) runs; null for shells. */
  agentId: AgentId.nullable().default(null),
  /** SM-23: the command line of an agent terminal interface, which says the conversation it opened; absent for shells. */
  command: z.string().nullish(),
  /** SM-19: the watch set on this terminal's running or next command. */
  watch: WatchRule.nullable().default(null),
  /** SM-22: Telegram alerts when an agent CLI finishes; null where they are not offered (not a smart PowerShell or bash). */
  telegram: z.boolean().nullable().default(null),
  /** TM-01: the name the user gave this terminal; null shows `title`, the name ADE gives it. */
  name: TerminalName.nullable().default(null),
  /** TM-02: the repository that was open when it started; its folder can change and its session may be gone. */
  workspaceId: z.string().nullish(),
});
export type TerminalInfo = z.infer<typeof TerminalInfo>;

/** Requests served by the pty utility process. */
export const ptyApi = defineApi({
  'pty.shells': method(z.object({}), z.array(z.object({ id: ShellKind, label: z.string(), path: z.string() }))),
  'pty.create': method(
    z.object({
      kind: TerminalKind,
      shell: ShellKind.optional(),
      cwd: AbsPath,
      cols: z.number().int().min(2).max(1000),
      rows: z.number().int().min(2).max(1000),
      sessionId: z.string().nullable(),
      command: z.array(z.string()).optional(),
      title: z.string().optional(),
      /** CR-11: extra variables for this program only. */
      env: z.record(z.string(), z.string()).optional(),
      /** WA-12: which agent an `agent-ui` terminal runs. */
      agentId: AgentId.optional(),
      /** SM-22: a restored terminal's remembered Telegram alert choice; left out means on. */
      telegram: z.boolean().optional(),
      /** TM-01: a restored terminal's name the user gave it. */
      name: TerminalName.optional(),
      workspaceId: z.string().nullish(),
    }),
    TerminalInfo,
  ),
  'pty.write': method(z.object({ id: Id, data: z.string().max(1_000_000) }), Ok),
  'pty.resize': method(z.object({ id: Id, cols: z.number().int().min(2).max(1000), rows: z.number().int().min(2).max(1000) }), Ok),
  'pty.kill': method(z.object({ id: Id }), Ok),
  /** TM-06: ends a session's terminals, and with `path` every terminal in its worktree; resolves once they exited. */
  'pty.killSession': method(z.object({ sessionId: Id, path: AbsPath.optional() }), Ok),
  'pty.list': method(z.object({}), z.array(TerminalInfo)),
  'pty.blocks': method(z.object({ id: Id }), z.array(CommandBlock)),
  /** HI-13: forgets a terminal's finished command blocks; a running one stays. */
  'pty.clearBlocks': method(z.object({ id: Id }), Ok),
  'pty.run': method(
    z.object({ command: z.array(z.string()).min(1), cwd: AbsPath, sessionId: z.string().nullable(), runId: Id, env: z.record(z.string(), z.string()).optional(), workspaceId: z.string().nullish() }),
    /** CR-02: `terminal` so the run's terminal is known (and can be stopped) from anywhere in the app. */
    z.object({ terminalId: z.string(), terminal: TerminalInfo }),
  ),
  /** SM-19: watches the running command, or the next one; null stops watching. */
  'pty.watch': method(z.object({ id: Id, rule: WatchRule.nullable() }), Ok),
  /** SM-23: closes the agent CLI that runs in a terminal (Ctrl C, as the user would); false when it stays open. */
  'pty.endCli': method(z.object({ id: Id }), z.object({ ended: z.boolean() })),
  /** SM-22: turns Telegram alerts on or off for one terminal. */
  'pty.setTelegram': method(z.object({ id: Id, on: z.boolean() }), Ok),
  /** TM-01: names a terminal; null goes back to the name ADE gives it. */
  'pty.rename': method(z.object({ id: Id, name: TerminalName.nullable() }), Ok),
  /** SM-21: types one command into a smart shell once its prompt is ready. */
  'pty.runWhenReady': method(
    z.object({ id: Id, command: OneLineCommand }),
    z.object({ started: z.boolean(), reason: z.enum(['not-smart', 'timeout', 'gone']).optional() }),
  ),
});
export type PtyApi = typeof ptyApi;

export const ptyTopics = defineTopics({
  'pty.data': z.object({ id: z.string(), data: z.string() }),
  'pty.block': z.object({ id: z.string(), block: CommandBlock }),
  'pty.exit': z.object({ id: z.string(), exitCode: z.number().int().nullable() }),
  'pty.changed': TerminalInfo,
  'pty.runFinished': z.object({ runId: z.string(), exitCode: z.number().int().nullable(), output: z.string() }),
  'pty.watchFired': WatchFired,
  'pty.agentFinished': AgentCliFinished,
  /** SM-23: `ade continue` was run in this terminal. */
  'pty.continueHere': z.object({ id: z.string() }),
});
export type PtyTopics = typeof ptyTopics;

/** Requests served by Electron main (things only main may do). Invoked through `ipcRenderer.invoke`. */
/** PL-05: what was being left when the unsaved-changes dialog opened: closing the window or quitting ADE. */
export const UnsavedLeave = z.enum(['close', 'quit']);
export type UnsavedLeave = z.infer<typeof UnsavedLeave>;

export const mainApi = defineApi({
  'main.pickDirectory': method(z.object({ title: z.string().max(200).optional() }), z.object({ path: z.string().nullable() })),
  'main.openExternal': method(z.object({ url: z.url({ protocol: /^https?$/ }) }), Ok),
  /** Puts text on the clipboard. The renderer has no clipboard permission (every permission request is refused). */
  'main.copyText': method(z.object({ text: z.string().max(10_000_000) }), Ok),
  'main.openInEditor': method(z.object({ path: AbsPath }), Ok),
  'main.notify': method(z.object({ title: z.string().max(200), body: z.string().max(1000), sessionId: z.string().optional() }), Ok),
  'main.credentials.status': method(
    z.object({}),
    z.object({ available: z.boolean(), backend: z.string(), stored: z.array(z.string()) }),
  ),
  'main.credentials.set': method(CredentialSetInput, Ok),
  'main.credentials.delete': method(z.object({ key: ConnectorSecret }), Ok),
  'main.info': method(
    z.object({}),
    z.object({ version: z.string(), platform: z.string(), userData: z.string(), isPackaged: z.boolean() }),
  ),
  'main.restartProcess': method(z.object({ which: z.enum(['host', 'pty']) }), Ok),
  /** PL-05: sets a broken database aside and starts with an empty one. `file` is the name the old one has now. */
  'main.startFresh': method(z.object({}), z.object({ file: z.string() })),
  /** CR-11: secret values of environment sets, kept with safeStorage like connector tokens. */
  'main.envSecret.set': method(z.object({ key: z.string().regex(/^env:[\w-]+:[A-Za-z_][A-Za-z0-9_]*$/), value: z.string().min(1).max(10_000) }), Ok),
  'main.envSecret.delete': method(z.object({ key: z.string().regex(/^env:[\w-]+:[A-Za-z_][A-Za-z0-9_]*$/) }), Ok),
  'main.envSecret.get': method(z.object({ keys: z.array(z.string().regex(/^env:[\w-]+:[A-Za-z_][A-Za-z0-9_]*$/)).max(100) }), z.record(z.string(), z.string())),
  /** CR-10: opens a local web app in an isolated preview window (localhost only). */
  'main.openPreview': method(z.object({ url: z.url({ protocol: /^https?$/ }) }), Ok),
  /** HI-07: asks where to save a text file, then writes it. */
  /** HI-07, HI-15, HI-21: saves text to a file the user picks; `format` sets the dialog's file type. */
  'main.saveText': method(
    z.object({ title: z.string().max(200), defaultName: z.string().max(200), content: z.string(), format: z.enum(['json', 'html', 'markdown']).default('json') }),
    z.object({ path: z.string().nullable() }),
  ),
  /** PL-05: what the window would lose on close or quit (file names, plan titles); empty when nothing is unsaved. */
  'main.unsaved.set': method(z.object({ items: z.array(z.string().max(300)).max(50) }), Ok),
  /** PL-05: the user chose Save all or Discard in the unsaved-changes dialog; main finishes the close or quit. */
  'main.unsaved.leave': method(z.object({ action: UnsavedLeave }), Ok),
  ...sharingMainApi,
  ...awakeMainApi, // PL-16
  ...updatesMainApi, // PK-03
  ...appErrorsMainApi, // HI-20
});
export type MainApi = typeof mainApi;

export const mainTopics = defineTopics({
  // `reason`: why the process could not start (its database could not be opened), while main keeps restarting it.
  'process.status': z.object({ which: z.enum(['host', 'pty']), status: z.enum(['up', 'restarting', 'down']), reason: z.string().max(2000).optional(), damaged: z.boolean().optional() }),
  'focus.session': z.object({ sessionId: z.string() }),
  /** AP-07: a notification about a pull request opens the Needs-you inbox. */
  'focus.inbox': z.object({ reviewUrl: z.string().optional() }),
  /** AP-17: an attention window's summary notification opens the notifications drawer. */
  'focus.notices': z.object({}),
  /** PL-16: the stay-awake hold started, stopped or changed its session count. */
  'awake.changed': AwakeStatus,
  'updates.changed': UpdateState, // PK-03
  /** PL-05: a close or quit waits while the window has unsaved work; the renderer asks and answers `main.unsaved.leave`. */
  'unsaved.confirm': z.object({ action: UnsavedLeave }),
  /** HI-20: an error was caught, or the list was looked at or cleared. */
  'errors.changed': AppErrorList,
});
export type MainTopics = typeof mainTopics;

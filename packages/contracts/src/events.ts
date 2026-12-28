import { z } from 'zod';
import { AgentId, AgentQuestion, PermissionDecision, QuestionAnswers, PermissionOption, SandboxState, SessionMode, SessionState, Usage } from './entities.ts';
import { QUOTA_LIMITS, QuotaCancelReason, QuotaConfidence, QuotaKind } from './quota.ts';
import { LimitWindow, TurnTokens } from './usage.ts';
import { BaselineProblem, BaselineStatus } from './baseline.ts';
import { TurnPlacement, TurnProbe, TURN_SEARCH_LIMITS } from './turn-search.ts';
import { STALE_LIMITS, StaleFoundEntry, StaleSeenEntry } from './stale-reads.ts';
import { MarkFill, MarkShape, SessionCustomName } from './session-identity.ts';
import { REPEAT_LIMITS } from './repeats.ts'; // RV-23
// PL-12
import { DRIFT_LIMITS } from './drift.ts';
// SR-12
import { ASIDE_LIMITS, AsideAsOf, AsideFailure, AsideMode } from './aside.ts';
// RV-24
import { ACCEPTANCE_LIMITS, AcceptanceSource, EvidenceEntry } from './acceptance.ts';
// RV-25
import { CoverageMeasuredFields } from './coverage.ts';
// CO-16
import { CrosstalkEventFields, NoteFrom } from './crosstalk.ts';
// PL-16
import { AwakeEventFields } from './awake.ts';
// AP-13
import { PlanReviewCommentedFields } from './plan-review.ts';
// RV-26
import { TrialEventFields } from './trial.ts';
import { TourEventFields } from './tour.ts'; // RV-27
// ST-12
import { LinkedEventFields } from './linked.ts';

/** Content a user sends in a prompt. Mapped onto ACP content blocks by the agent layer. */
export const PromptBlock = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({
    type: z.literal('resource'),
    uri: z.string(),
    name: z.string(),
    text: z.string(),
    mimeType: z.string().nullable(),
  }),
  z.object({ type: z.literal('image'), data: z.string(), mimeType: z.string() }),
]);
export type PromptBlock = z.infer<typeof PromptBlock>;

/** WA-19: one setting an agent offers for a session. A select has choices; a toggle is on or off. */
export const AgentOption = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  /** ACP's category ("model", "thought_level", "speed"...): only a hint for where to show it. */
  category: z.string().nullable(),
  value: z.union([z.string(), z.boolean()]),
  /** Empty for a toggle. */
  choices: z.array(z.object({ value: z.string(), name: z.string(), description: z.string().nullable(), group: z.string().nullable() })),
});
export type AgentOption = z.infer<typeof AgentOption>;

export const ToolKind = z.enum([
  'read',
  'edit',
  'delete',
  'move',
  'search',
  'execute',
  'think',
  'fetch',
  'switch_mode',
  'other',
]);
export type ToolKind = z.infer<typeof ToolKind>;

export const ToolStatus = z.enum(['pending', 'in_progress', 'completed', 'failed']);
export type ToolStatus = z.infer<typeof ToolStatus>;

export const ToolContent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('diff'), path: z.string(), oldText: z.string().nullable(), newText: z.string() }),
  z.object({ type: z.literal('terminal'), terminalId: z.string() }),
]);
export type ToolContent = z.infer<typeof ToolContent>;

export const PlanEntry = z.object({
  content: z.string(),
  priority: z.enum(['high', 'medium', 'low']),
  status: z.enum(['pending', 'in_progress', 'completed']),
});
export type PlanEntry = z.infer<typeof PlanEntry>;

/** ST-04: a slash command the agent advertised (ACP `available_commands_update`); `hint` describes its input, if any. */
export const AvailableCommand = z.object({ name: z.string(), description: z.string(), hint: z.string().optional() });
export type AvailableCommand = z.infer<typeof AvailableCommand>;

/**
 * GN-01: how a turn's prompt is generated before the agent sees it. `io` sends it as written. The others reason
 * first: `cot` asks for step-by-step reasoning; `cot-sc` samples several reasoning paths and keeps the most
 * consistent; `got` searches a graph of thoughts (generate, score, aggregate, refine); `foa` evolves a fleet of
 * candidate plans (genetic particle filtering). Extra reasoning runs the same agent read-only and changes nothing.
 */
export const ReasoningMethod = z.enum(['io', 'cot', 'cot-sc', 'got', 'foa']);
export type ReasoningMethod = z.infer<typeof ReasoningMethod>;

export const ReasoningSettings = z.object({
  method: ReasoningMethod,
  /** CoT-SC: reasoning paths sampled. */
  samples: z.number().int().min(2).max(7).default(3),
  /** Graph of Thought: thoughts generated at the first step. */
  branches: z.number().int().min(2).max(5).default(3),
  /** Fleet of Agents: agents in the fleet. */
  agents: z.number().int().min(2).max(6).default(3),
  /** Fleet of Agents: rounds of selection and mutation. */
  generations: z.number().int().min(1).max(3).default(1),
});
export type ReasoningSettings = z.infer<typeof ReasoningSettings>;

/** WA-10: the shapes of repetition loop watch recognises within one turn. */
export const LoopPattern = z.enum(['repeated-action', 'failing-command', 'edit-ping-pong']);
export type LoopPattern = z.infer<typeof LoopPattern>;
export const LoopLevel = z.enum(['warning', 'severe']);
export type LoopLevel = z.infer<typeof LoopLevel>;

/** RV-16: what a claim is about. `verified` is a general "I verified/tested it". */
export const VerifyCategory = z.enum(['tests', 'build', 'lint', 'types', 'verified']);
export type VerifyCategory = z.infer<typeof VerifyCategory>;
export const ClaimStatus = z.enum(['supported', 'stale', 'contradicted', 'unseen']);
export type ClaimStatus = z.infer<typeof ClaimStatus>;
export const ReceiptClaim = z.object({
  category: VerifyCategory,
  /** The agent's sentence, cleaned and redacted. */
  quote: z.string().max(240),
  status: ClaimStatus,
  /** For example "npm test (exit 1)"; null when no such command was seen. */
  evidence: z.string().max(300).nullable(),
});
export type ReceiptClaim = z.infer<typeof ReceiptClaim>;
export const ReceiptFindingKind = z.enum(['phantom-edit', 'tests-skipped', 'tests-deleted', 'unreported-change']);
export type ReceiptFindingKind = z.infer<typeof ReceiptFindingKind>;
export const ReceiptFinding = z.object({
  kind: ReceiptFindingKind,
  /** `unreported-change` is a note; the rest are warnings. */
  level: z.enum(['warning', 'note']),
  paths: z.array(z.string().max(400)).max(20),
  /** Paths beyond the 20 listed. */
  more: z.number().int().nonnegative(),
  detail: z.string().max(300).nullable(),
});
export type ReceiptFinding = z.infer<typeof ReceiptFinding>;
export const ReceiptFacts = z.object({
  /** Null when a checkpoint of the turn is missing. */
  filesChanged: z.number().int().nonnegative().nullable(),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  editsReported: z.number().int().nonnegative(),
  commands: z.number().int().nonnegative(),
  commandsFailed: z.number().int().nonnegative(),
});
export type ReceiptFacts = z.infer<typeof ReceiptFacts>;
/** RV-16: one of ADE's own checks (RV-10) as a receipt records it. */
export const ReceiptCheck = z.object({
  name: z.string().max(200),
  categories: z.array(VerifyCategory).max(4),
  exitCode: z.number().int().nullable(),
});
export type ReceiptCheck = z.infer<typeof ReceiptCheck>;

export const ReasoningStepStatus = z.enum(['running', 'done', 'failed']);

/**
 * ED-05: where a user message came from. Set by the host when the message is sent; older events have none.
 * `reject-note` is the note sent after "Reject with a note"; `after-undo` the first prompt after an undone turn.
 * `fence` is a message about the session's fence (CN-10), sent from the fence chip or a crossing card.
 * `fresh-start` is the brief that opens a new agent conversation after a fresh start (WA-13).
 * `quota-resume` is the message an armed resume sends after a usage limit (SR-11); it is not a correction.
 * `cli` was said to the agent in its own CLI, and shows here because the conversation came from there (SR-10, SM-23).
 * `crosstalk` is a note another session's agent left that the user delivered (CO-16); it is not a correction.
 */
export const MessageOrigin = z.enum(['composer', 'interrupt', 'review-comment', 'reject-note', 'loop-redirect', 'after-undo', 'fence', 'fresh-start', 'quota-resume', 'crosstalk', 'sentinel', 'cli', 'loop']);
export type MessageOrigin = z.infer<typeof MessageOrigin>;

const base = { sessionId: z.string(), seq: z.number().int().nonnegative(), ts: z.string() };

/**
 * WA-12: the tool call of the sub-agent that produced an event, when the agent reports one. Events without it
 * come from the session's main agent. Older events have none.
 */
const parent = { parentToolCallId: z.string().max(200).optional() };

/** WA-12: what a tool call that starts a sub-agent asked it to do. Anything the agent does not report is null. */
export const SubagentLaunch = z.object({
  /** The short task, for example "Find the auth code". */
  description: z.string().max(500).nullable(),
  /** The starting prompt, up to the cap. */
  prompt: z.string().max(20_000).nullable(),
  /** The kind of sub-agent, for example "Explore" or "general-purpose". */
  agentType: z.string().max(200).nullable(),
  /** Started in the background: its launch call ends before the sub-agent does. */
  background: z.boolean(),
});
export type SubagentLaunch = z.infer<typeof SubagentLaunch>;

/** WA-12: what kind of background work a tool call started. Sub-agents use `SubagentLaunch` instead. */
export const BackgroundKind = z.enum(['shell', 'monitor', 'other']);
export type BackgroundKind = z.infer<typeof BackgroundKind>;

/**
 * WA-12: set when a tool call started work that keeps running after the call returns (a background shell command,
 * a monitor). Reports can come in pieces (the command first, the task id and output file with the result), so
 * every field but `kind` may be null and later reports fill them in.
 */
export const BackgroundStart = z.object({
  kind: BackgroundKind,
  /** The agent's own id for the task, used by later reports about it. */
  taskId: z.string().max(200).nullable(),
  /** How it was started: the command line. */
  command: z.string().max(20_000).nullable(),
  description: z.string().max(500).nullable(),
  /** Where the agent said the output is being written. */
  outputPath: z.string().max(1000).nullable(),
});
export type BackgroundStart = z.infer<typeof BackgroundStart>;

/** WA-12: how background work stands, as the agent (or its transcript) reported it. */
export const BackgroundTaskReportStatus = z.enum(['running', 'completed', 'failed', 'stopped']);
export type BackgroundTaskReportStatus = z.infer<typeof BackgroundTaskReportStatus>;

/**
 * Every event in a session. Persisted append-only; UI state is derived from these (see `projectSession`).
 * Raw chunks are streamed live but coalesced into one message event before storage.
 */
export const SessionEvent = z.discriminatedUnion('type', [
  z.object({
    ...base,
    type: z.literal('user.message'),
    content: z.array(PromptBlock),
    queued: z.boolean(),
    origin: MessageOrigin.optional(),
    /** CO-16: for a delivered note (`origin: crosstalk`), the session whose agent wrote it. */
    noteFrom: NoteFrom.optional(),
  }),
  z.object({ ...base, type: z.literal('turn.started'), turnId: z.string(), index: z.number().int() }),
  z.object({
    ...base,
    type: z.literal('turn.ended'),
    turnId: z.string(),
    stopReason: z.string(),
    usage: Usage.nullable(),
    /** ST-08: the turn's token counts from the prompt response; older events have none. */
    tokens: TurnTokens.nullish(),
  }),
  /**
   * WA-01: `offset` is where the chunk starts in its message's text. Opening a session mid-stream sends the text
   * streamed so far; a chunk it already holds is then not added twice. Older events and the agent's own have none.
   */
  z.object({ ...base, ...parent, type: z.literal('agent.message.chunk'), messageId: z.string(), text: z.string(), offset: z.number().int().nonnegative().optional() }),
  z.object({ ...base, ...parent, type: z.literal('agent.thought.chunk'), messageId: z.string(), text: z.string(), offset: z.number().int().nonnegative().optional() }),
  /** WA-14: `startedAt` is when the first chunk arrived (its end is `ts`); older events have none. */
  z.object({ ...base, ...parent, type: z.literal('agent.message'), messageId: z.string(), text: z.string(), startedAt: z.string().optional() }),
  z.object({ ...base, ...parent, type: z.literal('agent.thought'), messageId: z.string(), text: z.string(), startedAt: z.string().optional() }),
  z.object({
    ...base,
    ...parent,
    type: z.literal('tool.call'),
    toolCallId: z.string(),
    title: z.string(),
    kind: ToolKind,
    status: ToolStatus,
    content: z.array(ToolContent),
    locations: z.array(z.string()),
    /** WA-12: set when this tool call starts a sub-agent. */
    subagent: SubagentLaunch.optional(),
    /** WA-12: set when this tool call starts background work. */
    background: BackgroundStart.optional(),
  }),
  z.object({
    ...base,
    ...parent,
    type: z.literal('tool.update'),
    toolCallId: z.string(),
    title: z.string().nullable(),
    status: ToolStatus.nullable(),
    content: z.array(ToolContent).nullable(),
    /** PL-10: the call's locations when an update replaces them (agents often send them once the input is known). */
    locations: z.array(z.string()).optional(),
    /** WA-12: the sub-agent's task once its input is complete; the first report can come before it. */
    subagent: SubagentLaunch.optional(),
    /** WA-12: the call turned out to start background work, or a later report filled in more about it. */
    background: BackgroundStart.optional(),
  }),
  z.object({ ...base, type: z.literal('plan.updated'), entries: z.array(PlanEntry) }),
  /** TM-04: a command the agent asked ADE to run (ACP `terminal/create`). Its output streams live. */
  z.object({ ...base, type: z.literal('command.started'), terminalId: z.string(), command: z.string(), cwd: z.string() }),
  z.object({ ...base, type: z.literal('command.output'), terminalId: z.string(), chunk: z.string() }),
  /** The final output tail (secrets redacted); `killed` when someone stopped it before it finished. */
  z.object({
    ...base,
    type: z.literal('command.exited'),
    terminalId: z.string(),
    exitCode: z.number().int().nullable(),
    signal: z.string().nullable(),
    output: z.string(),
    truncated: z.boolean(),
    killed: z.boolean(),
  }),
  /** HI-08: the agent took a screenshot of the preview; `file` is in ADE's screenshots folder. */
  z.object({ ...base, type: z.literal('preview.screenshot'), url: z.string(), file: z.string() }),
  z.object({
    ...base,
    type: z.literal('permission.requested'),
    requestId: z.string(),
    toolCallId: z.string(),
    title: z.string(),
    kind: ToolKind.nullable(),
    detail: z.string().nullable(),
    options: z.array(PermissionOption),
  }),
  z.object({
    ...base,
    type: z.literal('permission.decided'),
    requestId: z.string(),
    decision: PermissionDecision,
    decidedBy: z.string(),
    note: z.string().nullable(),
  }),
  z.object({ ...base, type: z.literal('commands.available'), commands: z.array(AvailableCommand) }),
  /** AP-10: the agent asked one or more questions and waits for the answers. */
  z.object({ ...base, type: z.literal('question.asked'), requestId: z.string(), message: z.string(), questions: z.array(AgentQuestion) }),
  /**
   * AP-10: how the questions were answered. `answered` carries the answers; `skipped` sends none (the agent is told
   * they were skipped); `cancelled` withdrew them (turn cancelled). `answeredBy` is `user` or `auto-answers`.
   */
  z.object({
    ...base,
    type: z.literal('question.answered'),
    requestId: z.string(),
    outcome: z.enum(['answered', 'skipped', 'cancelled']),
    answers: QuestionAnswers,
    answeredBy: z.string(),
  }),
  /** AP-11: Auto Answers switched on or off for this session. */
  z.object({ ...base, type: z.literal('auto_answers.changed'), enabled: z.boolean() }),
  /** ST-11: the next prompts the agent suggests, most likely first (ACP `prompt_suggestions_update`); empty withdraws them. */
  z.object({ ...base, type: z.literal('prompt.suggestions'), suggestions: z.array(z.string()) }),
  z.object({
    ...base,
    type: z.literal('mode.changed'),
    modeId: z.string(),
    available: z.array(SessionMode).nullable(),
  }),
  /**
   * WA-19: the settings the agent offers for this session (ACP session config options): model, effort, fast mode and so
   * on, with their current values. `chosen` is the one the user just changed, or null when the agent reported them.
   */
  z.object({ ...base, type: z.literal('options.changed'), options: z.array(AgentOption), chosen: z.string().nullable() }),
  z.object({ ...base, type: z.literal('checkpoint.created'), turnId: z.string(), ref: z.string(), at: z.enum(['start', 'end']) }),
  z.object({
    ...base,
    type: z.literal('session.state_changed'),
    from: SessionState.nullable(),
    to: SessionState,
    reason: z.string().nullable(),
  }),
  z.object({ ...base, type: z.literal('session.landed'), mode: z.enum(['apply', 'commit']), files: z.array(z.string()) }),
  z.object({ ...base, type: z.literal('session.discarded'), patchPath: z.string().nullable() }),
  z.object({ ...base, type: z.literal('run.finished'), runId: z.string(), exitCode: z.number().int().nullable() }),
  /** GN-01: a reasoning run before a turn. Steps form a graph through `parents`. */
  z.object({ ...base, type: z.literal('reasoning.started'), runId: z.string(), method: ReasoningMethod, plannedCalls: z.number().int().nonnegative() }),
  z.object({
    ...base,
    type: z.literal('reasoning.step'),
    runId: z.string(),
    stepId: z.string(),
    phase: z.string(),
    label: z.string(),
    parents: z.array(z.string()),
    status: ReasoningStepStatus,
    score: z.number().nullable(),
    detail: z.string().nullable(),
  }),
  z.object({
    ...base,
    type: z.literal('reasoning.finished'),
    runId: z.string(),
    outcome: z.enum(['sent', 'cancelled', 'failed']),
    approach: z.string().nullable(),
    calls: z.number().int().nonnegative(),
  }),
  /** WA-10: the agent seems to be repeating itself in this turn. Recorded when a level is first reached. */
  z.object({
    ...base,
    type: z.literal('loop.detected'),
    turnId: z.string(),
    pattern: LoopPattern,
    subject: z.string().max(300),
    count: z.number().int().positive(),
    level: LoopLevel,
    detail: z.string().max(200).nullable(),
  }),
  /** WA-10: the user said it is not a loop; no more loop events in this turn. */
  z.object({ ...base, type: z.literal('loop.dismissed'), turnId: z.string() }),
  /** RV-16: what the agent said set against what ADE saw and Git changed, recorded when a turn ends normally. */
  z.object({
    ...base,
    type: z.literal('receipt.issued'),
    turnId: z.string(),
    turnIndex: z.number().int(),
    facts: ReceiptFacts,
    claims: z.array(ReceiptClaim).max(8),
    findings: z.array(ReceiptFinding).max(8),
    /** Categories (never `verified`) whose latest run in this turn passed after the last reported change. */
    passed: z.array(VerifyCategory).max(4),
  }),
  /** RV-16: ADE's own checks finished; they cover every turn up to `turnIndex`. */
  z.object({ ...base, type: z.literal('receipt.checked'), turnId: z.string(), turnIndex: z.number().int(), checks: z.array(ReceiptCheck).max(20) }),
  /** RV-16: the user marked that turn's receipt as checked. */
  z.object({ ...base, type: z.literal('receipt.acknowledged'), turnId: z.string() }),
  /** CN-10: the session's fence was set; an empty list removes it. A fence does not stop the agent. */
  z.object({ ...base, type: z.literal('fence.set'), globs: z.array(z.string().min(1).max(200)).max(20) }),
  /** CN-10: files changed outside the fence, seen in a reported edit or in Git when the turn ended. */
  z.object({
    ...base,
    type: z.literal('fence.crossed'),
    turnId: z.string(),
    turnIndex: z.number().int(),
    source: z.enum(['reported', 'git']),
    paths: z.array(z.string()).max(50),
    /** Paths beyond the 50 listed. */
    more: z.number().int().nonnegative(),
  }),
  /** CN-10: "Put back": these files were restored in the session's worktree to how they were when the turn started. */
  z.object({ ...base, type: z.literal('fence.restored'), turnId: z.string(), paths: z.array(z.string()).max(50) }),
  /**
   * WA-12: what the agent said about itself when it started (ACP `initialize`). `subagents` is true when it reports
   * which sub-agent each update comes from.
   */
  z.object({ ...base, type: z.literal('agent.features'), subagents: z.boolean(), /** WA-19: the agent takes pictures in a prompt; absent when not recorded. */ images: z.boolean().optional(), /** Whether the agent began a new conversation (first start, hand-off, fresh start, or one it could not reload) or went on with the one it had; absent when not recorded. */ conversation: z.enum(['new', 'same']).optional() }),
  /**
   * WA-12: news about background work (a shell command, a monitor, or a background sub-agent): it ended, or the
   * agent stopped it. Matched by the tool call that started it, or by the agent's task id.
   */
  z.object({
    ...base,
    type: z.literal('background.task'),
    toolCallId: z.string().max(200).nullable(),
    taskId: z.string().max(200).nullable(),
    status: BackgroundTaskReportStatus,
    exitCode: z.number().int().nullable(),
    /** The agent's one-line summary, for example "Background command "Run the tests" completed (exit code 0)". */
    summary: z.string().max(2000).nullable(),
    /** Who stopped it, when it was stopped and that is known. */
    stoppedBy: z.enum(['agent', 'user']).nullable(),
    outputPath: z.string().max(1000).nullable(),
  }),
  /** RV-18: the user marked these sensitive-change findings as seen. A finding whose lines change gets a new id. */
  z.object({ ...base, type: z.literal('sensitive.seen'), ids: z.array(z.string().min(1).max(80)).min(1).max(100) }),
  /**
   * RV-20: a check ran at the session's base commit in a temporary worktree. Append-only; the newest with the same
   * `baseCommit` and `commandKey` in the workspace wins, for every session from that commit.
   */
  z.object({
    ...base,
    type: z.literal('baseline.checked'),
    configId: z.string(),
    name: z.string().max(200),
    baseCommit: z.string().max(64),
    commandKey: z.string().max(500),
    status: BaselineStatus,
    exitCode: z.number().int().nullable(),
    runId: z.string().nullable(),
    problems: z.array(BaselineProblem).max(200),
    cut: z.boolean(),
    durationMs: z.number().int().nonnegative(),
  }),
  /** RV-21: one run of a check at one turn checkpoint (or the base) in Find the turn's temporary worktree. */
  z.object({ ...base, ...TurnProbe.shape, type: z.literal('turnsearch.probed'), configId: z.string(), commandKey: z.string().max(500) }),
  /** RV-21: a search ended; `headCommit` is the newest checkpoint it searched, so a newer turn makes it stale. */
  z.object({
    ...base,
    type: z.literal('turnsearch.finished'),
    configId: z.string(),
    commandKey: z.string().max(500),
    headCommit: z.string().max(64),
    placements: z.array(TurnPlacement).max(TURN_SEARCH_LIMITS.targets),
  }),
  /**
   * WA-13: how full the agent's context window is, from its usage reports: at each turn end, and at most once per
   * 10% step within a turn. `turnId` is null for a report outside a turn.
   */
  z.object({ ...base, type: z.literal('context.measured'), turnId: z.string().nullable(), used: z.number().nonnegative(), size: z.number().positive() }),
  /** WA-13: the agent shortened its memory: `used` fell by at least 30% and 20,000 tokens in one conversation. */
  z.object({
    ...base,
    type: z.literal('context.compacted'),
    turnId: z.string().nullable(),
    before: z.number().nonnegative(),
    after: z.number().nonnegative(),
    size: z.number().positive(),
  }),
  /** WA-13: the user answered a compaction card with Not needed. */
  z.object({ ...base, type: z.literal('context.compaction_dismissed'), compactedSeq: z.number().int().nonnegative() }),
  /** WA-13: the context passed the "nearly full" setting; once per agent conversation. Shown as a warning notice. */
  z.object({
    ...base,
    type: z.literal('context.warned'),
    turnId: z.string().nullable(),
    used: z.number().nonnegative(),
    size: z.number().positive(),
    percent: z.number().min(0).max(100),
  }),
  /** WA-13: a new agent conversation started in the same worktree, with a brief the user confirmed. */
  z.object({
    ...base,
    type: z.literal('context.fresh_start'),
    fromAgentSessionId: z.string().nullable(),
    toAgentSessionId: z.string().nullable(),
    usedBefore: z.number().nonnegative().nullable(),
    sizeBefore: z.number().positive().nullable().default(null),
    briefChars: z.number().int().nonnegative(),
    sections: z.array(z.string().max(40)).max(20),
  }),
  /**
   * SR-11: a turn ended because the agent reported a usage limit, a rate limit, an overloaded service or no credit
   * left (or the user marked it so). `quote` is the agent's sentence with secrets and email addresses masked.
   */
  z.object({
    ...base,
    type: z.literal('quota.reached'),
    turnId: z.string().nullable(),
    agentId: AgentId,
    kind: QuotaKind,
    resetAt: z.string().nullable(),
    localAssumed: z.boolean().default(false),
    quote: z.string().max(QUOTA_LIMITS.quote),
    confidence: QuotaConfidence,
  }),
  /** SR-11: the user armed one resume for the limit `reachedSeq`; `retries` more tries if it fails again. */
  z.object({
    ...base,
    type: z.literal('quota.resume_armed'),
    reachedSeq: z.number().int().nonnegative(),
    at: z.string(),
    message: z.string().max(QUOTA_LIMITS.message),
    retries: z.number().int().min(0).max(QUOTA_LIMITS.retries),
  }),
  /** SR-11: an armed resume went away without being sent, or the card was dismissed or handed off. */
  z.object({ ...base, type: z.literal('quota.resume_cancelled'), reachedSeq: z.number().int().nonnegative(), reason: QuotaCancelReason }),
  /** SR-11: the armed resume was sent as an ordinary prompt; `attempt` counts from 1. */
  z.object({ ...base, type: z.literal('quota.resumed'), reachedSeq: z.number().int().nonnegative(), attempt: z.number().int().positive() }),
  /** PL-10: files the agent read have changed elsewhere; recorded the first time each version is found. */
  z.object({ ...base, type: z.literal('stale.found'), turnId: z.string().nullable(), entries: z.array(StaleFoundEntry).min(1).max(STALE_LIMITS.found) }),
  /** PL-10: the user marked these versions as seen; a newer version of the same file counts again. */
  z.object({ ...base, type: z.literal('stale.seen'), entries: z.array(StaleSeenEntry).min(1).max(STALE_LIMITS.seen) }),
  /** ST-08: the agent reported a change in one of its plan's limit windows (status, a 5% step of use, or a new reset). */
  z.object({ ...base, type: z.literal('usage.window'), turnId: z.string().nullable(), limit: LimitWindow }),
  /** PL-11: the session's mark and name. `by` says whether ADE chose it (at creation or backfill) or the user did. */
  z.object({ ...base, type: z.literal('session.identity'), shape: MarkShape, fill: MarkFill, name: SessionCustomName, by: z.enum(['auto', 'user']) }),
  z.object({ ...base, type: z.literal('notice'), level: z.enum(['info', 'warning', 'error']), text: z.string() }),
  // RV-23
  /** RV-23: a repeated-changes group was marked (or unmarked) as reviewed; `filesMarked` are the RV-15 file marks it made or removed. */
  z.object({
    ...base,
    type: z.literal('repeats.reviewed'),
    groupId: z.string().min(1).max(80),
    placeIds: z.array(z.string().min(1).max(80)).max(REPEAT_LIMITS.hunks),
    on: z.boolean(),
    filesMarked: z.array(z.string().max(4096)).max(REPEAT_LIMITS.hunks),
  }),
  // PL-12: drift findings seen for the first time for this session (one card per turn), and Intended on one finding.
  z.object({
    ...base,
    type: z.literal('drift.found'),
    turnId: z.string().nullable(),
    findingIds: z.array(z.string().max(200)).min(1).max(DRIFT_LIMITS.found),
    summary: z.string().max(500),
  }),
  z.object({ ...base, type: z.literal('drift.seen'), findingId: z.string().max(200), hash: z.string().max(64) }),
  // SR-12: a side question to the session's own agent, answered read-only in a temporary worktree. Never part of the
  // conversation: the timeline, steps, receipts, loops, lessons and Catch up leave these out.
  z.object({
    ...base,
    type: z.literal('aside.asked'),
    asideId: z.string().max(200),
    question: z.string().max(ASIDE_LIMITS.question),
    followUpOf: z.string().max(200).nullable(),
    mode: AsideMode,
    /** The brief sent with the question (brief mode), or null when the agent's own conversation was forked. */
    context: z.string().max(ASIDE_LIMITS.briefBytes).nullable(),
    contextBytes: z.number().int().nonnegative(),
    asOf: AsideAsOf,
    sandbox: SandboxState,
  }),
  z.object({
    ...base,
    type: z.literal('aside.answered'),
    asideId: z.string().max(200),
    text: z.string().max(ASIDE_LIMITS.answer + 200),
    durationMs: z.number().nonnegative(),
    tokens: TurnTokens.nullable(),
    /** US dollars this aside cost, when the agent reported a cost. */
    costUsd: z.number().nonnegative().nullable(),
    refused: z.number().int().nonnegative(),
  }),
  z.object({
    ...base,
    type: z.literal('aside.failed'),
    asideId: z.string().max(200),
    failure: AsideFailure,
    reason: z.string().max(2000),
    /** What had arrived before it stopped. */
    partial: z.string().max(ASIDE_LIMITS.answer + 200),
    durationMs: z.number().nonnegative(),
    refused: z.number().int().nonnegative(),
  }),
  z.object({ ...base, type: z.literal('aside.deleted'), asideId: z.string().max(200) }),
  z.object({ ...base, type: z.literal('aside.pinned'), asideId: z.string().max(200), on: z.boolean() }),
  // RV-24: the session's acceptance criteria were set or edited (an empty list removes them).
  z.object({
    ...base,
    type: z.literal('acceptance.set'),
    criteria: z.array(z.string().min(1).max(ACCEPTANCE_LIMITS.text)).max(ACCEPTANCE_LIMITS.criteria),
    source: AcceptanceSource,
  }),
  /**
   * RV-24: the agent's closing message of a turn was read for an `ade-evidence` block. `found` is false when the
   * turn answered "Ask for proof" without one. Several blocks: the last one counts.
   */
  z.object({
    ...base,
    type: z.literal('acceptance.evidence'),
    turnId: z.string(),
    turnIndex: z.number().int().nonnegative(),
    found: z.boolean(),
    entries: z.array(EvidenceEntry).max(ACCEPTANCE_LIMITS.entries),
  }),
  // RV-24: the user ticked (or unticked) a criterion as checked by them, with an optional note.
  z.object({
    ...base,
    type: z.literal('acceptance.checked'),
    number: z.number().int().min(1).max(ACCEPTANCE_LIMITS.criteria),
    on: z.boolean(),
    note: z.string().max(ACCEPTANCE_LIMITS.words).nullable(),
  }),
  // RV-25: a coverage run (or the old-tests run) finished at a snapshot of the session; what it found per file.
  z.object({ ...base, type: z.literal('coverage.measured'), ...CoverageMeasuredFields }),
  // CO-16: a soft claim on paths (a claim, not a lock), a note left for a peer, and what the user did with the note.
  z.object({ ...base, type: z.literal('crosstalk.claim'), ...CrosstalkEventFields.claim }),
  z.object({ ...base, type: z.literal('crosstalk.note'), ...CrosstalkEventFields.note }),
  z.object({ ...base, type: z.literal('crosstalk.note_resolved'), ...CrosstalkEventFields.noteResolved }),
  // PL-16: the computer suspended while this session was live, and how long it slept once it woke.
  z.object({ ...base, type: z.literal('system.suspended'), ...AwakeEventFields.suspended }),
  z.object({ ...base, type: z.literal('system.resumed'), ...AwakeEventFields.resumed }),
  // AP-13: the comments sent on one version of a plan, just before the request is declined with them as the note.
  z.object({ ...base, type: z.literal('plan_review.commented'), ...PlanReviewCommentedFields }),
  // RV-26: Try in checkout started, moved to a newer turn, or stopped (a trial is not a landing).
  z.object({ ...base, type: z.literal('trial.started'), ...TrialEventFields.started }),
  z.object({ ...base, type: z.literal('trial.updated'), ...TrialEventFields.updated }),
  z.object({ ...base, type: z.literal('trial.stopped'), ...TrialEventFields.stopped }),
  /**
   * CN-11: the start of a session's workspace preparation (worktree, copied files, setup commands, bring my changes,
   * skills) and its end. A `setup.started` with no `setup.finished` that is `ok` after it means ADE closed or failed
   * part-way, so the preparation runs again before the session's next message. `rerun` is true for that second run.
   */
  z.object({ ...base, type: z.literal('setup.started'), rerun: z.boolean() }),
  z.object({ ...base, type: z.literal('setup.finished'), ok: z.boolean() }),
  // RV-27: review tour stops marked (with the fingerprint seen) or unmarked as reviewed.
  z.object({ ...base, type: z.literal('tour.reviewed'), ...TourEventFields.reviewed }),
  // ST-12: the session's linked repositories, how the agent was told about them, and each repository that landed.
  z.object({ ...base, type: z.literal('links.set'), ...LinkedEventFields.set }),
  z.object({ ...base, type: z.literal('links.directories'), ...LinkedEventFields.directories }),
  z.object({ ...base, type: z.literal('link.landed'), ...LinkedEventFields.landed }),
]);
export type SessionEvent = z.infer<typeof SessionEvent>;
export type SessionEventType = SessionEvent['type'];
export type SessionEventOf<T extends SessionEventType> = Extract<SessionEvent, { type: T }>;

export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** An event before the store has assigned `seq` and `ts`. */
export type NewSessionEvent = DistributiveOmit<SessionEvent, 'seq' | 'ts'>;

/**
 * WA-14: the agent's latest usage report, as it arrives during a turn (at most once a second per session). Context
 * `used` and `size` are null when the agent sent no window size; `costUsd` is null when it sent no cost in USD.
 */
export const SessionUsage = z.object({
  sessionId: z.string(),
  used: z.number().nonnegative().nullable(),
  size: z.number().positive().nullable(),
  costUsd: z.number().nonnegative().nullable(),
  at: z.string(),
});
export type SessionUsage = z.infer<typeof SessionUsage>;

/** Events that are streamed live but not persisted (they are coalesced into a message event). */
export const TRANSIENT_EVENTS: ReadonlySet<SessionEventType> = new Set(['agent.message.chunk', 'agent.thought.chunk', 'command.output']);

import { randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { AgentEvent, AgentRuntime, AgentSession, LaunchWrapper, PermissionRequestInfo, McpServerSpec } from '@ade/acp-client';
import { AgentAuthRequiredError, isWithin, modeRefusal } from '@ade/acp-client';
import { MODEL_LISTS_SETTING, modelListEdit, type OwnModel } from '@ade/contracts'; // ST-09
import { DEFAULT_CONCURRENCY_CAP, readLimits, readSetting, readStartTimeout, START_TIMEOUT_SETTING, type Limits, type Workspace } from '@ade/contracts';
import { remoteFor } from '@ade/remote';
import {
  AGENT_LABELS,
  RpcError,
  type AgentId,
  type Containment,
  type ContainmentStatus,
  type PermissionRule,
  type CreateSessionInput,
  type DistributiveOmit,
  type AgentCapabilities,
  type MessageOrigin,
  type NoteFrom,
  type NeedsYouItem,
  type NewSessionEvent,
  type SessionEvent,
  type PermissionDecision,
  type PermissionProfile,
  type SandboxState,
  type PromptBlock,
  type ProtocolMessage,
  ReasoningSettings,
  redactSecrets,
  type Session,
  type SetSessionIdentity,
  type SessionState,
  type Turn,
  ANSWER_KINDS,
} from '@ade/contracts';
import { bringChanges, changedFiles, copyFiles, createWorktree, currentBranch, diffPatch, git, restoreWorktree, revParse, slugify, snapshot } from '@ade/git';
import { givenTitle, assignMark, ChunkCoalescer, PROMPT_SUGGESTIONS_SETTING, isLive, isTerminal, liveMarks, nextState, type SessionTrigger } from '@ade/session-core';
import { limitRemainingMs, SLEEP_RECORD_STATES, type SleepSpan } from '@ade/session-core'; // PL-16
// AP-13
import { foldPlanReviews, formatPlanNote, grantsFullAccess, inDocumentOrder, isPlanRequest, planVersionOf, rejectOptionOf } from '@ade/session-core';
import { NO_PLAN_COMMENTS, type PlanComment } from '@ade/contracts';
import type { EventBus } from './bus.ts';
import { profilePolicy, ruleMayAllow, type PermissionPolicy } from './permission-policy.ts';
import type { Repositories } from './repositories.ts';
import { readWorkspaceConfig, toArgv } from './workspace-config.ts';
import { QuestionDesk } from './questions.ts';
import { sessionName } from './session-names.ts';
import { commandResolver } from './executors.ts';
import { runArgv, type ResolveCommand } from './run-command.ts';
import { sentinelRefuses } from '@ade/session-core'; // CO-17
import { sinceLastKnown } from '@ade/session-core'; // SM-23
import { warmNotice } from '@ade/session-core'; // CN-14
import type { WarmClaim } from './warm-worktrees.ts'; // CN-14
import { CRASHED_STOP, INTERRUPTED_STOP } from '@ade/session-core';
import { neverMergeEnv, SENTINEL_REFUSED } from './sentinel/never-merge.ts'; // CO-17
import { ruleAnswer, rulesKey } from './workspace-rules.ts';
import type { NotifyKind } from './attention-windows.ts'; // AP-17
// ST-12
import { LINKED_REFUSED, type LinkedRepo } from '@ade/contracts';
import { linkedPromptNote, linkedReposOf, linkProblem, planLinkedWorktrees, type LinkPlanInput } from '@ade/session-core';
import { gitCommonDir } from '@ade/git';

/** How a setup command ended; `stopped` when the session was closed meanwhile. */
interface SetupResult {
  code: number | null;
  output: string;
  stopped?: boolean;
}

/** CN-07: the host sandbox as the session service needs it (implemented by `ContainmentService`). */
export interface SandboxProvider {
  /** False when new sessions never use the sandbox unless asked (Windows), so no probe is needed. */
  readonly mayDefaultOn: boolean;
  status(): Promise<ContainmentStatus>;
  wrapperFor(session: Session, repoRoot: string, extraWritable?: string[]): Promise<LaunchWrapper | null>;
  release(sessionId: string): Promise<void>;
}

/** HI-17: what sessions in a remote workspace need (implemented by `RemoteService`). */
export interface RemoteSessionSupport {
  /** Where the session's worktree folder goes on the remote machine (a host stand-in path). */
  worktreesDir(workspace: Workspace, folder: string): Promise<string>;
  /** For `runtime`: how it starts there too, with ADE's adapter put there when only its CLI is installed. */
  wrapper(workspace: Workspace, runtime: AgentRuntime): Promise<LaunchWrapper>;
  /** Resolves once the workspace's host is connected; rejects, in words, when the user disconnected it or it failed. */
  ready(workspace: Workspace): Promise<void>;
  /** Throws, in words, when the agent is not installed on the remote machine. */
  checkAgent(workspace: Workspace, runtime: AgentRuntime): Promise<void>;
  /** A setup command in a remote worktree. */
  exec(cwd: string, argv: string[], timeoutMs: number): Promise<{ code: number | null; output: string }>;
}

/** CN-08: the setting that allows one session at a time to work in the user's checkout. Off by default. */
export const RUN_IN_PLACE_SETTING = 'sessions.runInPlace';
/**
 * Windows only. Claude Code starts its background-shell hosts fully detached, and the shells they open then get a new,
 * visible console window (anthropics/claude-code#78189). Its only switch is CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1,
 * which also turns off its background tasks, so it is a choice the user makes.
 */
export const CLAUDE_NO_CONSOLES_SETTING = 'agents.claudeNoConsoleWindows';

/** The extra environment a session's agent gets from ADE's settings. */
export function agentSettingsEnv(agentId: string, enabled: boolean, platform: NodeJS.Platform = process.platform): Record<string, string> {
  return agentId === 'claude-code' && platform === 'win32' && enabled ? { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1' } : {};
}
/** HI-16: who refused a bench attempt's permission request. */
export const BENCH_REFUSED = 'bench:refused';
export const snapshotRefName = (sessionId: string) => `refs/ade/snapshots/${sessionId}`;

/** HI-16: a bench attempt in an isolated copy works in a repository of its own (its `.git` is a folder, not a file). */
export function isIsolatedCopy(session: Pick<Session, 'benchRunId' | 'worktreePath' | 'inPlace'>): boolean {
  if (!session.benchRunId || !session.worktreePath || session.inPlace) return false;
  try {
    return statSync(join(session.worktreePath, '.git')).isDirectory();
  } catch {
    return false;
  }
}

export interface HostPaths {
  userData: string;
  worktrees: string;
  patches: string;
  fakeAgentState: string;
}

/** The start timeout in words: "3 min", "90 s", "1 min 30 s". */
export function startTimeoutWords(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest ? `${minutes} min ${rest} s` : `${minutes} min`;
}

/** An agent that did not answer `initialize` / `session/new` within the start timeout; its start was aborted. */
export class StartTimeoutError extends Error {
  constructor(ms: number) {
    super(`The agent did not start within ${startTimeoutWords(ms)}.`);
    this.name = 'StartTimeoutError';
  }
}

/**
 * The start timeout's clock: calls `onExpire` once `limitMs` of running time has passed. Time while `paused()` is true
 * (ADE installing the agent, ST-07) does not count, and neither does a long gap between ticks (the computer slept,
 * PL-16). Returns a function that stops the clock.
 */
export function startClock(limitMs: number, paused: () => boolean, onExpire: () => void, tickMs = 250): () => void {
  let used = 0;
  let last = Date.now();
  const timer = setInterval(() => {
    const now = Date.now();
    if (!paused()) used += Math.min(now - last, tickMs * 8);
    last = now;
    if (used < limitMs) return;
    clearInterval(timer);
    onExpire();
  }, Math.max(10, Math.min(tickMs, limitMs)));
  return () => clearInterval(timer);
}

/** AP-12: the Needs you items the user dismissed, by `dismissKey`. */
const INBOX_DISMISSED_KEY = 'inbox.dismissed';
const ANSWER = new Set<string>(ANSWER_KINDS);
const dismissable = (i: NeedsYouItem) => !ANSWER.has(i.kind);
/** One of these per session, in the same words each time: a later one is told apart by when it began. */
const AGAIN = new Set<string>(['interrupted', 'setup-failed', 'quota', 'loop']);
/** An item comes back when it changes: a new title, a newer review of a pull request, or the same trouble another time. */
const dismissKey = (i: NeedsYouItem) => `${i.kind}|${i.id}|${i.reviewKey ?? i.title}${AGAIN.has(i.kind) ? `|${i.createdAt}` : ''}`;

interface PendingPermission {
  info: PermissionRequestInfo;
  resolve: (d: PermissionDecision) => void;
  /** When the request started to wait: Needs you shows how long it has waited (UI-R6). */
  since: string;
}

interface LiveSession {
  agent: AgentSession;
  coalescer: ChunkCoalescer;
  turn: Turn | null;
  pending: Map<string, PendingPermission>;
  protocol: ProtocolMessage[];
  closing: boolean;
  turnTimer: NodeJS.Timeout | null;
  /** HI-04 with PL-16: when the running turn started, its limit, and the stretches the computer slept since. */
  turnClock?: { startedAt: number; minutes: number; sleeps: SleepSpan[] } | null;
  /** ST-12: the next prompt carries the list of linked folders (an agent without extra workspace roots, new conversation). */
  linkNote?: boolean;
}

type EventInput = DistributiveOmit<NewSessionEvent, 'sessionId'>;

const PROTOCOL_RING = 2000;
/** What a queued session starts with (bring my changes, mode, model, skills), kept so it survives a restart. */
const bootKey = (sessionId: string) => `session.boot:${sessionId}`;
type BootOptions = { bringChanges: boolean; bringFrom?: string; modeId?: string; modelId?: string; /** The model was chosen for another agent: used when this one offers it. */ modelOptional?: boolean; skills?: string[]; reasoned?: { content: PromptBlock[]; settings: ReasoningSettings }; continued?: boolean; retry?: boolean };
const checkpointRefName = (sessionId: string, index: number, at: 'start' | 'end') => `refs/ade/checkpoints/${sessionId}/${index}-${at}`;
/** AP-01: whether a permission request names a file outside the worktree. A remote folder is not judged here. */
export const namesOutside = (worktree: string | null, locations: readonly string[] | undefined, linked: readonly string[] = []): boolean =>
  !!worktree &&
  !remoteFor(worktree) &&
  // ST-12: a linked repository's worktree counts as the session's own.
  (locations ?? []).some((p) => p.trim() !== '' && ![worktree, ...linked].some((root) => isWithin(root, resolve(worktree, p))));
const titleFrom = (content: PromptBlock[]) => {
  const text = content.find((b) => b.type === 'text')?.text ?? 'New session';
  const line = text.split(/\r?\n/).find((l) => l.trim()) ?? 'New session';
  return line.trim().slice(0, 80);
};

/**
 * Orchestrates sessions: worktree, setup, agent process, turns, checkpoints, permission requests, the queue
 * and the concurrency cap. Agent-neutral: it only talks to the `AgentRuntime` / `AgentSession` seam.
 */
export class SessionService {
  private readonly live = new Map<string, LiveSession>();
  private readonly bootOptions = new Map<string, BootOptions>();
  /** GN-01: sends the first prompt through a reasoning method once the session is ready (set by the host). */
  firstReasoned: ((sessionId: string, content: PromptBlock[], settings: ReasoningSettings) => Promise<unknown>) | null = null;
  private readonly booting = new Set<string>();
  /** Agent starts in flight, by session: stopping a session aborts its start. */
  private readonly startingAgents = new Map<string, AbortController>();
  /** WA-14: the sessions ADE is connecting to their agent: since when, and the start itself. */
  private readonly connecting = new Map<string, { since: string; done: Promise<LiveSession> }>();
  /** SR-08: sessions whose conversation went on in a terminal; only a message or Continue here takes it back. */
  private readonly inTerminal = new SavedOrder((ids) => {
    if (!this.disposed) this.repos.settings.set(IN_TERMINAL_KEY, ids);
  });
  /** WA-12: set by the composition root; called when a session's agent process ended while ADE runs. */
  onAgentGone: ((sessionId: string) => void) | null = null;
  /** ST-01: set by the composition root; an agent on this computer refused to start because nobody is signed in, or started. */
  onSignIn: ((agentId: AgentId, needed: boolean) => void) | null = null;
  private disposed = false;
  /** How long an agent may take to start, in ms; 0 for no limit. From `sessions.startTimeoutSeconds`; tests shorten it. */
  startTimeoutMs: () => number = () => readStartTimeout(this.repos.settings.raw(START_TIMEOUT_SETTING)) * 1000;
  /** ST-07: true while ADE installs the agent; the start timeout does not run meanwhile. Set by the composition root. */
  agentInstalling: ((agentId: AgentId) => boolean) | null = null;
  /** Extra MCP servers to hand agents (connectors, M5). */
  mcpServersFor: (workspaceId: string, sessionId: string) => McpServerSpec[] | Promise<McpServerSpec[]> = () => [];
  /** CN-07: set by the composition root when the host sandbox is wired. */
  sandbox: SandboxProvider | null = null;

  /** Finds a program for a setup command. The composition root sets the one that also knows ADE's own Node. */
  resolveCommand: ResolveCommand = commandResolver({ command: process.execPath, args: [] }, {});
  /** HI-17: set by the composition root; sessions of remote workspaces run on the remote machine through it. */
  remote: RemoteSessionSupport | null = null;
  /** ED-05: the standing notes block for a new session's first prompt (set by the composition root). */
  lessonNotes: ((workspaceId: string, lessonIds: string[] | undefined) => { text: string; ids: string[] } | null) | null = null;
  /** ED-05: where each queued message came from, by queue id; recorded on its user.message. Lost on restart. */
  private readonly origins = new Map<string, MessageOrigin>();
  /** CO-16: the sender of each queued note the user delivered, by queue id; recorded on its user.message. */
  private readonly noteFroms = new Map<string, NoteFrom>();

  constructor(
    private readonly repos: Repositories,
    private readonly bus: EventBus,
    private readonly runtimes: Map<AgentId, AgentRuntime>,
    private readonly paths: HostPaths,
    private readonly policy: PermissionPolicy = profilePolicy,
    private readonly platform: NodeJS.Platform = process.platform,
  ) {}

  /** AP-10 and AP-11: the agent's questions, and Auto Answers. */
  readonly questions = new QuestionDesk({
    append: (sessionId, event) => void this.append(sessionId, event, this.live.get(sessionId)?.turn?.id ?? null),
    events: (sessionId) => this.repos.events.list(sessionId) as readonly { type: string; enabled?: boolean }[],
    audit: (sessionId, action, detail, actor) => this.audit(this.repos.sessions.require(sessionId), action, detail, actor),
    waiting: (sessionId, title) => {
      const live = this.live.get(sessionId);
      if (live) this.flush(sessionId, live);
      if (this.repos.sessions.require(sessionId).state === 'working') this.fire(sessionId, 'needs-user');
      else this.refreshInbox();
      this.notify(sessionId, 'question', 'The agent has a question', `${sessionName(this.repos, this.repos.sessions.require(sessionId))}: ${title}`);
    },
    settled: (sessionId) => this.settleWaiting(sessionId),
  });

  /** Back to work once neither a permission request nor a question waits for the user. */
  private settleWaiting(sessionId: string) {
    const live = this.live.get(sessionId);
    const session = this.repos.sessions.require(sessionId);
    if ((live?.pending.size ?? 0) === 0 && this.questions.count(sessionId) === 0 && session.state === 'waiting-on-user') this.fire(sessionId, 'user-answered');
    else this.refreshInbox();
  }

  // ---------------------------------------------------------------- events and state

  private append(sessionId: string, event: EventInput, turnId: string | null = null) {
    if (this.disposed) return null;
    const stored = this.repos.events.append({ ...event, sessionId } as NewSessionEvent, turnId);
    this.bus.emit('session.event', stored);
    return stored;
  }

  /** Appends an event on behalf of another service so it is stored and published the same way. */
  record(sessionId: string, event: EventInput, turnId: string | null = null) {
    return this.append(sessionId, event, turnId);
  }

  private emitTransient(sessionId: string, event: EventInput) {
    this.bus.emit('session.event', { ...event, sessionId, seq: this.repos.events.lastSeq(sessionId), ts: new Date().toISOString() } as never);
  }

  /** Applies a state-machine trigger. Returns false (and changes nothing) when the transition is not allowed. */
  private fire(sessionId: string, trigger: SessionTrigger, reason: string | null = null): boolean {
    if (this.disposed) return false;
    const session = this.repos.sessions.require(sessionId);
    const to = nextState(session.state, trigger);
    if (to === null) return false;
    this.setState(session, to, reason);
    return true;
  }

  private setState(session: Session, to: SessionState, reason: string | null) {
    const updated = this.repos.sessions.update(session.id, { state: to, ...(isTerminal(to) ? { endedAt: new Date().toISOString() } : {}) });
    this.append(session.id, { type: 'session.state_changed', from: session.state, to, reason });
    this.bus.emit('session.changed', { workspaceId: updated.workspaceId, session: updated });
    this.refreshInbox();
    if (isLive(session.state) && !isLive(to)) setImmediate(() => this.maybeDequeue());
  }

  /** AP-17: `kind` says whether the notification may wait for the next attention window. */
  private notify(sessionId: string, kind: NotifyKind, title: string, body: string) {
    this.bus.emit('notify', { sessionId, kind, title, body });
  }

  private audit(session: Session, action: string, detail: Record<string, unknown>, actor = 'user') {
    this.repos.audit.append({ workspaceId: session.workspaceId, sessionId: session.id, actor, action, detail });
  }

  /** AP-06: the workspace's allow and deny rules. */
  rules(workspaceId: string): PermissionRule[] {
    return this.repos.settings.get<PermissionRule[]>(rulesKey(workspaceId), []);
  }

  limits(): Limits {
    // HI-04: a stored value that is not a valid limit (0, empty, too large) falls back to the defaults.
    return readLimits(this.repos.settings.raw('limits'));
  }

  concurrencyCap(): number {
    // A cap stored before values were checked (2.5, 25, a string) is not used: the default is, as Settings shows.
    return readSetting('concurrencyCap', this.repos.settings.raw('concurrencyCap'), DEFAULT_CONCURRENCY_CAP);
  }

  /** PL-02: the cap and the sessions holding a slot, in every workspace. */
  slots(): { cap: number; live: number } {
    return { cap: this.concurrencyCap(), live: this.liveCount() };
  }

  /** PL-02: the sessions that hold a slot. */
  private liveCount(): number {
    const live = this.repos.sessions.inStates(['starting', 'working', 'waiting-on-user']);
    // A follow-up whose turn is being set up already has its slot, although its session still reads Ready.
    const settingUp = [...new Set([...this.sending, ...this.reserved])].filter((id) => !live.some((s) => s.id === id)).length;
    return live.length + settingUp;
  }

  /**
   * PL-21: set by the composition root. Called for a new session the user starts, before it is stored: the reason it
   * is held by the review budget (and the id is then held), or null.
   */
  reviewHold?: (workspaceId: string, sessionId: string) => Promise<string | null>;
  /** PL-21: whether a queued session is held by the review budget; a held one is not started for a free slot. */
  isReviewHeld?: (sessionId: string) => boolean;

  /** PL-02: the cap setting changed. A raised cap starts sessions waiting as Queued now; a lowered one stops nothing. */
  capChanged(): void {
    setImmediate(() => this.maybeDequeue());
  }

  // ---------------------------------------------------------------- queries

  protocol(sessionId: string): ProtocolMessage[] {
    return this.live.get(sessionId)?.protocol ?? [];
  }

  isLive(sessionId: string) {
    return this.live.has(sessionId);
  }

  /** WA-14: since when ADE is connecting to this session's agent, or null. */
  connectingSince(sessionId: string): string | null {
    return this.connecting.get(sessionId)?.since ?? null;
  }

  hasActiveTurn(sessionId: string) {
    return !!this.live.get(sessionId)?.turn;
  }

  /** A turn runs, or a message is on its way to the agent (which may still be starting). */
  isBusy(sessionId: string) {
    return this.hasActiveTurn(sessionId) || this.sending.has(sessionId);
  }

  /**
   * PL-22: leaves the session with nothing running and nothing about to run. `cancel` alone does nothing for a message
   * that is on its way while the agent starts: that turn would begin after the cancel. Queued messages are dropped.
   */
  async quiet(sessionId: string, timeoutMs = 15_000): Promise<void> {
    const until = Date.now() + timeoutMs;
    let cancelled = false;
    for (;;) {
      for (const q of this.repos.queue.list(sessionId)) this.repos.queue.remove(sessionId, q.id);
      this.waitingForSlot.delete(sessionId);
      if (!this.isBusy(sessionId)) return;
      if (Date.now() > until) return this.stopAgent(sessionId);
      if (!this.hasActiveTurn(sessionId)) cancelled = false;
      else if (!cancelled) {
        cancelled = true;
        void this.cancel(sessionId).catch(() => undefined);
      }
      await new Promise((r) => setTimeout(r, 40));
    }
  }

  /** SR-12: what the session's running agent advertised in `initialize`, or null when no agent runs for it now. */
  agentCapabilities(sessionId: string): AgentCapabilities | null {
    return this.live.get(sessionId)?.agent.capabilities ?? null;
  }

  /** SK-01: copies named skills into the agent's skills folder in the worktree. Set by the composition root. */
  installSkills: ((repoRoot: string, worktree: string, agentId: AgentId, names: string[]) => Promise<string[]>) | null = null;

  /** HI-16: true when the session's bench refuses what no workspace rule answers (set by the composition root). */
  benchRefuses: ((session: Session) => boolean) | null = null;
  /** RV-26: why a session cannot work in the checkout now (a trial shows there). Set by the composition root. */
  trialBlocks: ((workspaceId: string) => string | null) | null = null;

  /**
   * TM-06: ends what a session started outside its agent (its terminals in the pty process, its checks) and waits
   * until it has. Set by the composition root; never throws.
   */
  releaseProcesses: ((session: Session) => Promise<void>) | null = null;

  /** TM-06: called before a session's worktree is removed and when the session ends, after its agent stopped. */
  async releaseSessionProcesses(sessionId: string): Promise<void> {
    const session = this.repos.sessions.get(sessionId);
    if (session) await this.releaseProcesses?.(session).catch(() => undefined);
  }
  /** HI-16: told the models and modes an agent advertised each time it starts (set by the composition root). */
  onAgentStarted: ((session: Session, advertised: { models: { id: string; name: string }[]; modes: { id: string; name: string }[]; version: string | null }) => void) | null = null;

  /** Other services that add items to Needs you (workflow gates and paused runs). */
  readonly inboxSources: (() => NeedsYouItem[])[] = [];

  /** AP-12: dismisses every item that does not wait for an answer. A dismissed item stays hidden until it changes. */
  dismissInbox(): number {
    const all = this.allInbox();
    const keys = all.filter(dismissable).map(dismissKey);
    const still = new Set(all.map(dismissKey));
    const kept = this.repos.settings.get<string[]>(INBOX_DISMISSED_KEY, []).filter((k) => still.has(k));
    this.repos.settings.set(INBOX_DISMISSED_KEY, [...new Set([...kept, ...keys])].slice(-500));
    this.refreshInbox();
    return keys.length;
  }

  inbox(): NeedsYouItem[] {
    const dismissed = new Set(this.repos.settings.get<string[]>(INBOX_DISMISSED_KEY, []));
    return this.allInbox().filter((i) => !dismissable(i) || !dismissed.has(dismissKey(i)));
  }

  private allInbox(): NeedsYouItem[] {
    const items: NeedsYouItem[] = this.inboxSources.flatMap((source) => source());
    for (const [sessionId, live] of this.live) {
      const session = this.repos.sessions.get(sessionId);
      if (!session) continue;
      for (const [requestId, p] of live.pending) {
        items.push({
          id: requestId,
          sessionId,
          sessionTitle: sessionName(this.repos, session),
          kind: p.info.kind === 'think' ? 'question' : 'permission',
          // AP-13: the renderer adds the draft comment count.
          title: isPlanRequest(p.info) ? 'Plan to review' : p.info.title,
          createdAt: p.since,
          ...(session.benchRunId ? { bench: true } : {}),
        });
      }
      // AP-10: questions asked in a form wait here too.
      for (const { info: q, since } of this.questions.waitingIn(sessionId)) {
        items.push({
          id: q.requestId,
          sessionId,
          sessionTitle: sessionName(this.repos, session),
          kind: 'question',
          title: q.questions.length === 1 ? q.questions[0]!.text : q.message,
          createdAt: since,
          ...(session.benchRunId ? { bench: true } : {}),
        });
      }
    }
    const shown = new Set(this.repos.workspaces.shown().map((w) => w.id));
    for (const s of this.repos.sessions.inStates(['interrupted'])) {
      if (!shown.has(s.workspaceId) || s.loopRunId) continue; // HI-19: off the list, out of Needs you; PL-22: the loop's own item says it
      // Only the state changes: Needs you is rebuilt on every state change, and a long session has thousands of events.
      const last = this.repos.events.listOfTypes(s.id, ['session.state_changed']).at(-1);
      const reason = last?.type === 'session.state_changed' ? last.reason : null;
      items.push({
        id: `interrupted:${s.id}`,
        sessionId: s.id,
        sessionTitle: sessionName(this.repos, s),
        kind: reason?.startsWith('Setup') ? 'setup-failed' : 'interrupted',
        title: reason ?? 'The session was interrupted',
        // When it was interrupted, not when the session started.
        createdAt: last?.ts ?? s.createdAt,
        // A start that never finished (setup, worktree, agent start or its timeout) offers Try again.
        ...(this.canRetryStart(s) ? { retry: true } : {}),
      });
    }
    return items;
  }

  refreshInbox() {
    if (this.disposed) return;
    this.bus.emit('inbox.changed', this.inbox());
  }

  // ---------------------------------------------------------------- lifecycle

  /** Called once when the host starts: sessions that were live when ADE closed become Interrupted. */
  recover(): void {
    // PL-02: a follow-up that waited for a free slot when ADE closed still waits for one, and goes out when one is free.
    for (const id of this.repos.settings.get<string[]>(WAITING_FOR_SLOT_KEY, [])) {
      const s = this.repos.sessions.get(id);
      if (s && !isTerminal(s.state) && !isLive(s.state) && this.repos.queue.list(id).length) this.waitingForSlot.add(id);
    }
    this.repos.settings.set(WAITING_FOR_SLOT_KEY, [...this.waitingForSlot]);
    for (const id of this.repos.settings.get<string[]>(IN_TERMINAL_KEY, [])) {
      const s = this.repos.sessions.get(id);
      if (s && !isTerminal(s.state)) this.inTerminal.add(id);
    }
    this.repos.settings.set(IN_TERMINAL_KEY, [...this.inTerminal]);
    for (const s of this.repos.sessions.inStates(['starting', 'working', 'waiting-on-user'])) {
      this.endOpenTurns(s.id, INTERRUPTED_STOP);
      this.cancelDanglingRequests(s.id);
      this.repos.permissions.cancelDangling(s.id);
      // CN-11: a workspace setup that ADE closed in the middle of runs again before the next message.
      const reason = this.setupProgress(s.id) === 'unfinished' ? 'ADE was closed during the workspace setup. It runs again before the next message.' : 'ADE was closed while the session was running';
      this.setState(s, 'interrupted', reason);
    }
    // A background agent can ask after its session's turn ended, so the session was Ready: nobody waits for that answer.
    for (const id of new Set(this.repos.permissions.pending().map((p) => p.sessionId))) {
      this.cancelDanglingRequests(id);
      this.repos.permissions.cancelDangling(id);
    }
    setImmediate(() => this.maybeDequeue());
  }

  /**
   * AP-02: approvals and questions left unanswered when ADE closed are cancelled with an event, as a crash does, so the
   * timeline and the pinned bar stop showing them as waiting.
   */
  private cancelDanglingRequests(sessionId: string): void {
    const events = this.repos.events.listOfTypes(sessionId, ['permission.requested', 'permission.decided', 'question.asked', 'question.answered']);
    const permissions = new Set<string>();
    const questions = new Set<string>();
    for (const e of events) {
      if (e.type === 'permission.requested') permissions.add(e.requestId);
      else if (e.type === 'permission.decided') permissions.delete(e.requestId);
      else if (e.type === 'question.asked') questions.add(e.requestId);
      else if (e.type === 'question.answered') questions.delete(e.requestId);
    }
    for (const requestId of permissions) this.recordDecision(sessionId, requestId, { outcome: 'cancelled' }, 'system', null);
    for (const requestId of questions) this.append(sessionId, { type: 'question.answered', requestId, outcome: 'cancelled', answers: {}, answeredBy: 'system' });
  }

  /**
   * PL-11: gives every session from before session identity a mark, oldest first, avoiding the marks of the live
   * sessions of its workspace. Runs once at start; afterwards every session has its `session.identity` event.
   */
  backfillIdentities(): number {
    let added = 0;
    for (const workspace of this.repos.workspaces.list()) {
      const all = this.repos.sessions.list(workspace.id).reverse();
      const missing = all.filter((s) => !s.identity);
      if (!missing.length) continue;
      const held = all.filter((s) => s.identity);
      for (const s of missing) {
        const mark = assignMark(liveMarks(held, workspace.id), s.id);
        this.append(s.id, { type: 'session.identity', shape: mark.shape, fill: mark.fill, name: null, by: 'auto' });
        held.push({ ...s, identity: { ...mark, name: null } });
        added++;
      }
    }
    return added;
  }

  /** PL-11: Rename and Change mark. Fields left out keep their value; an empty name goes back to the derived one. */
  setIdentity(input: SetSessionIdentity): Session {
    const session = this.repos.sessions.get(input.sessionId);
    if (!session) throw new RpcError('not_found', 'Unknown session');
    const current = session.identity ?? { ...assignMark(liveMarks(this.repos.sessions.list(session.workspaceId), session.workspaceId, session.id), session.id), name: null };
    const name = input.name === undefined ? current.name : input.name?.trim() ? input.name.trim() : null;
    const next = { shape: input.shape ?? current.shape, fill: input.fill ?? current.fill, name };
    this.append(session.id, { type: 'session.identity', ...next, by: 'user' });
    this.audit(session, 'session.identity', { ...next });
    const updated = this.repos.sessions.require(session.id);
    this.bus.emit('session.changed', { workspaceId: updated.workspaceId, session: updated });
    // What waits for the user names its session.
    this.refreshInbox();
    return updated;
  }

  /**
   * Everything a start checks before it creates anything: the agent can be launched here, the sandbox and profile fit,
   * work in the checkout is allowed, and the base resolves to a commit. PL-03 runs it for every agent first, so a
   * compare run never leaves some of its sessions behind when another agent cannot start.
   */
  private async startCheck(input: CreateSessionInput, extra: { isolatedRepo?: string } = {}) {
    const workspace = this.repos.workspaces.get(input.workspaceId);
    if (!workspace) throw new RpcError('not_found', 'Unknown workspace');
    const runtime = this.runtimes.get(input.agentId);
    if (!runtime) throw new RpcError('agent_unavailable', `Agent ${input.agentId} is not available`);
    // HI-17: a remote workspace's agent runs on the remote machine; what matters is whether it is installed there.
    const remote = workspace.remote ? this.remote : null;
    if (workspace.remote && !remote) throw new RpcError('remote_unsupported', 'Remote workspaces are not available in this build.');
    if (remote) {
      if (input.hostSandbox) throw new RpcError('remote_unsupported', 'The host sandbox is not available for remote workspaces.');
      if (input.inPlace) throw new RpcError('remote_unsupported', 'Working in your checkout is not available for remote workspaces.');
      if (extra.isolatedRepo) throw new RpcError('remote_unsupported', 'Isolated copies are not available for remote workspaces.');
      await remote.checkAgent(workspace, runtime);
    } else {
      const launchable = 'launchable' in runtime ? await (runtime as { launchable(): Promise<{ ok: boolean; reason?: string }> }).launchable() : { ok: true };
      if (!launchable.ok) throw new RpcError('agent_unavailable', launchable.reason ?? 'The agent cannot be started');
    }

    const containment = remote ? 'none' : await this.containmentFor(input.agentId, input.hostSandbox);
    // Honest safety (rule 5): ADE cannot see or enforce a sandbox on another machine, so a remote session is not sandboxed.
    const sandboxState = remote ? 'not-sandboxed' : containment !== 'none' ? 'sandboxed' : runtime.sandboxFor(input.permissionProfile, this.platform);
    // CN-12: without a sandbox, Autonomous is full access on the user's machine: only confirmed, and only for an agent
    // that offers it.
    const fullAccess = input.permissionProfile === 'autonomous' && sandboxState !== 'sandboxed';
    if (fullAccess && !(input.fullAccess === true && runtime.fullAccessWithoutSandbox === true)) {
      throw new RpcError(
        'autonomous_requires_sandbox',
        runtime.fullAccessWithoutSandbox
          ? 'Autonomous without a sandbox is full access to this machine: confirm it first.'
          : 'Autonomous is only available when the session is sandboxed.',
      );
    }
    const inPlace = input.inPlace ?? false;
    if (inPlace) this.checkInPlace(workspace.id, input);
    // ST-02: a base that is not a commit here says so; only a repository without commits gets the "first commit" message.
    const baseRef = input.baseRef?.trim() || 'HEAD';
    if (baseRef.startsWith('-')) throw new RpcError('bad_base', `"${baseRef}" is not a branch or commit in this repository.`);
    let baseCommit: string;
    try {
      baseCommit = await revParse(workspace.rootPath, baseRef);
    } catch {
      const hasHead = baseRef !== 'HEAD' && (await revParse(workspace.rootPath, 'HEAD').then(() => true, () => false));
      if (hasHead) throw new RpcError('bad_base', `"${baseRef}" is not a branch or commit in this repository.`);
      throw new RpcError('no_commit', 'The repository needs at least one commit before a session can start.');
    }
    return { workspace, runtime, remote, containment, sandboxState, fullAccess, inPlace, baseCommit };
  }

  async create(input: CreateSessionInput, extra: { compareGroup?: string; benchRunId?: string; /** PL-22 */ loopRunId?: string; isolatedRepo?: string; modelOptional?: boolean; startedBy?: 'sentinel'; /** SM-23: the folder whose changes are brought, when not the checkout. */ bringFrom?: string; /** PL-21: a new session the user started, which the review budget may hold. */ reviewHold?: boolean } = {}): Promise<Session> {
    const checked = await this.startCheck(input, extra);
    const { workspace, remote, containment, sandboxState, fullAccess, inPlace } = checked;
    let baseCommit = checked.baseCommit;
    // ST-12: the linked repositories, checked before anything is made.
    const linkTargets = await this.linkTargets(input, workspace, inPlace, extra);

    const id = randomUUID();
    const title = input.title?.trim() || (input.prompt.length ? titleFrom(input.prompt) : 'Continued conversation');
    const wanted = input.branch ?? `agent/${input.workItemRef ? `${slugify(input.workItemRef, 20)}-${slugify(title, 30)}` : `${slugify(title, 30)}-${id.slice(0, 6)}`}`;
    const worktreesFolder = `${slugify(workspace.name, 20)}-${workspace.id.slice(0, 6)}`;
    const worktreesDir = remote ? await remote.worktreesDir(workspace, worktreesFolder) : join(this.paths.worktrees, worktreesFolder);
    // CO-03 / CO-15: a name already used by a branch, another session or a leftover folder gets `-2`, `-3`, so a
    // second session for the same work item (or two bulk items with the same name) still gets its own worktree.
    let branch: string | null = inPlace || extra.isolatedRepo ? wanted : await this.freeBranch(workspace.rootPath, workspace.id, worktreesDir, wanted, linkTargets);
    let worktreePath = join(worktreesDir, branch.slice('agent/'.length));
    if (extra.isolatedRepo) {
      // HI-16: an isolated copy is its own one-commit repository outside the repository folder; the session works in it.
      baseCommit = await revParse(extra.isolatedRepo, 'HEAD');
      branch = await currentBranch(extra.isolatedRepo);
      worktreePath = extra.isolatedRepo;
    }
    if (inPlace) {
      // CN-08: the snapshot (tracked and untracked files, without touching the user's index) is the base that
      // review diffs against and that "Discard" restores.
      baseCommit = await snapshot(workspace.rootPath, snapshotRefName(id), 'ADE snapshot before a session worked in place', true);
      branch = await currentBranch(workspace.rootPath);
      worktreePath = workspace.rootPath;
    }
    // PL-21: over the review budget in Hold mode, a new session the user starts waits as Queued until Start anyway.
    const held = extra.reviewHold && this.reviewHold ? await this.reviewHold(workspace.id, id) : null;
    const state: SessionState = held || this.liveCount() >= this.concurrencyCap() ? 'queued' : 'starting';
    const session: Session = {
      id,
      workspaceId: workspace.id,
      agentId: input.agentId,
      title,
      state,
      baseCommit,
      branch,
      worktreePath,
      permissionProfile: input.permissionProfile,
      sandboxState,
      containment,
      inPlace,
      compareGroup: extra.compareGroup ?? null,
      benchRunId: extra.benchRunId ?? null,
      ...(extra.loopRunId ? { loopRunId: extra.loopRunId } : {}), // PL-22
      ...(extra.startedBy ? { startedBy: extra.startedBy } : {}), // CO-17
      // SR-10: a conversation from the agent's own CLI is resumed with session/load once the worktree is ready.
      agentSessionId: input.continueFrom ?? null,
      workItemRef: input.workItemRef ?? null,
      createdAt: new Date().toISOString(),
      endedAt: null,
      // PL-11: a mark no other live session of this workspace has, while one is free.
      identity: { ...assignMark(liveMarks(this.repos.sessions.list(workspace.id), workspace.id), id), name: null },
    };
    this.repos.sessions.insert(session);
    this.append(id, { type: 'session.state_changed', from: null, to: state, reason: held ?? (state === 'queued' ? 'Waiting for a free slot' : null) });
    this.append(id, { type: 'session.identity', shape: session.identity!.shape, fill: session.identity!.fill, name: null, by: 'auto' });
    // ST-12: recorded before the start, so every later step (worktrees, agent, review, discard) reads the same list.
    const linked = linkTargets.length ? planLinkedWorktrees(branch!, linkTargets, join) : [];
    if (linked.length) this.append(id, { type: 'links.set', repos: linked });
    // GN-01: a reasoned first prompt is not queued: it is reasoned about once the agent is ready, then sent.
    // ED-05: standing notes go after the user's own words, in a block of their own.
    // SR-10: a continued conversation started without a message gets no notes either: nothing is sent until the user writes.
    const notes = input.prompt.length ? (this.lessonNotes?.(workspace.id, input.lessonIds) ?? null) : null;
    const prompt: PromptBlock[] = notes ? [...input.prompt, { type: 'text', text: notes.text }] : input.prompt;
    const reasoned = input.reasoning && input.reasoning.method !== 'io' && this.firstReasoned ? { content: prompt, settings: ReasoningSettings.parse(input.reasoning) } : undefined;
    if (!reasoned && prompt.length) this.origins.set(this.repos.queue.push(id, prompt), extra.startedBy ?? 'composer');
    const boot: BootOptions = {
      bringChanges: input.bringChanges ?? false,
      ...(extra.bringFrom ? { bringFrom: extra.bringFrom } : {}),
      ...(input.modeId ? { modeId: input.modeId } : {}),
      ...(input.modelId ? { modelId: input.modelId, ...(extra.modelOptional ? { modelOptional: true } : {}) } : {}),
      ...(input.skills?.length ? { skills: input.skills } : {}),
      ...(reasoned ? { reasoned } : {}),
      ...(input.continueFrom ? { continued: true } : {}),
    };
    this.bootOptions.set(id, boot);
    if (state === 'queued') this.repos.settings.set(bootKey(id), boot);
    this.audit(session, 'session.created', { agent: input.agentId, profile: input.permissionProfile, baseCommit, branch: session.branch, containment, inPlace, ...(fullAccess ? { fullAccess: true } : {}), ...(input.continueFrom ? { continuedFrom: input.continueFrom } : {}), ...(notes ? { lessons: notes.ids } : {}), ...(linked.length ? { linked: linked.map((l) => ({ name: l.name, root: l.rootPath, worktree: l.worktreePath })) } : {}) });
    this.bus.emit('session.changed', { workspaceId: workspace.id, session });
    if (state === 'starting') void this.boot(id);
    if (this.onCreated) this.inBackground(this.onCreated(session));
    return session;
  }

  /** CO-03 / CO-15: `wanted`, or `wanted-2`, `wanted-3`, ... when a branch, a session or a worktree folder has it. */
  private async freeBranch(repoRoot: string, workspaceId: string, worktreesDir: string, wanted: string, linked: readonly LinkPlanInput[] = []): Promise<string> {
    const refsOf = async (root: string) => (await git(['for-each-ref', '--format=%(refname:short)', 'refs/heads/agent/'], { cwd: root }).catch(() => '')).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const taken = new Set([
      ...(await refsOf(repoRoot)),
      ...this.repos.sessions.list(workspaceId).filter((s) => !isTerminal(s.state) && s.branch).map((s) => s.branch!),
      // ST-12: the name must be free in every linked repository too, which gets the same branch.
      ...(await Promise.all(linked.map((l) => refsOf(l.rootPath)))).flat(),
      ...linked.flatMap((l) => this.repos.sessions.list(l.workspaceId).filter((s) => !isTerminal(s.state) && s.branch).map((s) => s.branch!)),
    ]);
    const dirs = [worktreesDir, ...linked.map((l) => l.worktreesDir)];
    const free = (name: string) => !taken.has(name) && !dirs.some((d) => existsSync(join(d, name.slice('agent/'.length))));
    for (let n = 1; n < 1000; n++) {
      const candidate = n === 1 ? wanted : `${wanted}-${n}`;
      if (free(candidate)) return candidate;
    }
    throw new RpcError('branch_taken', `Every name like ${wanted} is taken.`);
  }

  /** ST-12: the session's linked repositories (none for most sessions), from its `links.set` event. */
  linkedRepos(sessionId: string): LinkedRepo[] {
    return linkedReposOf(this.repos.events.listOfTypes(sessionId, ['links.set']));
  }

  /**
   * ST-12: checks the chosen linked repositories and reads each one's HEAD. Only a plain session in a worktree may link:
   * not compare, bench, in place, remote, fenced, or on top of a session that has links (stacking).
   */
  private async linkTargets(input: CreateSessionInput, workspace: Workspace, inPlace: boolean, extra: { compareGroup?: string; benchRunId?: string; isolatedRepo?: string }): Promise<LinkPlanInput[]> {
    const baseRef = input.baseRef?.trim();
    // Stacking: a session started on a linked session's branch would see only one of its repositories.
    if (baseRef && this.repos.sessions.list(workspace.id).some((s) => s.branch === baseRef && this.linkedRepos(s.id).length)) throw new RpcError('linked', `${LINKED_REFUSED} Start from another branch.`);
    const ids = input.linkedWorkspaceIds ?? [];
    if (!ids.length) return [];
    if (extra.compareGroup || extra.benchRunId) throw new RpcError('linked', LINKED_REFUSED);
    const known = new Map(this.repos.workspaces.list().map((w) => [w.id, { id: w.id, name: w.name, rootPath: w.rootPath, remote: !!w.remote, missing: !w.remote && !existsSync(w.rootPath) }]));
    const problem = linkProblem(ids, known, { primaryId: workspace.id, primaryRemote: !!workspace.remote, inPlace, fenced: !!input.fence?.length, isolated: !!extra.isolatedRepo });
    if (problem) throw new RpcError('linked', problem);
    const out: LinkPlanInput[] = [];
    for (const id of ids) {
      const w = known.get(id)!;
      const baseCommit = await revParse(w.rootPath, 'HEAD').catch(() => null);
      if (!baseCommit) throw new RpcError('no_commit', `${w.name} needs at least one commit before it can be linked.`);
      out.push({ workspaceId: w.id, name: w.name, rootPath: w.rootPath, baseCommit, worktreesDir: join(this.paths.worktrees, `${slugify(w.name, 20)}-${w.id.slice(0, 6)}`) });
    }
    return out;
  }

  /** ST-12: makes each linked worktree that is not there yet (on a retry its branch is reused). */
  private async makeLinkedWorktrees(session: Session): Promise<void> {
    for (const l of this.linkedRepos(session.id)) {
      if (existsSync(join(l.worktreePath, '.git'))) continue;
      const spec = { repo: l.rootPath, baseCommit: l.baseCommit, branch: l.branch, path: l.worktreePath, relativePaths: session.containment === 'wsl' };
      await restoreWorktree(spec).catch((err: Error) => {
        throw new Error(`The worktree of the linked repository ${l.name} could not be made: ${err.message}`);
      });
    }
  }

  /** CN-07: which sandbox the new session runs in. Left out, the platform default applies. */
  private async containmentFor(agentId: AgentId, requested: boolean | undefined): Promise<Containment> {
    if (requested === false || (requested === undefined && !this.sandbox?.mayDefaultOn)) return 'none';
    const status = this.sandbox ? await this.sandbox.status() : null;
    const wanted = requested ?? status?.defaultOn ?? false;
    if (!wanted) return 'none';
    if (!status?.available || status.kind === 'none') {
      throw new RpcError('sandbox_unavailable', status?.reason ?? 'The host sandbox is not available on this machine.');
    }
    if (!status.agents.includes(agentId)) {
      throw new RpcError(
        'sandbox_unavailable',
        status.kind === 'wsl'
          ? `${AGENT_LABELS[agentId]} is not installed inside ${status.distro}. Install its CLI and Node.js 22 or newer there first.`
          : `${AGENT_LABELS[agentId]} cannot run inside the sandbox.`,
      );
    }
    return status.kind;
  }

  /** CN-08: opt-in, one session at a time per checkout, and nothing that needs a separate worktree. */
  private checkInPlace(workspaceId: string, input: CreateSessionInput) {
    if (!this.repos.settings.get<boolean>(RUN_IN_PLACE_SETTING, false)) {
      throw new RpcError('in_place_off', 'Working in your checkout is off. Turn it on in Settings first.');
    }
    if (input.bringChanges || input.skills?.length || input.baseRef) {
      throw new RpcError('in_place_conflict', 'A session in your checkout cannot bring changes, load skills or start from another commit.');
    }
    const busy = this.repos.sessions.list(workspaceId).find((s) => s.inPlace && !isTerminal(s.state));
    if (busy) throw new RpcError('in_place_busy', `"${givenTitle(busy)}" is already working in your checkout. Land or discard it first.`);
    const trial = this.trialBlocks?.(workspaceId); // RV-26: mutually exclusive with a trial
    if (trial) throw new RpcError('in_place_busy', trial);
  }

  private maybeDequeue() {
    if (this.disposed) return;
    const cap = this.concurrencyCap();
    // Follow-ups first: their sessions are under way and somebody is waiting for the answer.
    for (const id of [...this.waitingForSlot]) {
      if (this.liveCount() >= cap) return;
      this.waitingForSlot.delete(id);
      void this.sendNext(id).catch((err: Error) => this.append(id, { type: 'notice', level: 'error', text: err.message }));
    }
    let liveCount = this.liveCount();
    for (const s of this.repos.sessions.inStates(['queued'])) {
      if (liveCount >= cap) break;
      if (this.isReviewHeld?.(s.id)) continue; // PL-21: waits for Start anyway or a review under the budget
      if (this.fire(s.id, 'dequeue')) {
        liveCount++;
        void this.boot(s.id);
      }
    }
  }

  /**
   * Worktree, setup script, optional "bring my changes", agent start, then the first prompt. `retry` (Try again, or
   * the next message after a start that never finished) skips what already finished: a worktree that exists and a
   * workspace setup that ended well. The start options stay stored until the start has finished.
   */
  private async boot(sessionId: string, retryNow = false): Promise<void> {
    if (this.booting.has(sessionId)) return;
    this.booting.add(sessionId);
    const opts = this.bootOptions.get(sessionId) ?? this.repos.settings.get<BootOptions | null>(bootKey(sessionId), null) ?? { bringChanges: false };
    // A Try again that waited in the queue is still a retry once it gets its slot.
    const retry = retryNow || opts.retry === true;
    this.bootOptions.delete(sessionId);
    this.repos.settings.set(bootKey(sessionId), opts);
    try {
      const session = this.repos.sessions.require(sessionId);
      const workspace = this.repos.workspaces.get(session.workspaceId)!;
      // A retried start reconnects the agent conversation the first try opened, when there is one.
      const resume = opts.continued ? 'cli' : retry && !!session.agentSessionId;
      if (session.inPlace) {
        // It waited for a slot, or is started again: what the user changed in the checkout since is theirs, not the agent's.
        const waited = retry || this.repos.events.listOfTypes(sessionId, ['session.state_changed']).some((e) => e.type === 'session.state_changed' && e.to === 'queued');
        if (waited && !this.repos.turns.list(sessionId).length) {
          const baseCommit = await snapshot(workspace.rootPath, snapshotRefName(sessionId), 'ADE snapshot before a session worked in place', true);
          this.repos.sessions.update(sessionId, { baseCommit, branch: await currentBranch(workspace.rootPath) });
        }
        this.append(sessionId, { type: 'notice', level: 'warning', text: 'This session works in your checkout. Discard puts every file back to the snapshot taken when it started.' });
        await this.startAgent(sessionId, resume);
        await this.sendNext(sessionId);
        if (opts.reasoned) {
          await this.firstReasoned?.(sessionId, opts.reasoned.content, opts.reasoned.settings);
          await this.sendNext(sessionId);
        }
        this.repos.settings.delete(bootKey(sessionId));
        this.readyIfIdle(sessionId);
        return;
      }
      // HI-16: an isolated copy already is the session's repository; there is no worktree to add.
      const isolated = isIsolatedCopy(session);
      const worktreeThere = isolated || (await this.worktreeExists(session.worktreePath!));
      const progress = this.setupProgress(sessionId);
      if (progress !== 'finished' || !worktreeThere) {
        // CN-11: recorded first, so a restart before the worktree exists, or in the middle of setup, is known.
        const rerun = progress !== 'none';
        this.append(sessionId, { type: 'setup.started', rerun });
        if (rerun) {
          this.append(sessionId, {
            type: 'notice',
            level: 'info',
            text: worktreeThere ? 'The workspace setup did not finish last time, so it runs again before the agent starts.' : 'The worktree was not made before the start was cut off, so ADE makes it now from the recorded base commit, then runs the workspace setup.',
          });
        }
        let warm: WarmClaim | null = null;
        if (!worktreeThere) {
          const spec = { repo: workspace.rootPath, baseCommit: session.baseCommit!, branch: session.branch!, path: session.worktreePath!, relativePaths: session.containment === 'wsl' };
          // CN-14: a first start takes a spare worktree when there is one; otherwise Git makes it as before.
          const claiming = !rerun && this.warm ? this.warm.claimForSession(session, workspace) : Promise.resolve(null);
          // Git writes every file of the repository here, which can take a while: whoever removes the folder waits for it.
          const making = claiming.then((claim) => {
            warm = claim;
            return claim ? undefined : rerun ? restoreWorktree(spec) : createWorktree(spec);
          });
          this.making.set(sessionId, making);
          await making.finally(() => this.making.delete(sessionId));
          if (warm) this.append(sessionId, { type: 'notice', level: 'info', text: warmNotice((warm as WarmClaim).change) });
        }
        const setup = await this.runSetup(session, workspace.rootPath, rerun, (warm as WarmClaim | null)?.reused === true);
        // Closed or discarded meanwhile: nothing more is started, and nobody is told that it failed.
        if (setup.stopped || this.disposed || this.ending.has(sessionId) || this.repos.sessions.require(sessionId).state !== 'starting') {
          this.fire(sessionId, 'crashed', 'Stopped during the workspace setup');
          return;
        }
        if (!setup.ok) {
          this.append(sessionId, { type: 'setup.finished', ok: false });
          if (this.repos.queue.list(sessionId).length) {
            this.append(sessionId, { type: 'notice', level: 'error', text: `Setup failed (${setup.message}), so the message was not sent. It stays in the queue; fix the setup and press Try again in Needs you, or send again.` });
          }
          this.fire(sessionId, 'crashed', `Setup failed: ${setup.message}`);
          this.notify(sessionId, 'setup-failed', 'Setup failed', sessionName(this.repos, session));
          return;
        }
        if (opts.bringChanges) {
          const res = await bringChanges(opts.bringFrom ?? workspace.rootPath, session.worktreePath!);
          if (res.files.length || !opts.bringFrom) this.append(sessionId, { type: 'notice', level: 'info', text: `Brought ${res.files.length} changed file(s) from ${opts.bringFrom && opts.bringFrom !== workspace.rootPath ? 'the folder the conversation was in' : 'your checkout'}.` });
        }
        if (opts.skills?.length) {
          if (!this.installSkills) throw new Error('Skills are not available.');
          const copied = await this.installSkills(workspace.rootPath, session.worktreePath!, session.agentId, opts.skills);
          this.repos.settings.set(skillsKey(sessionId), opts.skills);
          this.append(sessionId, { type: 'notice', level: 'info', text: `Loaded skills for this session: ${opts.skills.join(', ')}${copied.length < opts.skills.length ? ' (the repository already has some of them)' : ''}.` });
        }
        this.append(sessionId, { type: 'setup.finished', ok: true });
      }
      await this.makeLinkedWorktrees(session); // ST-12
      const own = opts.modelId && this.ownModels(session.agentId).some((m) => m.id === opts.modelId) ? opts.modelId : null;
      if (own) this.wantedModel.set(sessionId, own);
      try {
        await this.startAgent(sessionId, resume);
      } finally {
        this.wantedModel.delete(sessionId);
      }
      if (opts.modeId) await this.setMode(sessionId, opts.modeId).catch(() => undefined);
      if (opts.modelId) {
        const { agent } = this.live.get(sessionId)!;
        const unknown = await (own && agent.currentModelId === own ? Promise.resolve() : agent.setModel(opts.modelId, !!own)).then(() => false, (err: unknown) => {
          if (!opts.modelOptional) throw err;
          return true;
        });
        if (!unknown) this.append(sessionId, { type: 'options.changed', options: agent.options ?? [], chosen: agent.options?.find((o) => o.category === 'model')?.id ?? null });
        this.append(sessionId, unknown ? { type: 'notice', level: 'warning', text: `This agent stands in for another one and does not offer ${opts.modelId}, so it uses its own model.` } : { type: 'notice', level: 'info', text: `Using the model ${opts.modelId}.` });
      }
      await this.sendNext(sessionId);
      if (opts.reasoned) {
        // CoT queues its prompt at once (sent below); the searching methods send it themselves when they finish.
        await this.firstReasoned?.(sessionId, opts.reasoned.content, opts.reasoned.settings);
        await this.sendNext(sessionId);
      }
      this.repos.settings.delete(bootKey(sessionId));
      this.readyIfIdle(sessionId);
    } catch (err) {
      const message = err instanceof AgentAuthRequiredError ? `${err.message} Open the agent's own terminal UI to sign in.` : (err as Error).message;
      this.append(sessionId, { type: 'notice', level: 'error', text: message });
      if (err instanceof StartTimeoutError) {
        this.append(sessionId, {
          type: 'notice',
          level: 'info',
          text: `The agent was stopped.${this.repos.queue.list(sessionId).length ? ' Your message stays in the queue.' : ''} Press Try again in Needs you, or raise the start timeout in Settings, Agent limits. The first run of an agent can be slow while its adapter installs.`,
        });
      }
      // The agent may be running by now (a model it does not offer): Try again starts another one.
      await this.stopAgent(sessionId);
      if (this.fire(sessionId, 'crashed', message.slice(0, 300))) this.notify(sessionId, 'start-failed', 'Session failed to start', message.slice(0, 200));
    } finally {
      this.booting.delete(sessionId);
    }
  }

  /** SR-10: a session that started with nothing to send (a continued CLI conversation) waits ready for the user. */
  private readyIfIdle(sessionId: string): void {
    if (this.repos.sessions.require(sessionId).state !== 'starting') return;
    if (this.live.get(sessionId)?.turn || this.sending.has(sessionId) || (this.repos.queue.list(sessionId).length && !this.held.has(sessionId))) return;
    this.fire(sessionId, 'agent-ready', 'The conversation is loaded; write the next message');
  }

  /** Whether the session's worktree is there (its `.git` link), locally or on the remote machine (HI-17). */
  private async worktreeExists(path: string): Promise<boolean> {
    const remoteFs = remoteFor(path)?.fs ?? null;
    return remoteFs ? !!(await remoteFs.stat(join(path, '.git')).catch(() => null)) : existsSync(join(path, '.git'));
  }

  /**
   * CN-11: the session's workspace preparation, from its events: never started (`none`, also sessions from before the
   * events existed), started without finishing well (`unfinished`: ADE closed or it failed), or `finished`.
   */
  setupProgress(sessionId: string): 'none' | 'unfinished' | 'finished' {
    let progress: 'none' | 'unfinished' | 'finished' = 'none';
    for (const e of this.repos.events.listOfTypes(sessionId, ['setup.started', 'setup.finished'])) {
      if (e.type === 'setup.started') progress = 'unfinished';
      else if (e.type === 'setup.finished' && e.ok) progress = 'finished';
    }
    return progress;
  }

  /**
   * An interrupted session whose start never finished: its setup was cut off or failed, or no turn ever ran (the
   * worktree was never made, the agent did not start or timed out). Try again, and its next message, start it again.
   */
  canRetryStart(session: Session): boolean {
    if (session.state !== 'interrupted' || this.booting.has(session.id)) return false;
    return this.setupProgress(session.id) === 'unfinished' || this.repos.turns.list(session.id).length === 0;
  }

  /** Try again: an interrupted session whose start never finished goes back to Starting and boots again. */
  retryStart(sessionId: string): Session {
    const session = this.repos.sessions.require(sessionId);
    if (!this.canRetryStart(session)) throw new RpcError('invalid_state', 'Only a session whose start did not finish can be started again.');
    this.restartBoot(sessionId);
    return this.repos.sessions.require(sessionId);
  }

  private restartBoot(sessionId: string): boolean {
    // PL-02: a start again is a start: while the cap is reached it waits as Queued, and boots as a retry once dequeued.
    const full = this.liveCount() >= this.concurrencyCap();
    if (!this.fire(sessionId, full ? 'requeue' : 'retry', full ? 'Waiting for a free slot' : 'Starting again')) return false;
    this.audit(this.repos.sessions.require(sessionId), 'session.retryStart', full ? { queued: true } : {});
    if (full) {
      const opts = this.bootOptions.get(sessionId) ?? this.repos.settings.get<BootOptions | null>(bootKey(sessionId), null) ?? { bringChanges: false };
      this.bootOptions.delete(sessionId);
      this.repos.settings.set(bootKey(sessionId), { ...opts, retry: true });
    } else void this.boot(sessionId, true);
    return true;
  }

  /** CN-11: set by the composition root; true when the session's worktree was slimmed since its last setup. */
  needsSetup: ((sessionId: string) => boolean) | null = null;
  /** CN-11: clears the mark once setup ran again. */
  setupDone: ((sessionId: string) => void) | null = null;

  /** CN-11: setup again on an existing worktree, before a prompt. Files already copied in are left as they are. */
  private async setupBeforePrompt(sessionId: string): Promise<boolean> {
    if (this.sending.has(sessionId)) return false;
    this.sending.add(sessionId);
    try {
      const session = this.repos.sessions.require(sessionId);
      const workspace = this.repos.workspaces.get(session.workspaceId);
      if (!workspace || !session.worktreePath) return true;
      this.append(sessionId, { type: 'notice', level: 'info', text: 'This worktree was slimmed, so the workspace setup runs before the next prompt.' });
      const setup = await this.runSetup(session, workspace.rootPath, true);
      if (!setup.ok) {
        this.append(sessionId, { type: 'notice', level: 'error', text: `Setup failed (${setup.message}), so the message was not sent. It stays in the queue; fix the setup and send again.` });
        return false;
      }
      this.setupDone?.(sessionId);
      return true;
    } finally {
      this.sending.delete(sessionId);
    }
  }

  /** The agent process and the commands it started through ADE (CN-11 attributes their processes to the worktree). */
  agentPids(sessionId: string): { agent: number | null; commands: number[] } {
    const agent = this.live.get(sessionId)?.agent;
    return { agent: agent?.pid ?? null, commands: agent?.commandPids?.() ?? [] };
  }

  /** CN-14: set by the composition root; hands a first start a spare worktree when one is ready. */
  warm: { claimForSession(session: Session, workspace: Workspace): Promise<WarmClaim | null> } | null = null;

  /** `commandsDone`: the worktree came from a warm spare whose setup still fits (CN-14); only the copy list runs. */
  private async runSetup(session: Session, repoRoot: string, rerun = false, commandsDone = false): Promise<{ ok: true; stopped?: false } | { ok: false; message: string; stopped?: boolean }> {
    if (this.ending.has(session.id)) return { ok: false, message: 'closed', stopped: true };
    const { config, error, exists } = await readWorkspaceConfig(repoRoot);
    if (error) {
      this.append(session.id, { type: 'notice', level: 'error', text: `.ade/workspace.yaml is invalid: ${error}` });
      return { ok: false, message: 'invalid .ade/workspace.yaml' };
    }
    if (!exists) return { ok: true };
    // CN-11: on a second run a file copied in before may have been edited in the worktree; it is never overwritten.
    const remoteFs = remoteFor(session.worktreePath)?.fs ?? null;
    const inWorktree = async (f: string) => (remoteFs ? !!(await remoteFs.stat(join(session.worktreePath!, f)).catch(() => null)) : existsSync(join(session.worktreePath!, f)));
    const copy = rerun ? (await Promise.all(config.copy.map(async (f) => ((await inWorktree(f)) ? null : f)))).filter((f): f is string => f !== null) : config.copy;
    if (copy.length) {
      const copied = await copyFiles(repoRoot, session.worktreePath!, copy);
      this.append(session.id, { type: 'notice', level: 'info', text: `Copied ${copied.length} file(s) into the worktree.` });
    }
    for (const raw of commandsDone ? [] : config.setup) {
      const [cmd, ...args] = toArgv(raw);
      if (!cmd) continue;
      if (this.ending.has(session.id)) return { ok: false, message: 'closed', stopped: true };
      const started = Date.now();
      const res: SetupResult = remoteFs && this.remote ? await this.remote.exec(session.worktreePath!, [cmd, ...args], config.setupTimeoutSeconds * 1000) : await this.setupCommand(session, [cmd, ...args], config.setupTimeoutSeconds);
      const line = [cmd, ...args].join(' ');
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      if (res.code !== 0) {
        if (res.stopped) return { ok: false, message: line, stopped: true };
        this.append(session.id, { type: 'notice', level: 'error', text: `Setup command failed (${res.code === null ? 'stopped' : `exit ${res.code}`}, ${seconds} s): ${line}\n${res.output.slice(-4000)}` });
        return { ok: false, message: line };
      }
      this.append(session.id, { type: 'notice', level: 'info', text: `Setup: ${line} (${seconds} s)` });
    }
    return { ok: true };
  }

  /** Worktrees Git is writing now, by session. */
  private readonly making = new Map<string, Promise<unknown>>();
  /** Sessions being closed: their start goes no further. */
  private readonly ending = new Set<string>();

  /** Workspace setup commands that run now, by session, so ending the session ends them with everything they started. */
  private readonly settingUp = new Map<string, AbortController>();

  /** One setup command, found as a terminal finds it (`pnpm` is a .cmd file on Windows). */
  private async setupCommand(session: Session, argv: string[], timeoutSeconds: number): Promise<SetupResult> {
    const stop = new AbortController();
    const timeout = AbortSignal.timeout(timeoutSeconds * 1000);
    this.settingUp.set(session.id, stop);
    try {
      const res = await runArgv(argv, { cwd: session.worktreePath!, resolve: this.resolveCommand, env: {}, signal: AbortSignal.any([stop.signal, timeout]) });
      if (stop.signal.aborted) return { code: null, output: '', stopped: true };
      if (!res) return { code: 127, output: `${argv[0]} was not found on the PATH.` };
      return timeout.aborted ? { code: null, output: `${res.output}\nIt took longer than ${timeoutSeconds} seconds.` } : res;
    } finally {
      this.settingUp.delete(session.id);
    }
  }

  /** `resume`: true reconnects ADE's own conversation; 'cli' continues one started in the agent's CLI (SR-10); 'terminal' takes ADE's own back from a terminal, with what was said there (SM-23). */
  private async startAgent(sessionId: string, resume: boolean | 'cli' | 'terminal' | 'message-from-terminal' = false, early = false): Promise<LiveSession> {
    // Nothing would end an agent that starts after its session, or ADE, was closed.
    if (this.disposed || this.ending.has(sessionId)) throw new Error('The agent start was stopped.');
    // An agent that hangs while starting is stopped by Close, hand-off and shutdown (stopAgent) through this signal.
    const abort = new AbortController();
    this.startingAgents.set(sessionId, abort);
    this.inTerminal.delete(sessionId);
    const entry = { since: new Date().toISOString(), done: this.launchAgent(sessionId, resume, abort, early) };
    this.connecting.set(sessionId, entry);
    this.bus.emit('session.connecting', { sessionId, since: entry.since });
    try {
      return await entry.done;
    } finally {
      if (this.startingAgents.get(sessionId) === abort) this.startingAgents.delete(sessionId);
      if (this.connecting.get(sessionId) === entry) {
        this.connecting.delete(sessionId);
        this.bus.emit('session.connecting', { sessionId, since: null });
      }
    }
  }

  /** The session's running agent: the one there is, the one being started, or a new start of the same conversation. */
  private async connectedAgent(sessionId: string): Promise<LiveSession> {
    await this.connecting.get(sessionId)?.done.catch(() => undefined);
    // SM-23: a message to a conversation that went on in a terminal brings back what was said there too.
    return this.live.get(sessionId) ?? (await this.startAgent(sessionId, this.inTerminal.has(sessionId) ? 'message-from-terminal' : true));
  }

  /**
   * WA-14: connects a session at rest to its agent while the user writes, so the message does not wait for it. Only the
   * plain case; anything that needs more than starting the agent is left to the message itself. A start that fails is
   * not reported: the message tries again and says what is wrong.
   */
  connect(sessionId: string): void {
    const session = this.repos.sessions.require(sessionId);
    if (this.disposed || !['ready', 'interrupted'].includes(session.state) || !session.agentSessionId || !session.worktreePath) return;
    if (this.live.has(sessionId) || this.connecting.has(sessionId) || this.booting.has(sessionId) || this.sending.has(sessionId) || this.ending.has(sessionId) || this.inTerminal.has(sessionId)) return;
    // A remote machine may ask to sign in, and a missing worktree or an unfinished setup needs the user.
    if (this.repos.workspaces.get(session.workspaceId)?.remote || !existsSync(session.worktreePath) || this.canRetryStart(session) || this.needsSetup?.(sessionId)) return;
    if (this.liveCount() >= this.concurrencyCap()) return;
    void this.startAgent(sessionId, true, true).catch(() => undefined);
  }

  private async launchAgent(sessionId: string, how: boolean | 'cli' | 'terminal' | 'message-from-terminal', abort: AbortController, early: boolean): Promise<LiveSession> {
    let resume = how === 'message-from-terminal' ? 'terminal' : how;
    const session = this.repos.sessions.require(sessionId);
    const runtime = this.runtimes.get(session.agentId);
    if (!runtime) throw new Error(`Agent ${session.agentId} is not available`);
    const protocol: ProtocolMessage[] = [];
    const workspace = this.repos.workspaces.get(session.workspaceId)!;
    let wrapper: LaunchWrapper | null = null;
    if (workspace.remote) {
      if (!this.remote) throw new Error('Remote workspaces are not available in this build.');
      // HI-17: a host the user disconnected (or that needs them) refuses in words before anything starts.
      await this.remote.ready(workspace);
      wrapper = await this.remote.wrapper(workspace, runtime);
    } else if (session.containment !== 'none') {
      if (!this.sandbox) throw new Error('The host sandbox is not available; the session will not start without it.');
      // ST-12: every linked worktree, and its repository's Git folder (worktree commits write there), is writable too.
      const linkedWritable = (await Promise.all(this.linkedRepos(sessionId).map(async (l) => [l.worktreePath, await gitCommonDir(l.rootPath)]))).flat();
      wrapper = await this.sandbox.wrapperFor(session, isIsolatedCopy(session) ? session.worktreePath! : workspace.rootPath, [this.paths.fakeAgentState, ...linkedWritable]);
    }
    const mcpServers = await this.mcpServersFor(session.workspaceId, sessionId);
    // The start timeout aborts a start the agent never answers, which ends its process tree and frees its slot.
    const limitMs = this.startTimeoutMs();
    let timedOut = false;
    const stopClock =
      limitMs > 0
        ? startClock(limitMs, () => this.agentInstalling?.(session.agentId) ?? false, () => {
            timedOut = true;
            abort.abort();
          })
        : () => undefined;
    const extraEnv = session.startedBy === 'sentinel' ? await neverMergeEnv(session.worktreePath!) : undefined; // CO-17
    const linked = this.linkedRepos(sessionId); // ST-12
    if (abort.signal.aborted) {
      stopClock();
      throw new Error('The agent start was stopped.');
    }
    const ownModels = this.ownModels(session.agentId);
    const wanted = ownModels.length ? this.chosenModel(sessionId) : null;
    const launch = (resumeSessionId: string | null) =>
      runtime.start({
        ...(ownModels.length ? { ownModels: { list: ownModels, chosen: ownModels.some((m) => m.id === wanted) ? wanted : null } } : {}),
        ...(extraEnv ? { extraEnv } : {}),
        signal: abort.signal,
        ...(wrapper ? { wrapper } : {}),
        cwd: session.worktreePath!,
        ...(linked.length ? { additionalDirectories: linked.map((l) => l.worktreePath) } : {}),
        permissionProfile: session.permissionProfile,
        mcpServers,
        ...(resumeSessionId ? { resumeSessionId } : {}),
        ...(resume === 'cli' || resume === 'terminal' ? { replayHistory: true } : {}),
        promptSuggestions: this.repos.settings.get<boolean>(PROMPT_SUGGESTIONS_SETTING, true) !== false,
        baseEnv: {
          ...process.env,
          ADE_FAKE_STATE_DIR: this.paths.fakeAgentState,
          ...agentSettingsEnv(session.agentId, this.repos.settings.get<boolean>(CLAUDE_NO_CONSOLES_SETTING, false)),
        },
        onProtocolMessage: (direction, body) => {
          protocol.push({ ts: new Date().toISOString(), direction, body });
          if (protocol.length > PROTOCOL_RING) protocol.splice(0, protocol.length - PROTOCOL_RING);
        },
      });
    let agent: AgentSession;
    let reloaded = false;
    try {
      if (resume && session.agentSessionId) {
        try {
          agent = await launch(session.agentSessionId);
          reloaded = agent.capabilities.loadSession || agent.capabilities.resumeSession === true;
        } catch (err) {
          // A fresh start would drop the conversation the user is bringing back; it stays where it is, and can be tried again.
          // Nor does an early connect give it up: the message itself decides that.
          if (abort.signal.aborted || how === 'terminal' || early) throw err;
          // A message must not wait for ever on a conversation that is gone: it starts fresh, and the timeline says so.
          resume = true;
          agent = await launch(null);
        }
      } else agent = await launch(null);
    } catch (err) {
      if (timedOut) throw new StartTimeoutError(limitMs);
      if (err instanceof AgentAuthRequiredError && !workspace.remote) this.onSignIn?.(session.agentId, true);
      throw err;
    } finally {
      stopClock();
      if (this.startingAgents.get(sessionId) === abort) this.startingAgents.delete(sessionId);
    }
    const live: LiveSession = { agent, coalescer: new ChunkCoalescer(), turn: null, pending: new Map(), protocol, closing: false, turnTimer: null };
    this.live.set(sessionId, live);
    this.rememberAgentSession(sessionId, agent.agentSessionId);
    this.repos.sessions.update(sessionId, { agentSessionId: agent.agentSessionId });
    this.append(sessionId, { type: 'agent.features', subagents: agent.capabilities.subagents ?? false, images: agent.capabilities.promptImage, conversation: reloaded ? 'same' : 'new' });
    if (!workspace.remote) this.onSignIn?.(session.agentId, false);
    if (linked.length) {
      // ST-12: an agent that takes extra workspace roots got them on session/new; any other is told in the next prompt
      // of a new conversation, and the header says that nothing enforces it.
      const how = agent.capabilities.additionalDirectories ? 'agent' : 'prompt';
      this.append(sessionId, { type: 'links.directories', how });
      live.linkNote = how === 'prompt' && (!reloaded || resume === 'cli');
    }
    // HI-02: the audit log records which agent and which version of it ran, each time it starts (a version can change
    // between a session's start and its continuation).
    this.audit(session, 'agent.started', { agent: session.agentId, version: agent.capabilities.agentVersion ?? null, resumed: !!resume });
    // Started again in the same conversation: an agent that begins in its own default mode goes back to the one this
    // session was in, so a session in Plan does not start to edit.
    const was = resume === true || resume === 'terminal' ? this.repos.events.listOfTypes(sessionId, ['mode.changed']).at(-1) : undefined;
    if (was?.type === 'mode.changed' && agent.currentModeId && was.modeId !== agent.currentModeId && agent.modes.some((m) => m.id === was.modeId) && !modeRefusal(session.permissionProfile, was.modeId)) {
      const name = agent.modes.find((m) => m.id === was.modeId)!.name;
      const back = await agent.setMode(was.modeId).then(() => true, () => false);
      if (!back) this.append(sessionId, { type: 'notice', level: 'warning', text: `The agent started again and could not go back to ${name}. Choose the mode again before you go on.` });
      this.append(sessionId, { type: 'mode.changed', modeId: back ? was.modeId : agent.currentModeId, available: agent.modes });
    } else if (agent.modes.length && agent.currentModeId) this.append(sessionId, { type: 'mode.changed', modeId: agent.currentModeId, available: agent.modes });
    await this.restoreOptions(sessionId, agent);
    if (agent.options?.length) this.append(sessionId, { type: 'options.changed', options: agent.options, chosen: null });
    try {
      this.onAgentStarted?.(session, { models: agent.models.map((m) => ({ id: m.id, name: m.name })), modes: agent.modes.map((m) => ({ id: m.id, name: m.name })), version: agent.capabilities.agentVersion ?? null });
    } catch {
      // never fails a start
    }
    // The first listener gets the replayed conversation at once, before this call returns.
    let replayed: AgentEvent[] | null = [];
    agent.onEvent((e) => (replayed ? replayed.push(e) : this.onAgentEvent(sessionId, live, e)));
    const replay = replayed;
    replayed = null;
    const missed = this.replay(sessionId, live, replay, resume === 'terminal');
    // WA-13: usage reports go to the context watch as they arrive; the last one is also stored with the turn end.
    // WA-14: a report with only a cost goes out too, for the live usage in the Now strip; the context watch reads
    // only reports with both `used` and `size`.
    agent.onUsage?.((u) => {
      if (this.live.get(sessionId) !== live) return;
      // ST-08: a limit window the agent reported goes to the usage service.
      if (u.limit) this.bus.emit('usage.report', { sessionId, turnId: live.turn?.id ?? null, limit: u.limit });
      const window = u.contextUsed !== null && u.contextSize !== null;
      if (!window && u.costUsd === null) return;
      this.bus.emit('context.usage', {
        sessionId,
        turnId: live.turn?.id ?? null,
        used: window ? u.contextUsed : null,
        size: window ? u.contextSize : null,
        costUsd: u.costUsd,
      });
    });
    agent.onPermissionRequest((info, signal) => this.onPermissionRequest(sessionId, live, info, signal));
    agent.onQuestion?.((info, signal) => {
      this.flush(sessionId, live);
      return this.questions.ask(sessionId, info, signal);
    });
    void agent.exited.then((exit) => {
      if (this.live.get(sessionId) === live && !live.closing) this.onCrash(sessionId, live, exit.error ?? `The agent exited (code ${exit.code}).`);
    });
    if (resume === 'terminal') {
      this.append(sessionId, {
        type: 'notice',
        level: missed === null ? 'warning' : 'info',
        text: missed === null ? 'Back from the terminal. The agent knows what was said there, but ADE could not tell which part is new, so it is not shown here.' : missed ? 'Back from the terminal, with what was said there.' : 'Back from the terminal. Nothing new was said there.',
      });
    } else if (resume === 'cli') {
      this.append(sessionId, {
        type: 'notice',
        level: reloaded ? 'info' : 'warning',
        text: reloaded
          ? 'Continued the conversation from the agent’s CLI. The agent now works in this session’s worktree, not in the folder the conversation started in.'
          : 'The agent could not load the conversation from its CLI, so this session starts fresh.',
      });
    } else if (resume) {
      this.append(sessionId, {
        type: 'notice',
        level: 'info',
        text: reloaded ? 'Reconnected to the agent session.' : 'The agent could not reload the conversation; it starts fresh in the same worktree.',
      });
    }
    return live;
  }

  /**
   * WA-01: the text streaming now and not stored yet, as chunks that say where they start. Opening a session mid-stream
   * folds them in, so the reply shows whole and not only what streams after the opening.
   */
  streaming(sessionId: string): SessionEvent[] {
    const live = this.live.get(sessionId);
    if (!live) return [];
    const seq = this.repos.events.lastSeq(sessionId);
    const ts = new Date().toISOString();
    return live.coalescer.peek().map(
      (m) =>
        ({
          sessionId,
          seq,
          ts,
          type: m.kind === 'message' ? 'agent.message.chunk' : 'agent.thought.chunk',
          messageId: m.messageId,
          text: m.text,
          offset: m.offset,
          ...(m.parentToolCallId ? { parentToolCallId: m.parentToolCallId } : {}),
        }) as SessionEvent,
    );
  }

  /** Stores buffered text: every stream's, or (WA-12) only the main agent's or one sub-agent's. */
  private flush(sessionId: string, live: LiveSession, stream?: string | null) {
    for (const m of stream === undefined ? live.coalescer.flush() : live.coalescer.flushStream(stream)) {
      const parent = m.parentToolCallId ? { parentToolCallId: m.parentToolCallId } : {};
      // WA-14: when the first chunk arrived, so the step's duration can be rebuilt from the log.
      const started = m.startedAt ? { startedAt: m.startedAt } : {};
      this.append(
        sessionId,
        m.kind === 'message'
          ? { type: 'agent.message', messageId: m.messageId, text: m.text, ...parent, ...started }
          : { type: 'agent.thought', messageId: m.messageId, text: m.text, ...parent, ...started },
        live.turn?.id ?? null,
      );
    }
  }

  private onAgentEvent(sessionId: string, live: LiveSession, e: AgentEvent) {
    if (e.type === 'agent.message.chunk' || e.type === 'agent.thought.chunk') {
      const offset = live.coalescer.push(e.type === 'agent.message.chunk' ? 'message' : 'thought', e.messageId, e.text, e.parentToolCallId ?? null, new Date().toISOString());
      this.emitTransient(sessionId, { ...e, offset });
      return;
    }
    if (e.type === 'command.output') {
      this.emitTransient(sessionId, e);
      return;
    }
    // Keep stored order equal to what the user saw: finish buffered text before the next item. Sub-agents run side
    // by side (WA-12), so an update only ends the text of its own stream.
    const stream = e.type === 'tool.call' || e.type === 'tool.update' ? (e.parentToolCallId ?? null) : undefined;
    this.flush(sessionId, live, stream);
    this.append(sessionId, e, live.turn?.id ?? null);
  }

  private onPermissionRequest(sessionId: string, live: LiveSession, info: PermissionRequestInfo, signal: AbortSignal): Promise<PermissionDecision> {
    this.flush(sessionId, live);
    const session = this.repos.sessions.require(sessionId);
    this.repos.permissions.insert({ id: info.requestId, sessionId, turnId: live.turn?.id ?? null, toolCallId: info.toolCallId, title: info.title, options: info.options });
    this.append(sessionId, { type: 'permission.requested', requestId: info.requestId, toolCallId: info.toolCallId, title: info.title, kind: info.kind, detail: info.detail, options: info.options }, live.turn?.id ?? null);

    // CO-17: a Sentinel session never merges or pushes. Nothing can allow it: no rule, no profile, and it is not asked.
    if (session.startedBy === 'sentinel' && sentinelRefuses(info)) {
      const reject = info.options.find((o) => o.kind === 'reject_once') ?? info.options.find((o) => o.kind === 'reject_always');
      const decision: PermissionDecision = reject ? { outcome: 'selected', optionId: reject.optionId } : { outcome: 'cancelled' };
      this.recordDecision(sessionId, info.requestId, decision, SENTINEL_REFUSED, 'The Sentinel never merges or pushes. Merge on GitHub; push with Push to pull request on its page.');
      this.audit(session, 'permission.decided', { requestId: info.requestId, title: info.title, decision }, SENTINEL_REFUSED);
      return Promise.resolve(decision);
    }

    // AP-06: workspace rules answer first; then the permission profile. Every automatic answer is logged.
    // AP-13: never a plan review: no rule answers one (and no profile does, see permission-policy.ts).
    // AP-01: Read-only wins over an "allow" rule; a "deny" rule holds in every profile.
    const ruled = isPlanRequest(info) ? null : ruleAnswer(this.rules(session.workspaceId), info);
    const byRule = ruled && (ruled.rule.decision === 'deny' || ruleMayAllow(session.permissionProfile, info.kind)) ? ruled : null;
    const auto = byRule ?? this.policy.autoAnswer(session.permissionProfile, info, { outsideWorktree: namesOutside(session.worktreePath, info.locations, this.linkedRepos(sessionId).map((l) => l.worktreePath)) });
    if (auto) {
      this.recordDecision(sessionId, info.requestId, auto.decision, auto.decidedBy, byRule ? `Workspace rule: ${byRule.rule.decision} "${byRule.rule.pattern}"` : null);
      this.audit(
        session,
        'permission.decided',
        { requestId: info.requestId, title: info.title, decision: auto.decision, ...(byRule ? { rule: byRule.rule } : {}) },
        auto.decidedBy,
      );
      return Promise.resolve(auto.decision);
    }
    // HI-16: a bench that refuses what no rule answers refuses here; the refusal is counted in the attempt's score.
    if (session.benchRunId && this.benchRefuses?.(session)) {
      const reject = info.options.find((o) => o.kind === 'reject_once') ?? info.options.find((o) => o.kind === 'reject_always');
      const decision: PermissionDecision = reject ? { outcome: 'selected', optionId: reject.optionId } : { outcome: 'cancelled' };
      this.recordDecision(sessionId, info.requestId, decision, BENCH_REFUSED, 'Bench: refused because no workspace rule answers it');
      this.audit(session, 'permission.decided', { requestId: info.requestId, title: info.title, decision, bench: true }, BENCH_REFUSED);
      return Promise.resolve(decision);
    }

    return new Promise<PermissionDecision>((resolve) => {
      live.pending.set(info.requestId, { info, resolve, since: new Date().toISOString() });
      signal.addEventListener('abort', () => this.decide(sessionId, info.requestId, { outcome: 'cancelled' }, 'system', null), { once: true });
      if (this.repos.sessions.require(sessionId).state === 'working') this.fire(sessionId, 'needs-user');
      else this.refreshInbox();
      this.notify(sessionId, info.kind === 'think' ? 'question' : isPlanRequest(info) ? 'plan-review' : 'permission', info.kind === 'think' ? 'The agent has a question' : isPlanRequest(info) ? 'The agent has a plan for you to review' : 'The agent needs your approval', `${sessionName(this.repos, this.repos.sessions.require(sessionId))}: ${info.title}`);
    });
  }

  private recordDecision(sessionId: string, requestId: string, decision: PermissionDecision, decidedBy: string, note: string | null) {
    this.repos.permissions.decide(requestId, decision, decidedBy);
    this.append(sessionId, { type: 'permission.decided', requestId, decision, decidedBy, note });
  }

  private decide(sessionId: string, requestId: string, decision: PermissionDecision, decidedBy: string, note: string | null): boolean {
    const live = this.live.get(sessionId);
    const pending = live?.pending.get(requestId);
    if (!live || !pending) return false;
    live.pending.delete(requestId);
    this.recordDecision(sessionId, requestId, decision, decidedBy, note);
    const session = this.repos.sessions.require(sessionId);
    this.audit(session, 'permission.decided', { requestId, title: pending.info.title, decision, note }, decidedBy);
    this.settleWaiting(sessionId);
    pending.resolve(decision);
    return true;
  }

  /**
   * HI-04: cancels the turn once it has run its maximum minutes of awake time (PL-16: time the computer slept does
   * not count). A timer that comes due checks again two seconds later, so a wake-up whose resume has not arrived yet
   * does not cancel a turn early.
   */
  private scheduleTurnLimit(sessionId: string, live: LiveSession, confirm = false) {
    if (live.turnTimer) clearTimeout(live.turnTimer);
    live.turnTimer = null;
    const clock = live.turnClock;
    if (!clock) return;
    const remaining = limitRemainingMs(clock.minutes * 60_000, clock.startedAt, Date.now(), clock.sleeps);
    if (remaining > 0 || !confirm) {
      live.turnTimer = setTimeout(() => this.scheduleTurnLimit(sessionId, live, remaining <= 0), remaining > 0 ? remaining : 2000);
      return;
    }
    live.turnClock = null;
    this.append(sessionId, { type: 'notice', level: 'warning', text: `The turn hit the ${clock.minutes} minute limit and was cancelled.` });
    void this.cancel(sessionId);
  }

  /** PL-16: the computer is about to sleep. Every live session records it; turn limits pause. */
  systemSuspended(at: string): number {
    const sessions = this.repos.sessions.inStates([...SLEEP_RECORD_STATES]);
    for (const s of sessions) this.append(s.id, { type: 'system.suspended', at }, this.live.get(s.id)?.turn?.id ?? null);
    for (const live of this.live.values()) {
      if (live.turnTimer) clearTimeout(live.turnTimer);
      live.turnTimer = null;
    }
    return sessions.length;
  }

  /** PL-16: the computer woke after `sleptMs`. Every live session records it; turn limits leave the slept time out. */
  systemResumed(at: string, sleptMs: number): number {
    const sessions = this.repos.sessions.inStates([...SLEEP_RECORD_STATES]);
    for (const s of sessions) this.append(s.id, { type: 'system.resumed', at, sleptMs }, this.live.get(s.id)?.turn?.id ?? null);
    const to = Date.parse(at);
    for (const [sessionId, live] of this.live) {
      if (!live.turnClock) continue;
      if (sleptMs > 0 && Number.isFinite(to)) live.turnClock.sleeps.push({ from: to - sleptMs, to });
      this.scheduleTurnLimit(sessionId, live);
    }
    return sessions.length;
  }

  private onCrash(sessionId: string, live: LiveSession, error: string) {
    this.live.delete(sessionId);
    live.closing = true;
    this.onAgentGone?.(sessionId);
    void live.agent.close().catch(() => undefined); // commands it started through ADE, and what is left of its process tree
    if (live.turnTimer) clearTimeout(live.turnTimer);
    for (const [requestId] of live.pending) this.recordDecision(sessionId, requestId, { outcome: 'cancelled' }, 'system', null);
    live.pending.clear();
    this.questions.dropSession(sessionId);
    this.endOpenTurns(sessionId, CRASHED_STOP, live);
    this.append(sessionId, { type: 'notice', level: 'error', text: `The agent stopped unexpectedly: ${error.slice(0, 1000)}` });
    if (this.fire(sessionId, 'crashed', 'The agent stopped unexpectedly')) this.notify(sessionId, 'session-failed', 'Session failed', sessionName(this.repos, this.repos.sessions.require(sessionId)));
  }

  /**
   * Ends the turns left open when a turn was cut short outside runTurn (a crash, ADE closing, a stop to discard): the
   * turn row is closed and a `turn.ended` with `reason` is appended, so the timeline and every fold stop saying it runs.
   * Buffered text is stored first so it lands inside the turn. While ADE shuts down nothing is written: the next start
   * finds the turn open and ends it as interrupted.
   */
  private endOpenTurns(sessionId: string, reason: string, live?: LiveSession): void {
    if (this.disposed) return;
    const open = this.repos.turns.list(sessionId).filter((t) => !t.endedAt);
    if (live) this.flush(sessionId, live);
    if (!open.length) return;
    this.repos.turns.closeDangling(sessionId, reason);
    for (const t of open) this.append(sessionId, { type: 'turn.ended', turnId: t.id, stopReason: reason, usage: live?.agent.usage ?? null, tokens: null }, t.id);
    if (live) live.turn = null;
  }

  // ---------------------------------------------------------------- turns

  /** Sessions whose next turn is being set up; `live.turn` is only set after the start checkpoint. */
  private readonly sending = new Set<string>();
  /** PL-02: sessions given a slot for their next message, from the look at the cap until `sending` has them. */
  private readonly reserved = new Set<string>();
  /** Sessions whose files are landing now: nothing starts a turn in them until that is done. True: a message waits for it. */
  private readonly landing = new Map<string, boolean>();

  /** SR-02: sessions whose turn the user cancelled, or failed, while messages were queued: nothing more goes out by itself. */
  private readonly held = new Map<string, 'cancelled' | 'failed'>();
  /** PL-02: sessions with a follow-up that waits for a free slot, in the order they asked. Kept across a restart. */
  private readonly waitingForSlot = new SavedOrder((ids) => {
    if (!this.disposed) this.repos.settings.set(WAITING_FOR_SLOT_KEY, ids);
  });

  /** SR-02: drops the hold of a session whose queue is empty, so it cannot stop a later message. */
  private releaseEmptyHold(sessionId: string): void {
    if (this.held.has(sessionId) && !this.repos.queue.list(sessionId).length) this.held.delete(sessionId);
  }

  /** Why the queue of a session is not sent by itself, or null. */
  queueHeld(sessionId: string): 'cancelled' | 'failed' | 'slot' | null {
    if (!this.repos.queue.list(sessionId).length) return null;
    return this.held.get(sessionId) ?? (this.waitingForSlot.has(sessionId) ? 'slot' : null);
  }

  /** PL-02: true when the session's next turn would go over the cap; it then waits for a slot. */
  private waitsForSlot(session: Session): boolean {
    if (isLive(session.state) || !this.repos.queue.list(session.id).length || this.liveCount() < this.concurrencyCap()) return false;
    if (!this.waitingForSlot.has(session.id)) {
      this.waitingForSlot.add(session.id);
      this.bus.emit('session.changed', { workspaceId: session.workspaceId, session });
    }
    return true;
  }

  /** SR-02: the user sends what was held, or left over, in order. */
  async sendQueued(sessionId: string): Promise<void> {
    const session = this.repos.sessions.require(sessionId);
    if (isTerminal(session.state)) throw new RpcError('session_ended', 'This session has ended.');
    this.held.delete(sessionId);
    this.bus.emit('session.changed', { workspaceId: session.workspaceId, session });
    void this.sendNext(sessionId).catch((err: Error) => this.append(sessionId, { type: 'notice', level: 'error', text: err.message }));
  }

  /**
   * Keeps messages in the queue while the session's agent is exchanged for another one: sent meanwhile, one would start
   * an agent of its own next to the new one. What waited is sent afterwards, when an agent runs.
   */
  private async holding<T>(sessionId: string, swap: () => Promise<T>): Promise<T> {
    if (this.sending.has(sessionId) || this.hasActiveTurn(sessionId)) throw new RpcError('busy', 'Wait for the turn to finish or cancel it first.');
    this.sending.add(sessionId);
    // SR-02: the user acts on the session again, so a queue that Cancel turn held goes out after the swap.
    this.held.delete(sessionId);
    try {
      return await swap();
    } finally {
      this.sending.delete(sessionId);
      // What the swap put in the queue (a brief, a hand-off) shows at once, before it is sent.
      const session = this.repos.sessions.get(sessionId);
      if (session) this.bus.emit('session.changed', { workspaceId: session.workspaceId, session });
      if (this.live.has(sessionId)) void this.sendNext(sessionId).catch((err: Error) => this.append(sessionId, { type: 'notice', level: 'error', text: err.message }));
    }
  }

  /** True while the session lands; its queue goes on afterwards. */
  private waitsForLanding(sessionId: string): boolean {
    if (!this.landing.has(sessionId)) return false;
    this.landing.set(sessionId, true);
    return true;
  }

  private async sendNext(sessionId: string): Promise<void> {
    // SR-02: the hold is on the queue it was set for; once that is empty it holds nothing more.
    this.releaseEmptyHold(sessionId);
    if (this.waitsForLanding(sessionId) || this.held.has(sessionId)) return;
    const live = this.live.get(sessionId);
    if (live?.turn || this.sending.has(sessionId)) return;
    const session = this.repos.sessions.require(sessionId);
    if (!['starting', 'ready', 'interrupted'].includes(session.state)) return;
    // A start that never finished (setup cut off by a restart, no worktree, the agent timed out) runs again first;
    // the start sends what is queued once the agent is ready.
    if (!live && this.repos.queue.list(sessionId).length && this.canRetryStart(session)) {
      this.restartBoot(sessionId);
      return;
    }
    // Another call is on its way with what is queued.
    if (this.reserved.has(sessionId) || this.waitsForSlot(session)) return;
    this.waitingForSlot.delete(sessionId);
    if (!this.repos.queue.list(sessionId).length) return;
    // Taken in the same step as the look at the cap: another session's message would see the slot as free meanwhile.
    this.reserved.add(sessionId);
    try {
      await this.sendReserved(sessionId, session);
    } finally {
      if (this.reserved.delete(sessionId)) setImmediate(() => this.maybeDequeue());
    }
  }

  private async sendReserved(sessionId: string, session: Session): Promise<void> {
    // CN-11: a slimmed worktree runs the workspace setup before its next prompt; a failure keeps the message queued.
    if (this.needsSetup?.(sessionId) && this.repos.queue.list(sessionId).length && !(await this.setupBeforePrompt(sessionId))) return;
    // A worktree removed outside ADE: the agent cannot start in it, so the message waits in the queue, said in words.
    if (session.worktreePath && !remoteFor(session.worktreePath) && !existsSync(session.worktreePath) && this.repos.queue.list(sessionId).length) {
      this.append(sessionId, { type: 'notice', level: 'error', text: `The worktree of this session is missing (${session.worktreePath}), so the message was not sent. It stays in the queue.` });
      return;
    }
    const { maxTurns } = this.limits();
    if (maxTurns !== null && this.repos.queue.list(sessionId).length && this.repos.turns.list(sessionId).length >= maxTurns) {
      this.append(sessionId, { type: 'notice', level: 'warning', text: `This session reached its limit of ${maxTurns} turns, so the message was not sent. It stays in the queue: raise the limit in Settings, Agent limits, then send again.` });
      return;
    }
    if (!(await this.connectForQueue(sessionId)) || this.waitsForLanding(sessionId)) return;
    const next = this.repos.queue.shift(sessionId);
    if (!next) return;
    this.sending.add(sessionId);
    this.reserved.delete(sessionId);
    let started = false;
    const origin = this.origins.get(next.id);
    this.origins.delete(next.id);
    const noteFrom = this.noteFroms.get(next.id);
    this.noteFroms.delete(next.id);
    try {
      // runTurn runs the whole turn and may start the next one itself, so the flag is cleared as soon as this
      // turn is live, and only cleared here when it never started.
      await this.runTurn(
        sessionId,
        next.content,
        () => {
          started = true;
          this.sending.delete(sessionId);
        },
        origin,
        noteFrom,
      );
    } catch (err) {
      // The agent could not start (a remote host that is disconnected or unreachable, a missing sandbox): the message
      // was never sent, so it goes back to the front of the queue instead of being lost.
      if (!started && !isTerminal(this.repos.sessions.require(sessionId).state)) this.requeue(sessionId, next.content, origin, noteFrom);
      throw err;
    } finally {
      if (!started) {
        this.sending.delete(sessionId);
        // The slot it held while starting is free again.
        setImmediate(() => this.maybeDequeue());
      }
    }
  }

  /**
   * WA-14: connects to the agent before the next queued message leaves the queue, so the message stays in view (and can
   * be edited or removed) while that takes its time. False when there is nothing left to send afterwards.
   */
  private async connectForQueue(sessionId: string): Promise<boolean> {
    if (!this.repos.queue.list(sessionId).length) return false;
    if (this.live.has(sessionId) && !this.connecting.has(sessionId)) return true;
    this.sending.add(sessionId);
    const before = this.repos.sessions.require(sessionId);
    this.bus.emit('session.changed', { workspaceId: before.workspaceId, session: before });
    try {
      await this.connectedAgent(sessionId);
    } catch (err) {
      this.sending.delete(sessionId);
      if (!isTerminal(this.repos.sessions.require(sessionId).state) && this.repos.queue.list(sessionId).length) this.notSent(sessionId);
      setImmediate(() => this.maybeDequeue());
      throw err;
    }
    this.sending.delete(sessionId);
    const session = this.repos.sessions.require(sessionId);
    if (this.repos.queue.list(sessionId).length && !this.held.has(sessionId) && !isTerminal(session.state) && !this.live.get(sessionId)?.turn) return true;
    // Taken back meanwhile: the slot it held is free again.
    setImmediate(() => this.maybeDequeue());
    return false;
  }

  /** Puts a message that was never sent back at the front of the queue, keeping where it came from. */
  private requeue(sessionId: string, content: PromptBlock[], origin: MessageOrigin | undefined, noteFrom: NoteFrom | undefined) {
    const id = this.repos.queue.push(sessionId, content, true);
    if (origin) this.origins.set(id, origin);
    if (noteFrom) this.noteFroms.set(id, noteFrom);
    this.notSent(sessionId);
  }

  private notSent(sessionId: string) {
    this.append(sessionId, { type: 'notice', level: 'warning', text: 'Your message was not sent. It stays in the queue and is sent first when you send the next one.' });
    const session = this.repos.sessions.require(sessionId);
    this.bus.emit('session.changed', { workspaceId: session.workspaceId, session });
  }

  private async runTurn(sessionId: string, content: PromptBlock[], onStarted?: () => void, origin?: MessageOrigin, noteFrom?: NoteFrom): Promise<void> {
    let session = this.repos.sessions.require(sessionId);
    const limits = this.limits();
    let live = this.live.get(sessionId);
    if (!live || this.connecting.has(sessionId)) live = await this.connectedAgent(sessionId);
    session = this.repos.sessions.require(sessionId);

    const index = this.repos.turns.list(sessionId).length;
    if (live.linkNote) {
      // ST-12: the agent does not take extra workspace roots, so this conversation's first prompt names the folders.
      content = [...content, { type: 'text', text: linkedPromptNote(session.worktreePath!, this.linkedRepos(sessionId)) }];
      live.linkNote = false;
    }
    // In-place sessions take raw snapshots so the user's line endings survive undo and discard (CN-08).
    const startCommit = await snapshot(session.worktreePath!, checkpointRefName(sessionId, index, 'start'), `ADE turn ${index} start`, session.inPlace).catch(() => null);
    // The agent ended while the checkpoint was taken: no turn begins, and the message goes back to the queue.
    if (this.live.get(sessionId) !== live) throw new Error('The agent stopped before the message was sent.');
    const turn = this.repos.turns.start(sessionId, startCommit);
    live.turn = turn;
    onStarted?.();
    this.append(sessionId, { type: 'user.message', content, queued: false, ...(origin ? { origin } : {}), ...(noteFrom ? { noteFrom } : {}) }, turn.id);
    this.append(sessionId, { type: 'turn.started', turnId: turn.id, index: turn.index }, turn.id);
    if (startCommit) this.append(sessionId, { type: 'checkpoint.created', turnId: turn.id, ref: startCommit, at: 'start' }, turn.id);
    if (session.state === 'interrupted') this.fire(sessionId, 'prompt', 'Reopened');
    else this.fire(sessionId, 'prompt');

    // HI-04: no turn clock when there is no minute limit; PL-16 keeps slept time out of it.
    live.turnClock = limits.maxTurnMinutes === null ? null : { startedAt: Date.now(), minutes: limits.maxTurnMinutes, sleeps: [] };
    this.scheduleTurnLimit(sessionId, live);

    let stopReason: string;
    try {
      stopReason = await live.agent.prompt(content);
    } catch (err) {
      stopReason = 'error';
      this.flush(sessionId, live);
      this.append(sessionId, { type: 'notice', level: 'error', text: errorText(err) }, turn.id);
      // ACP's "authentication required" (-32000): some agents say so only at the first message.
      if ((err as { code?: unknown }).code === -32000 && /auth|sign.?in|log.?in/i.test(errorText(err)) && !this.repos.workspaces.get(session.workspaceId)?.remote) this.onSignIn?.(session.agentId, true);
    }
    if (live.turnTimer) clearTimeout(live.turnTimer);
    live.turnTimer = null;
    live.turnClock = null;
    if (this.live.get(sessionId) !== live) return; // crashed meanwhile; onCrash handled it

    this.flush(sessionId, live);
    for (const [requestId] of live.pending) this.decide(sessionId, requestId, { outcome: 'cancelled' }, 'system', null);
    const endCommit = await snapshot(session.worktreePath!, checkpointRefName(sessionId, index, 'end'), `ADE turn ${index} end`, session.inPlace).catch(() => null);
    this.repos.turns.end(turn.id, stopReason, endCommit);
    if (endCommit) this.inBackground(this.checkOverlap(sessionId, endCommit));
    if (stopReason !== 'cancelled' && stopReason !== 'error' && !session.loopRunId && this.afterTurn && this.repos.queue.list(sessionId).length === 0) {
      this.inBackground(this.afterTurn(sessionId));
    }
    if (endCommit) this.append(sessionId, { type: 'checkpoint.created', turnId: turn.id, ref: endCommit, at: 'end' }, turn.id);
    this.append(sessionId, { type: 'turn.ended', turnId: turn.id, stopReason, usage: live.agent.usage, tokens: live.agent.turnTokens ?? null }, turn.id);
    live.turn = null;
    // SR-02: what stopped this turn (a usage limit, a sign-in) would use up every waiting message, one after the other.
    // Not after a crash meanwhile: what is queued by now was sent by the user since, to start the agent again.
    if (stopReason === 'error' && this.live.get(sessionId) === live && !session.loopRunId && this.repos.queue.list(sessionId).length) this.held.set(sessionId, 'failed');
    const state = this.repos.sessions.require(sessionId).state;
    if (state === 'waiting-on-user') this.fire(sessionId, 'user-answered');
    this.fire(sessionId, 'turn-ended');

    const queued = this.repos.queue.list(sessionId).length;
    if (!session.loopRunId) {
      // PL-22: the loop itself says when it needs the user.
      if (stopReason === 'error') this.notify(sessionId, 'turn-failed', 'Turn failed', sessionName(this.repos, session));
      else if (queued === 0 && stopReason !== 'cancelled') this.notify(sessionId, 'turn-finished', 'Session finished a turn', sessionName(this.repos, session));
    }
    await this.sendNext(sessionId);
  }

  // ---------------------------------------------------------------- user actions

  /** SR-01 / SR-02: send now when idle, otherwise store as a queued message. */
  async prompt(sessionId: string, content: PromptBlock[], origin: MessageOrigin = 'composer', noteFrom?: NoteFrom): Promise<{ id: string; queued: boolean }> {
    const session = this.repos.sessions.require(sessionId);
    if (isTerminal(session.state)) throw new RpcError('session_ended', 'This session has ended.');
    if (this.landing.has(sessionId)) throw new RpcError('busy', 'This session is landing, so the message was not sent.');
    const id = this.repos.queue.push(sessionId, content);
    this.origins.set(id, origin);
    if (noteFrom) this.noteFroms.set(id, noteFrom);
    // SR-02: sending again releases a queue that Cancel turn held; it goes out in order.
    this.held.delete(sessionId);
    // A session that finished booting can stay in "starting" until its first turn; it is only busy while booting.
    const busy = this.hasActiveTurn(sessionId) || this.sending.has(sessionId) || ['queued', 'working', 'waiting-on-user'].includes(session.state) || (session.state === 'starting' && this.booting.has(sessionId));
    // A start that never finished starts again; the message waits in the queue until the agent is ready.
    if (!busy && this.canRetryStart(session) && this.restartBoot(sessionId)) return { id, queued: true };
    if (!busy) void this.sendNext(sessionId).catch((err: Error) => this.append(sessionId, { type: 'notice', level: 'error', text: err.message }));
    else this.bus.emit('session.changed', { workspaceId: session.workspaceId, session });
    return { id, queued: busy || this.waitingForSlot.has(sessionId) };
  }

  queued(sessionId: string) {
    return this.repos.queue.list(sessionId);
  }

  editQueued(sessionId: string, id: string, content: PromptBlock[]) {
    if (!this.repos.queue.edit(sessionId, id, content)) throw new RpcError('not_found', 'That message was already sent.');
    const session = this.repos.sessions.require(sessionId);
    this.bus.emit('session.changed', { workspaceId: session.workspaceId, session });
  }

  unqueue(sessionId: string, id: string) {
    if (!this.repos.queue.remove(sessionId, id)) throw new RpcError('not_found', 'That message was already sent.');
    this.noteFroms.delete(id);
    this.releaseEmptyHold(sessionId);
    const session = this.repos.sessions.require(sessionId);
    this.bus.emit('session.changed', { workspaceId: session.workspaceId, session });
  }

  /** Cancels the running turn. The agent answers with `cancelled`, pending requests are cancelled, a checkpoint is taken. */
  /** TM-04: stops one command the agent runs through ADE, with its process tree. Logged in the audit trail. */
  async killCommand(sessionId: string, terminalId: string): Promise<boolean> {
    const live = this.live.get(sessionId);
    if (!live) return false;
    const killed = await live.agent.killCommand(terminalId);
    if (killed) this.audit(this.repos.sessions.require(sessionId), 'command.killed', { terminalId });
    return killed;
  }

  async cancel(sessionId: string): Promise<void> {
    const live = this.live.get(sessionId);
    if (!live?.turn) return;
    await live.agent.cancel();
  }

  /** SR-02: the user's Cancel turn. Messages already queued wait until the user sends again or presses Send now. */
  async cancelAndHold(sessionId: string): Promise<void> {
    // Also with no turn yet: a message on its way while the agent starts is held, not sent after the cancel.
    if (this.repos.queue.list(sessionId).length) {
      this.held.set(sessionId, 'cancelled');
      const session = this.repos.sessions.require(sessionId);
      this.bus.emit('session.changed', { workspaceId: session.workspaceId, session });
    }
    await this.cancel(sessionId);
  }

  /**
   * WF-02: a cancelled run's agent step does nothing more. A step still waiting for a slot (PL-02) is discarded before
   * it starts; one still starting gets its messages dropped, so nothing is sent once the agent is up; a running turn is
   * cancelled. `cancel` alone did nothing for the first two, so the agent ran later for a run that had ended.
   */
  async cancelStep(sessionId: string): Promise<void> {
    if (this.cancelQueued(sessionId)) return;
    if (!this.hasActiveTurn(sessionId)) for (const q of this.repos.queue.list(sessionId)) this.repos.queue.remove(sessionId, q.id);
    await this.cancelAndHold(sessionId);
  }

  /**
   * RV-07: a landing reads the files, writes the checkout and ends the session. A turn that starts in between would leave
   * it landed and working at once, and a second landing would write everything twice.
   */
  async whileLanding<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
    if (this.landing.has(sessionId)) throw new RpcError('busy', 'This session is landing already.');
    // Asked before anything is written: `finish` would refuse a live session only after its files had landed.
    if (this.hasActiveTurn(sessionId) || this.sending.has(sessionId) || isLive(this.repos.sessions.require(sessionId).state)) throw new RpcError('busy', 'Wait for the turn to finish before landing.');
    this.landing.set(sessionId, false);
    try {
      return await work();
    } finally {
      const waited = this.landing.get(sessionId);
      this.landing.delete(sessionId);
      const s = this.repos.sessions.get(sessionId);
      if (waited && s && !this.disposed && !isTerminal(s.state)) void this.sendNext(sessionId).catch((err: Error) => this.append(sessionId, { type: 'notice', level: 'error', text: err.message }));
    }
  }

  /** SR-03: cancel the turn and send `content` as soon as it has ended. */
  async interrupt(sessionId: string, content: PromptBlock[]): Promise<void> {
    this.origins.set(this.repos.queue.push(sessionId, content, true), 'interrupt');
    this.held.delete(sessionId);
    if (this.hasActiveTurn(sessionId)) await this.cancel(sessionId);
    else await this.sendNext(sessionId);
  }

  answerPermission(sessionId: string, requestId: string, optionId: string | null, note?: string, fullAccess = false): void {
    // AP-02: only an option the agent offered is sent back to it.
    const offered = this.live.get(sessionId)?.pending.get(requestId)?.info.options;
    if (optionId && offered && !offered.some((o) => o.optionId === optionId)) throw new RpcError('unknown_option', 'The agent did not offer that answer.');
    const request = this.live.get(sessionId)?.pending.get(requestId)?.info;
    const chosen = offered?.find((o) => o.optionId === optionId);
    const toFullAccess = !!request && !!chosen && grantsFullAccess(request, chosen) && this.confirmFullAccess(sessionId, fullAccess);
    const decision: PermissionDecision = optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' };
    if (!this.decide(sessionId, requestId, decision, 'user', note?.trim() || null)) {
      throw new RpcError('not_pending', 'That request is no longer waiting for an answer.');
    }
    if (toFullAccess) this.nowFullAccess(sessionId);
    // Queued only once the request was really answered, so a repeated press does not send the note twice.
    if (note?.trim()) this.origins.set(this.repos.queue.push(sessionId, [{ type: 'text', text: note.trim() }]), 'reject-note');
    // Asked outside a turn: no turn ends that would send the note.
    if (note?.trim() && !this.hasActiveTurn(sessionId)) void this.sendNext(sessionId).catch((err: Error) => this.append(sessionId, { type: 'notice', level: 'error', text: err.message }));
  }

  /**
   * CN-12: an answer that puts the agent in full access needs the same confirmation as starting a session with it.
   * False when the session has that access already.
   */
  private confirmFullAccess(sessionId: string, confirmed: boolean): boolean {
    const session = this.repos.sessions.require(sessionId);
    if (session.permissionProfile === 'autonomous') return false;
    if (session.sandboxState !== 'sandboxed' && this.runtimes.get(session.agentId)?.fullAccessWithoutSandbox !== true) {
      throw new RpcError('mode_refused', 'That answer lets the agent act without asking, and this session has no sandbox. Pick another answer.');
    }
    if (!confirmed) throw new RpcError('full_access_unconfirmed', 'That answer gives the agent full access: nothing asks you any more. Confirm it first.');
    return true;
  }

  /** The profile follows what the agent may do from now on, so the header and New session rules stay true (rule 5). */
  private nowFullAccess(sessionId: string): void {
    const session = this.repos.sessions.update(sessionId, { permissionProfile: 'autonomous' });
    this.append(sessionId, { type: 'notice', level: 'warning', text: 'You approved the plan with full access. The agent no longer asks before it acts in this session.' });
    this.audit(session, 'session.full_access', { by: 'plan' });
    this.bus.emit('session.changed', { workspaceId: session.workspaceId, session });
  }

  /**
   * AP-13: declines a plan with the agent's reject option and one note listing every comment in document order,
   * through the reject-with-a-note path (AP-03). The comments are recorded first, so the next version can say which
   * text changed.
   */
  sendPlanComments(sessionId: string, requestId: string, comments: PlanComment[]): void {
    const pending = this.live.get(sessionId)?.pending.get(requestId);
    if (!pending) throw new RpcError('not_pending', 'That request is no longer waiting for an answer.');
    if (!isPlanRequest(pending.info)) throw new RpcError('not_a_plan', 'That request is not a plan.');
    const reject = rejectOptionOf(pending.info.options);
    if (!reject) throw new RpcError('no_reject_option', `${NO_PLAN_COMMENTS}.`);
    const version = planVersionOf(foldPlanReviews(this.repos.events.list(sessionId)), requestId)?.version ?? 1;
    const ordered = inDocumentOrder(comments);
    this.append(sessionId, { type: 'plan_review.commented', requestId, version, comments: ordered });
    this.answerPermission(sessionId, requestId, reject.optionId, formatPlanNote(version, ordered));
  }

  async setMode(sessionId: string, modeId: string): Promise<void> {
    const live = this.live.get(sessionId);
    if (!live) throw new RpcError('not_live', 'The agent is not running.');
    if (!live.agent.modes.some((m) => m.id === modeId)) throw new RpcError('unknown_mode', 'The agent does not offer that mode.');
    const refusal = modeRefusal(this.repos.sessions.require(sessionId).permissionProfile, modeId);
    if (refusal) throw new RpcError('mode_refused', refusal);
    await live.agent.setMode(modeId);
    this.append(sessionId, { type: 'mode.changed', modeId, available: null });
  }

  /** WA-19: changes a setting the agent offers (model, effort, fast mode...). The agent's answer is what is shown. */
  async setOption(sessionId: string, optionId: string, value: string | boolean): Promise<void> {
    const { agent } = this.live.get(sessionId) ?? {};
    if (!agent) throw new RpcError('not_live', 'The agent is not running. Send a message to start it, then change its settings.');
    if (!agent.setOption || !agent.options?.some((o) => o.id === optionId)) throw new RpcError('unknown_option', 'The agent does not offer that setting.');
    const option = agent.options.find((o) => o.id === optionId)!;
    const { agentId } = this.repos.sessions.require(sessionId);
    const own = option.category === 'model' && typeof value === 'string' && !option.choices.some((c) => c.value === value) && this.ownModels(agentId).some((m) => m.id === value);
    if (own && this.runtimes.get(agentId)?.ownModelsAtStart) return this.restartWithModel(sessionId, optionId, value);
    try {
      await agent.setOption(optionId, value, own);
    } catch (err) {
      throw new RpcError('option_refused', (err as Error).message);
    }
    this.append(sessionId, { type: 'options.changed', options: agent.options ?? [], chosen: optionId });
  }

  /** ST-09: the models the user added to an agent's list (Settings, CLIs). */
  private ownModels(agentId: AgentId): OwnModel[] {
    return modelListEdit(this.repos.settings.raw(MODEL_LISTS_SETTING), agentId).added;
  }

  /** ST-09: a model the next start of a session's agent has to use, while that start is under way. */
  private readonly wantedModel = new Map<string, string>();

  /** ST-09: some CLIs learn of a model outside their list only as they start: the same conversation goes on in a new process. */
  private async restartWithModel(sessionId: string, optionId: string, model: string): Promise<void> {
    if (this.hasActiveTurn(sessionId) || this.sending.has(sessionId)) throw new RpcError('busy', 'The agent has to start again for this model. Wait for the turn to finish, then choose it.');
    this.wantedModel.set(sessionId, model);
    try {
      await this.stopAgent(sessionId);
      // A conversation that cannot be taken up again is not swapped for an empty one because of a setting.
      const spoken = this.repos.events.listOfTypes(sessionId, ['turn.ended']).length > 0;
      const { agent } = await this.startAgent(sessionId, true, spoken);
      const now = agent.options?.find((o) => o.id === optionId)?.value;
      if (now !== model) throw new Error(`The agent started again but did not take ${model}. It uses ${typeof now === 'string' ? now : 'its own model'}.`);
      this.append(sessionId, { type: 'options.changed', options: agent.options ?? [], chosen: optionId });
    } catch (err) {
      throw new RpcError('option_refused', (err as Error).message);
    } finally {
      this.wantedModel.delete(sessionId);
    }
  }

  /** The model the session's agent should run: the one being chosen, or the last one the user chose here. */
  private chosenModel(sessionId: string): string | null {
    const wanted = this.wantedModel.get(sessionId);
    if (wanted) return wanted;
    let model: string | null = null;
    for (const e of this.repos.events.listOfTypes(sessionId, ['options.changed'])) {
      const option = e.type === 'options.changed' && e.chosen ? e.options.find((o) => o.id === e.chosen) : undefined;
      if (option?.category === 'model' && typeof option.value === 'string') model = option.value;
    }
    return model;
  }

  /** WA-19: a restarted agent gets back what the user chose in this session, in the order it was chosen. */
  private async restoreOptions(sessionId: string, agent: AgentSession): Promise<void> {
    const chosen = new Map<string, string | boolean>();
    for (const e of this.repos.events.listOfTypes(sessionId, ['options.changed'])) {
      const option = e.type === 'options.changed' && e.chosen ? e.options.find((o) => o.id === e.chosen) : undefined;
      if (option) {
        chosen.delete(option.id);
        chosen.set(option.id, option.value);
      }
    }
    const own = this.ownModels(this.repos.sessions.require(sessionId).agentId);
    const wanted = this.wantedModel.get(sessionId);
    for (const [id, was] of chosen) {
      const now = agent.options?.find((o) => o.id === id);
      const value = wanted && now?.category === 'model' ? wanted : was;
      if (now && now.value !== value) await agent.setOption?.(id, value, now.category === 'model' && own.some((m) => m.id === value)).catch(() => undefined);
    }
  }

  // ---------------------------------------------------------------- parallel work (M7-T02)

  /** PL-03: one prompt to two or three agents, each in its own worktree, grouped for side-by-side review. */
  async compare(input: Omit<CreateSessionInput, 'agentId'> & { agentIds: AgentId[] }): Promise<Session[]> {
    if (input.linkedWorkspaceIds?.length) throw new RpcError('linked', LINKED_REFUSED); // ST-12
    const ids = [...new Set(input.agentIds)];
    if (ids.length < 2) throw new RpcError('invalid', 'Choose two or three different agents to compare.');
    const compareGroup = randomUUID();
    const title = input.title?.trim() || titleFrom(input.prompt);
    const { agentIds: _ignored, ...rest } = input;
    for (const agentId of ids) await this.startCheck({ ...rest, agentId, inPlace: false });
    const created: Session[] = [];
    for (const agentId of ids) {
      created.push(await this.create({ ...rest, agentId, inPlace: false, title: `${title} (${AGENT_LABELS[agentId]})` }, { compareGroup }));
    }
    return created;
  }

  /** Work started after a turn that nobody awaits; shutdown waits for it so no Git process outlives the host. */
  private readonly pending = new Set<Promise<unknown>>();

  private inBackground(work: Promise<unknown>) {
    const p = work.catch(() => undefined).finally(() => this.pending.delete(p));
    this.pending.add(p);
  }

  /** PL-04: changed paths per session at its last checkpoint, and the overlaps already reported. */
  private readonly touched = new Map<string, Set<string>>();
  private readonly flaggedOverlaps = new Set<string>();

  /** PL-04: after each turn, flag files this session and another live session in the same workspace both changed. */
  private async checkOverlap(sessionId: string, checkpoint: string): Promise<void> {
    if (this.disposed) return;
    const session = this.repos.sessions.require(sessionId);
    if (!session.baseCommit || !session.worktreePath || session.loopRunId) return; // PL-22: a loop's sessions share its work on purpose
    const files = new Set((await changedFiles(session.worktreePath, session.baseCommit, checkpoint)).map((c) => c.path));
    this.touched.set(sessionId, files);
    for (const other of this.repos.sessions.list(session.workspaceId)) {
      if (other.id === sessionId || isTerminal(other.state) || other.loopRunId) continue;
      const theirs = this.touched.get(other.id);
      if (!theirs) continue;
      const pair = [sessionId, other.id].sort().join(':');
      const fresh = [...files].filter((f) => theirs.has(f) && !this.flaggedOverlaps.has(`${pair}:${f}`));
      if (!fresh.length) continue;
      for (const f of fresh) this.flaggedOverlaps.add(`${pair}:${f}`);
      const list = fresh.slice(0, 10).join(', ') + (fresh.length > 10 ? ` and ${fresh.length - 10} more` : '');
      this.append(sessionId, { type: 'notice', level: 'warning', text: `Overlap: "${givenTitle(other)}" also changed ${list}. Landing both may conflict.` });
      this.append(other.id, { type: 'notice', level: 'warning', text: `Overlap: "${givenTitle(session)}" also changed ${list}. Landing both may conflict.` });
      this.notify(sessionId, 'file-overlap', 'Two sessions changed the same files', `${sessionName(this.repos, session)} and ${sessionName(this.repos, other)}: ${list}`);
    }
  }

  /** CN-10: the files a session had changed at its last checkpoint, when known (for fence overlaps). */
  touchedFiles(sessionId: string): readonly string[] | undefined {
    const files = this.touched.get(sessionId);
    return files ? [...files] : undefined;
  }

  /** PL-04: current overlaps in a workspace, for the sessions list. */
  overlaps(workspaceId: string): { sessionId: string; otherSessionId: string; files: string[] }[] {
    const live = this.repos.sessions.list(workspaceId).filter((s) => !isTerminal(s.state) && this.touched.has(s.id));
    const out: { sessionId: string; otherSessionId: string; files: string[] }[] = [];
    for (let i = 0; i < live.length; i++)
      for (let j = i + 1; j < live.length; j++) {
        const a = this.touched.get(live[i]!.id)!;
        const files = [...this.touched.get(live[j]!.id)!].filter((f) => a.has(f));
        if (files.length) out.push({ sessionId: live[i]!.id, otherSessionId: live[j]!.id, files });
      }
    return out;
  }

  /**
   * SR-07: the same worktree and branch continue with another agent. The new agent gets the previous agent's
   * last message and the diff so far; the timeline keeps both agents' history.
   */
  async handOff(sessionId: string, agentId: AgentId, note?: string): Promise<Session> {
    const session = this.repos.sessions.require(sessionId);
    if (isTerminal(session.state)) throw new RpcError('session_ended', 'This session has ended.');
    if (this.hasActiveTurn(sessionId) || this.booting.has(sessionId)) throw new RpcError('busy', 'Wait for the turn to finish or cancel it first.');
    if (agentId === session.agentId) throw new RpcError('invalid', 'Choose a different agent.');
    const runtime = this.runtimes.get(agentId);
    if (!runtime) throw new RpcError('agent_unavailable', `Agent ${agentId} is not available`);
    if (session.containment !== 'none') {
      const status = await this.sandbox?.status();
      if (!status?.agents.includes(agentId)) throw new RpcError('sandbox_unavailable', `${AGENT_LABELS[agentId]} cannot run in this session's sandbox.`);
    }
    // Rule 5: the new agent's own sandbox, not the one the session started with. CN-12: full access without a sandbox
    // was confirmed for an agent that offers it; another one gets Ask.
    const workspace = this.repos.workspaces.get(session.workspaceId);
    const remote = !!workspace?.remote;
    // HI-17: asked before the running agent is stopped and its conversation let go.
    if (workspace?.remote && this.remote) await this.remote.checkAgent(workspace, runtime);
    const sandboxed = (profile: PermissionProfile): SandboxState => (remote ? 'not-sandboxed' : session.containment !== 'none' ? 'sandboxed' : runtime.sandboxFor(profile, this.platform));
    const fits = session.permissionProfile !== 'autonomous' || sandboxed('autonomous') === 'sandboxed' || runtime.fullAccessWithoutSandbox === true;
    const permissionProfile: PermissionProfile = fits ? session.permissionProfile : 'ask';
    const sandboxState = sandboxed(permissionProfile);
    const lastMessage = this.repos.events.list(sessionId).flatMap((e) => (e.type === 'agent.message' && !e.parentToolCallId ? [e.text] : [])).at(-1) ?? '';
    let diff = '';
    if (session.worktreePath && session.baseCommit) {
      const now = await snapshot(session.worktreePath, null, 'ADE hand-off', session.inPlace);
      diff = (await diffPatch(session.worktreePath, session.baseCommit, now)).toString('utf8');
    }
    return this.holding(sessionId, async () => {
      const from = session.agentId;
      await this.stopAgent(sessionId);
      this.rememberAgentSession(sessionId, null);
      const updated = this.repos.sessions.update(sessionId, { agentId, agentSessionId: null, sandboxState, permissionProfile });
      if (permissionProfile !== session.permissionProfile) {
        this.append(sessionId, { type: 'notice', level: 'warning', text: `${AGENT_LABELS[agentId]} has no sandbox here and is not offered full access, so this session asks before each action now.` });
      }
      this.append(sessionId, { type: 'notice', level: 'info', text: `Handed off from ${AGENT_LABELS[from]} to ${AGENT_LABELS[agentId]}.` });
      this.audit(updated, 'session.handed_off', { from, to: agentId });
      // A start that never finished is tried again with this agent: the model, mode and conversation were the other one's.
      const boot = this.bootOptions.get(sessionId) ?? this.repos.settings.get<BootOptions | null>(bootKey(sessionId), null);
      if (boot) {
        const { modelId: _model, modeId: _mode, continued: _continued, ...rest } = boot;
        this.bootOptions.delete(sessionId);
        this.repos.settings.set(bootKey(sessionId), rest);
      }
      await this.bringSkills(updated);
      this.bus.emit('session.changed', { workspaceId: updated.workspaceId, session: updated });
      const prompt = [
        `You are continuing work that ${AGENT_LABELS[from]} started in this worktree. Do not redo what is already done.`,
        note?.trim() ? `The user says: ${note.trim()}` : '',
        lastMessage ? `${AGENT_LABELS[from]}'s last message:\n${lastMessage.slice(-8000)}` : '',
        diff ? `Changes so far (diff against the base commit):\n${diff.length > 40_000 ? `${diff.slice(0, 40_000)}\n[diff truncated]` : diff}` : 'No files have changed yet.',
      ]
        .filter(Boolean)
        .join('\n\n');
      // First in the queue: the new agent must know where it is before it gets what was waiting.
      this.repos.queue.push(sessionId, [{ type: 'text', text: prompt }], true);
      try {
        await this.startAgent(sessionId);
      } catch (err) {
        this.append(sessionId, { type: 'notice', level: 'error', text: (err as Error).message });
        this.fire(sessionId, 'crashed', 'The new agent could not start');
        return this.repos.sessions.require(sessionId);
      }
      return this.repos.sessions.require(sessionId);
    });
  }

  /** SK-01: each agent reads skills from its own folder, so the session's are copied for the agent it is handed to. */
  private async bringSkills(session: Session): Promise<void> {
    const names = this.repos.settings.get<string[]>(skillsKey(session.id), []);
    const root = this.repos.workspaces.get(session.workspaceId)?.rootPath;
    if (!names.length || !this.installSkills || !root || !session.worktreePath) return;
    try {
      await this.installSkills(root, session.worktreePath, session.agentId, names);
    } catch (err) {
      this.append(session.id, { type: 'notice', level: 'warning', text: `The skills of this session could not be loaded for ${AGENT_LABELS[session.agentId]}: ${(err as Error).message}` });
    }
  }

  /**
   * WA-13: Fresh start. Ends the agent conversation and starts a new one with the same agent, mode and model in the
   * same worktree, then sends the brief the user confirmed as an ordinary message. Checkpoints, the diff, the fence
   * and review progress stay as they are; the earlier conversation stays in the timeline. Only while Ready.
   */
  async freshStart(sessionId: string, text: string, info: { sections: string[]; usedBefore: number | null; sizeBefore: number | null }, origin: MessageOrigin = 'fresh-start'): Promise<Session> {
    const session = this.repos.sessions.require(sessionId);
    if (isTerminal(session.state)) throw new RpcError('session_ended', 'This session has ended.');
    if (session.state !== 'ready' || this.hasActiveTurn(sessionId) || this.booting.has(sessionId) || this.sending.has(sessionId) || this.repos.queue.list(sessionId).length) {
      throw new RpcError('busy', 'Fresh start is available when the session is Ready.');
    }
    if (!this.runtimes.get(session.agentId)) throw new RpcError('agent_unavailable', `Agent ${session.agentId} is not available`);
    // The same mode and model as before: from the running agent, or the last mode the timeline recorded.
    const live = this.live.get(sessionId);
    const lastMode = this.repos.events.listOfTypes(sessionId, ['mode.changed']).at(-1);
    const modeId = live?.agent.currentModeId ?? (lastMode?.type === 'mode.changed' ? lastMode.modeId : null);
    const modelId = live?.agent.currentModelId ?? null;
    return this.holding(sessionId, async () => {
      const from = session.agentSessionId;
      await this.stopAgent(sessionId);
      this.rememberAgentSession(sessionId, null);
      this.repos.sessions.update(sessionId, { agentSessionId: null });
      let started: LiveSession;
      try {
        started = await this.startAgent(sessionId);
      } catch (err) {
        this.append(sessionId, { type: 'notice', level: 'error', text: (err as Error).message });
        this.fire(sessionId, 'crashed', 'The agent could not start a new conversation');
        throw new RpcError('agent_failed', 'The agent could not start a new conversation.');
      }
      if (modeId && started.agent.currentModeId !== modeId && started.agent.modes.some((m) => m.id === modeId)) await this.setMode(sessionId, modeId).catch(() => undefined);
      if (modelId && started.agent.currentModelId !== modelId) {
        await started.agent.setModel(modelId).catch(() => this.append(sessionId, { type: 'notice', level: 'warning', text: `The new conversation could not switch to the model ${modelId}.` }));
      }
      this.append(sessionId, {
        type: 'context.fresh_start',
        fromAgentSessionId: from,
        toAgentSessionId: started.agent.agentSessionId || null,
        usedBefore: info.usedBefore,
        sizeBefore: info.sizeBefore,
        briefChars: text.length,
        sections: info.sections,
      });
      const updated = this.repos.sessions.require(sessionId);
      this.audit(updated, 'session.fresh_start', { sections: info.sections, briefChars: text.length, usedBefore: info.usedBefore });
      this.bus.emit('session.changed', { workspaceId: updated.workspaceId, session: updated });
      this.origins.set(this.repos.queue.push(sessionId, [{ type: 'text', text }]), origin);
      return updated;
    });
  }

  /** CO-05: told about every new session (moves its work item). Set by the composition root. */
  onCreated: ((session: Session) => Promise<void>) | null = null;

  /** RV-10: runs after every finished turn when nothing else is queued (the workspace's checks). Set by the composition root. */
  afterTurn: ((sessionId: string) => Promise<void>) | null = null;

  /**
   * Sends one prompt and returns the agent's reply once the turn ends (RV-13). The exchange stays in the
   * timeline like any other turn.
   */
  async ask(sessionId: string, text: string, timeoutMs = 10 * 60_000, origin: MessageOrigin = 'composer'): Promise<string> {
    const session = this.repos.sessions.require(sessionId);
    if (isTerminal(session.state)) throw new RpcError('session_ended', 'This session has ended.');
    if (this.hasActiveTurn(sessionId) || this.sending.has(sessionId) || this.repos.queue.list(sessionId).length || ['starting', 'working', 'waiting-on-user', 'queued'].includes(session.state)) {
      throw new RpcError('busy', 'Wait for the agent to finish first.');
    }
    const { maxTurns } = this.limits();
    if (maxTurns !== null && this.repos.turns.list(sessionId).length >= maxTurns) throw new RpcError('turn_limit', `This session reached its limit of ${maxTurns} turns. Raise it in Settings, Agent limits.`);
    // The queue is empty, so a hold left from a cancelled turn holds nothing; it must not keep this question back.
    this.held.delete(sessionId);
    const from = this.repos.events.lastSeq(sessionId);
    let asked: string | null = null;
    let quiet = () => undefined as void;
    const ended = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        // Still waiting for a slot (PL-02): it must not be asked later, when nobody reads the answer.
        if (asked) this.repos.queue.remove(sessionId, asked);
        reject(new RpcError('timeout', 'The agent did not answer in time.'));
      }, timeoutMs);
      quiet = () => {
        clearTimeout(timer);
        off();
      };
      const off = this.bus.on('session.event', (e) => {
        if (e.sessionId !== sessionId || e.seq <= from) return;
        const crashed = (e.type === 'session.state_changed' && (e.to === 'interrupted' || isTerminal(e.to))) || (e.type === 'turn.ended' && (e.stopReason === CRASHED_STOP || e.stopReason === INTERRUPTED_STOP));
        if (e.type === 'turn.ended' || crashed) {
          clearTimeout(timer);
          off();
          if (crashed) reject(new RpcError('agent_failed', 'The agent stopped before answering.'));
          else resolve();
        }
      });
    });
    ended.catch(() => undefined);
    const content: PromptBlock[] = [{ type: 'text', text }];
    asked = this.repos.queue.push(sessionId, content);
    this.origins.set(asked, origin);
    // A question that could not be sent is answered with the reason now, and never sent later on its own.
    const unsent = async (reason: string | null) => {
      const left = this.repos.queue.list(sessionId).filter((q) => JSON.stringify(q.content) === JSON.stringify(content));
      if (!left.length && !reason) return ended;
      // The start sends it, or a free agent slot does (PL-02); the timeout above takes it back if neither comes.
      if (this.booting.has(sessionId) || (!reason && this.waitingForSlot.has(sessionId))) return ended;
      quiet();
      for (const q of left) this.repos.queue.remove(sessionId, q.id);
      throw new RpcError('agent_failed', reason ?? 'The message could not be sent. The timeline of the session says why.');
    };
    await Promise.race([ended, this.sendNext(sessionId).then(() => unsent(null), (err: Error) => unsent(err.message))]);
    const reply = this.repos.events.list(sessionId).filter((e) => e.seq > from && e.type === 'agent.message' && !e.parentToolCallId).at(-1);
    return reply?.type === 'agent.message' ? reply.text : '';
  }

  /**
   * SR-10, SM-23: writes a replayed conversation to the timeline. Its messages come in pieces, so the user's are put
   * together. `onlyNew` leaves out what the session already has; null when that could not be told.
   */
  private replay(sessionId: string, live: LiveSession, events: readonly AgentEvent[], onlyNew: boolean): number | null {
    const whole: AgentEvent[] = [];
    for (const e of events) {
      const before = whole.at(-1);
      if (e.type === 'user.message' && before?.type === 'user.message') whole[whole.length - 1] = { ...before, content: [{ type: 'text', text: [...before.content, ...e.content].map((c) => (c.type === 'text' ? c.text : '')).join('') }] };
      else whole.push(e);
    }
    const known = onlyNew ? this.repos.events.list(sessionId).flatMap((e) => (e.type === 'user.message' ? [e] : [])) : [];
    const talk = onlyNew ? whole.filter((e) => e.type === 'user.message' || e.type === 'agent.message.chunk' || e.type === 'agent.thought.chunk' || e.type === 'tool.call' || e.type === 'tool.update') : whole;
    const fresh = onlyNew ? sinceLastKnown(talk, known) : talk;
    for (const e of fresh ?? []) this.onAgentEvent(sessionId, live, e);
    if (fresh?.length) this.flush(sessionId, live);
    return fresh ? fresh.length : null;
  }

  /**
   * SR-10: keeps the agent conversation a session leaves (a hand-off, a fresh start, a reload that started afresh, one
   * that went on under another id in a terminal), so Continue from a CLI does not offer it as somebody else's.
   */
  private rememberAgentSession(sessionId: string, next: string | null): void {
    const previous = this.repos.sessions.get(sessionId)?.agentSessionId;
    if (!previous || previous === next) return;
    const key = earlierAgentSessionsKey(sessionId);
    const earlier = this.repos.settings.get<string[]>(key, []);
    if (!earlier.includes(previous)) this.repos.settings.set(key, [...earlier, previous]);
  }

  /** SR-10: every agent conversation the session had, the current one first. */
  agentSessions(sessionId: string): string[] {
    const current = this.repos.sessions.get(sessionId)?.agentSessionId;
    // Fresh starts recorded before the session kept its earlier conversations say which one they left.
    const left = this.repos.events.listOfTypes(sessionId, ['context.fresh_start']).flatMap((e) => (e.type === 'context.fresh_start' && e.fromAgentSessionId ? [e.fromAgentSessionId] : []));
    return [...new Set([...(current ? [current] : []), ...this.repos.settings.get<string[]>(earlierAgentSessionsKey(sessionId), []), ...left])];
  }

  /** SM-23: the conversation comes back from a terminal, where it may have gone on under another id. */
  async takeBack(sessionId: string, conversationId: string): Promise<void> {
    const session = this.repos.sessions.require(sessionId);
    if (this.hasActiveTurn(sessionId) || this.sending.has(sessionId) || ['queued', 'starting', 'working', 'waiting-on-user'].includes(session.state)) return;
    await this.holding(sessionId, async () => {
      await this.stopAgent(sessionId);
      if (session.agentSessionId !== conversationId) {
        this.rememberAgentSession(sessionId, conversationId);
        this.repos.sessions.update(sessionId, { agentSessionId: conversationId });
      }
      await this.startAgent(sessionId, 'terminal');
      if (this.repos.sessions.require(sessionId).state === 'interrupted') this.fire(sessionId, 'reopen', 'Back from the terminal');
    });
  }

  /** SR-08: stops ADE's agent process so the agent's own terminal UI can resume the same conversation. */
  async detach(sessionId: string): Promise<{ agentSessionId: string | null; env: Record<string, string> }> {
    const session = this.repos.sessions.require(sessionId);
    if (this.hasActiveTurn(sessionId)) throw new RpcError('busy', 'Wait for the turn to finish or cancel it first.');
    this.inTerminal.add(sessionId);
    if (this.live.has(sessionId) || this.connecting.has(sessionId)) {
      await this.stopAgent(sessionId);
      this.append(sessionId, { type: 'notice', level: 'info', text: "Stopped ADE's connection so the conversation can go on in a terminal. Continue here, or sending a message, brings it back." });
    }
    // CO-17: a Sentinel session does not merge or push from a terminal either.
    return { agentSessionId: session.agentSessionId, env: session.startedBy === 'sentinel' && session.worktreePath ? await neverMergeEnv(session.worktreePath) : {} };
  }

  /** Stops the agent process tree (used before landing or discarding, and on shutdown). */
  async stopAgent(sessionId: string): Promise<void> {
    const making = this.making.get(sessionId);
    if (making && !this.ending.has(sessionId)) {
      // No agent yet, only a worktree being made for it: the start ends there instead of going on afterwards.
      this.ending.add(sessionId);
      try {
        await making.catch(() => undefined);
        const until = Date.now() + 5000;
        while (this.booting.has(sessionId) && Date.now() < until) await new Promise((r) => setTimeout(r, 25));
      } finally {
        this.ending.delete(sessionId);
      }
    }
    const setup = this.settingUp.get(sessionId);
    if (setup) {
      // The setup works in the worktree, so on Windows nothing can remove that folder before it has ended.
      setup.abort();
      const until = Date.now() + 5000;
      while (this.booting.has(sessionId) && Date.now() < until) await new Promise((r) => setTimeout(r, 25));
    }
    const starting = this.startingAgents.get(sessionId);
    if (starting) {
      // The aborted start ends the agent's process tree, then leaves the map.
      starting.abort();
      await this.untilStarted((m) => !m.has(sessionId));
    }
    const live = this.live.get(sessionId);
    if (!live) return;
    live.closing = true;
    if (live.turnTimer) clearTimeout(live.turnTimer);
    // AP-02: an approval still waiting is withdrawn with an event, or the timeline and the pinned bar would show it
    // as waiting after the agent is gone.
    const cancelled: PermissionDecision = { outcome: 'cancelled' };
    for (const [requestId, p] of live.pending) {
      this.recordDecision(sessionId, requestId, cancelled, 'system', null);
      p.resolve(cancelled);
    }
    live.pending.clear();
    // A turn still running is cut short here: runTurn sees the agent gone and writes no end of its own.
    this.endOpenTurns(sessionId, 'cancelled', live);
    this.live.delete(sessionId);
    this.questions.dropSession(sessionId);
    if (!this.disposed) this.onAgentGone?.(sessionId);
    await live.agent.close();
    // A start this cut short (between its handshake and its last step) is over before anything else starts.
    const until = Date.now() + 5000;
    while (this.connecting.has(sessionId) && Date.now() < until) await new Promise((r) => setTimeout(r, 25));
  }

  /**
   * CO-15: a session still waiting for a free slot is discarded before it starts. Nothing exists on disk yet (no
   * worktree, no branch), so nothing is removed. Returns false when it already left the queue, or when it is a Try
   * again waiting for a slot whose first start already made its worktree: that one is discarded as RV-08 does.
   */
  cancelQueued(sessionId: string): boolean {
    const session = this.repos.sessions.require(sessionId);
    if (session.state !== 'queued' || this.booting.has(sessionId)) return false;
    if (this.setupProgress(sessionId) !== 'none') return false;
    this.bootOptions.delete(sessionId);
    this.repos.settings.delete(bootKey(sessionId));
    for (const q of this.repos.queue.list(sessionId)) this.repos.queue.remove(sessionId, q.id);
    if (!this.fire(sessionId, 'discard', 'Cancelled before it started')) return false;
    this.audit(session, 'session.cancelledQueued', {});
    return true;
  }

  /**
   * PL-13: brings a session to a state it can be discarded from. Queued messages are dropped (so ending the turn sends
   * nothing more); otherwise the agent is stopped at once (no polite cancel-and-wait, since the session is being
   * discarded) and the session marked interrupted. Returns true when it was still queued and is now discarded.
   */
  async stopForClose(sessionId: string): Promise<boolean> {
    for (const q of this.repos.queue.list(sessionId)) this.repos.queue.remove(sessionId, q.id);
    if (this.cancelQueued(sessionId)) return true;
    // The session is being discarded, so the turn is not cancelled politely and waited for: the agent is stopped at
    // once (its process tree killed). A session still starting gets a moment to finish booting first.
    this.ending.add(sessionId);
    try {
      this.settingUp.get(sessionId)?.abort();
      await this.making.get(sessionId)?.catch(() => undefined);
      const until = Date.now() + 2000;
      while (this.booting.has(sessionId) && Date.now() < until) await new Promise((r) => setTimeout(r, 25));
      return await this.stopNow(sessionId);
    } finally {
      this.ending.delete(sessionId);
    }
  }

  private async stopNow(sessionId: string): Promise<false> {
    const live = this.live.get(sessionId);
    if (live) {
      for (const [requestId] of live.pending) this.recordDecision(sessionId, requestId, { outcome: 'cancelled' }, 'system', null);
      live.pending.clear();
    }
    await this.stopAgent(sessionId);
    this.endOpenTurns(sessionId, 'cancelled');
    if (isLive(this.repos.sessions.require(sessionId).state)) this.fire(sessionId, 'crashed', 'Stopped to close the session');
    return false;
  }

  /** Moves a session to a terminal state after a land or discard. */
  async finish(sessionId: string, trigger: 'land' | 'discard'): Promise<void> {
    // Asked before anything stops: a refused landing must not leave a session that says Working without an agent.
    const before = this.repos.sessions.require(sessionId).state;
    if (trigger === 'land' && isLive(before)) throw new RpcError('invalid_state', `A ${before} session cannot be landed.`);
    await this.stopAgent(sessionId);
    await this.releaseSessionProcesses(sessionId);
    await this.sandbox?.release(sessionId).catch(() => undefined);
    const session = this.repos.sessions.require(sessionId);
    if (session.state === 'interrupted') this.fire(sessionId, 'reopen', 'Reopened at the last checkpoint');
    if (!this.fire(sessionId, trigger)) throw new RpcError('invalid_state', `A ${session.state} session cannot be ${trigger === 'land' ? 'landed' : 'discarded'}.`);
    this.repos.settings.delete(bootKey(sessionId));
    this.repos.settings.delete(skillsKey(sessionId));
  }

  /** Waits (at most 5 s) until aborted agent starts have ended their processes. */
  private async untilStarted(done: (starting: ReadonlyMap<string, AbortController>) => boolean): Promise<void> {
    const until = Date.now() + 5000;
    while (!done(this.startingAgents) && Date.now() < until) await new Promise((r) => setTimeout(r, 25));
  }

  async shutdown(): Promise<void> {
    this.disposed = true;
    for (const abort of [...this.startingAgents.values(), ...this.settingUp.values()]) abort.abort();
    await this.untilStarted((m) => m.size === 0);
    await Promise.allSettled([...this.making.values()]);
    await Promise.all([...this.live.keys()].map((id) => this.stopAgent(id)));
    // Starts that were cut short write their last events before the database closes.
    const until = Date.now() + 5000;
    while (this.booting.size && Date.now() < until) await new Promise((r) => setTimeout(r, 25));
    await Promise.all([...this.pending]);
  }
}

/** SR-10: the settings key of the agent conversations a session had before its current one. */
const earlierAgentSessionsKey = (sessionId: string) => `agentSessions.earlier:${sessionId}`;

/** PL-02: the settings key of the sessions whose follow-up waits for a free slot, in order. */
/** SK-01: the skills a session was started with, for the agent it is handed to. */
const skillsKey = (sessionId: string) => `session.skills:${sessionId}`;
const WAITING_FOR_SLOT_KEY = 'waitingForSlot';
/** SM-23: sessions whose conversation was in a terminal when ADE closed: what was said there still has to come back. */
const IN_TERMINAL_KEY = 'sessionsInTerminal';

/** An ordered set of session ids that saves itself on every change. */
class SavedOrder extends Set<string> {
  constructor(private readonly save: (ids: string[]) => void) {
    super();
  }

  override add(id: string): this {
    const had = this.has(id);
    super.add(id);
    if (!had && this.save) this.save([...this]);
    return this;
  }

  override delete(id: string): boolean {
    const had = super.delete(id);
    if (had) this.save([...this]);
    return had;
  }
}

/**
 * The text of a failed prompt. SR-11: the ACP SDK keeps a JSON-RPC error's `data` only on `.data` (the adapters put
 * the readable limit text or a structured reset time there, see docs/DECISIONS.md), so it is added as a "Details:"
 * line, with secrets masked, for the usage-limit watch to read.
 */
export function errorText(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const data = (err as { data?: unknown } | null)?.data;
  const empty = data === undefined || data === null || (typeof data === 'object' && Object.keys(data).length === 0);
  let details = '';
  if (!empty) {
    try {
      details = redactSecrets(typeof data === 'string' ? data : JSON.stringify(data)).slice(0, 1000);
    } catch {
      details = '';
    }
  }
  return (details && !message.includes(details) ? `${message}\nDetails: ${details}` : message).slice(0, 2000);
}

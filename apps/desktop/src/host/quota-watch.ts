import {
  AGENT_LABELS,
  QUOTA_LIMITS,
  RpcError,
  TRANSIENT_EVENTS,
  type AgentId,
  type AgentQuota,
  type AgentStatus,
  type DistributiveOmit,
  type NeedsYouItem,
  type NewSessionEvent,
  type PromptBlock,
  type QuotaCancelReason,
  type QuotaKind,
  type QuotaSessionView,
  type QuotaSettings,
  type Session,
  type SessionEvent,
  type SwitchPreview,
} from '@ade/contracts';
import {
  givenTitle,
  agentQuota,
  applyQuotaEvent,
  briefInputFrom,
  briefParts,
  canWait,
  cutOffSection,
  detectQuota,
  emptyQuota,
  foldQuota,
  isLive,
  isTerminal,
  maskQuote,
  QUOTA_EVENTS,
  quotaNeedsYou,
  quotaTitle,
  suggestedResume,
  cutShort,
  type BriefFile,
  type SessionQuota,
} from '@ade/session-core';
import type { EventBus } from './bus.ts';

type EventInput = DistributiveOmit<NewSessionEvent, 'sessionId'>;

/** The clock and timers the watch uses; tests inject fakes so nothing waits. */
export interface QuotaClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const systemClock: QuotaClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export interface QuotaWatchDeps {
  bus: EventBus;
  /** `SessionService.record`: stores and publishes an event. */
  record(sessionId: string, event: EventInput, turnId?: string | null): unknown;
  /** `SessionService.prompt`: sends now when idle, otherwise queues. */
  prompt(sessionId: string, content: PromptBlock[], origin: 'quota-resume'): Promise<unknown>;
  /** Read at every finding, so a change in Settings applies at once. */
  settings(): QuotaSettings;
  session(sessionId: string): Session | null;
  /** The session's stored events of the given types, in order (all when no types). */
  events(sessionId: string, types?: readonly SessionEvent['type'][]): SessionEvent[];
  /** Sessions with at least one event of the type, for the rebuild at start-up. */
  sessionsWithType(type: SessionEvent['type']): string[];
  /** The files a turn changed, from its start and end checkpoints. */
  turnFiles(sessionId: string, turnId: string): Promise<string[]>;
  /** The files the session changed against its base, with line counts. */
  changedFiles(sessionId: string): Promise<BriefFile[]>;
  /** The agents where the workspace's sessions run: this computer, or its remote machine. */
  agents(workspaceId: string): Promise<AgentStatus[]>;
  refreshInbox(): void;
  audit(entry: { workspaceId: string; sessionId: string; actor: string; action: string; detail: Record<string, unknown> }): void;
  clock?: QuotaClock;
}

/** The message an armed resume sends unless the user edits it. */
export const DEFAULT_RESUME_MESSAGE = 'Continue where you stopped.';

/** Timers are re-checked at least this often, so a long wait never overflows Node's timer and sleep is noticed. */
const MAX_TIMER_MS = 15 * 60_000;

/**
 * SR-11: watches every session's turn ends for an agent reporting a usage limit, a rate limit, an overloaded service
 * or no credit left, using the pure `detectQuota` over the text the agent sent (the turn's error, or its short
 * closing reply). Findings become `quota.reached` events, a Needs-you item and one notification per agent and reset
 * window. It sends a message only for a resume the user armed, at the armed time; a time that passed while ADE was
 * closed, or more than an hour before the machine woke, is never sent by itself.
 */
export class QuotaWatch {
  private readonly views = new Map<string, QuotaSessionView>();
  private readonly timers = new Map<string, unknown>();
  /** Tries left after a resume was sent, kept until a turn ends without a limit. */
  private readonly retries = new Map<string, { left: number; message: string; attempt: number }>();
  private readonly notified = new Set<string>();
  private readonly clock: QuotaClock;
  private readonly off: () => void;
  private disposed = false;

  constructor(private readonly deps: QuotaWatchDeps) {
    this.clock = deps.clock ?? systemClock;
    this.off = deps.bus.on('session.event', (e) => this.onEvent(e));
    this.rebuild();
  }

  dispose(): void {
    this.disposed = true;
    this.off();
    for (const t of this.timers.values()) this.clock.clearTimeout(t);
    this.timers.clear();
  }

  // ---------------------------------------------------------------- queries

  get(sessionId: string): QuotaSessionView {
    this.require(sessionId);
    return this.viewOf(sessionId);
  }

  agents(): AgentQuota[] {
    const findings: SessionQuota[] = [];
    for (const [sessionId, v] of this.views) {
      const s = this.deps.session(sessionId);
      if (!v.reached || !s || isTerminal(s.state)) continue;
      findings.push({ sessionId, agentId: v.reached.agentId, kind: v.reached.kind, resetAt: v.reached.resetAt, reportedAt: v.reached.ts });
    }
    return agentQuota(findings, new Date(this.clock.now()));
  }

  /** Sessions with a resume armed, with its time. */
  armed(): { sessionId: string; at: string }[] {
    return [...this.views.entries()].flatMap(([sessionId, v]) => (v.armed ? [{ sessionId, at: v.armed.at }] : []));
  }

  inbox(): NeedsYouItem[] {
    const items: NeedsYouItem[] = [];
    for (const [sessionId, v] of this.views) {
      if (!v.reached || !quotaNeedsYou(v)) continue;
      const s = this.deps.session(sessionId);
      // Working again, resumed or with a new message: only the end of that turn tells whether the limit still holds.
      if (!s || isTerminal(s.state) || isLive(s.state) || s.loopRunId) continue; // PL-22: the loop's own item says it
      items.push({
        id: `quota:${sessionId}`,
        sessionId,
        sessionTitle: givenTitle(s),
        kind: 'quota',
        title: v.missed ? 'The resume time passed while ADE was closed' : quotaTitle(AGENT_LABELS[v.reached.agentId], v.reached.kind),
        createdAt: v.reached.ts,
      });
    }
    return items;
  }

  async switchPreview(sessionId: string): Promise<SwitchPreview> {
    const session = this.require(sessionId);
    const v = this.viewOf(sessionId);
    const events = this.deps.events(sessionId);
    const turnId = v.reached?.turnId ?? null;
    const cutOffFiles = turnId ? await this.deps.turnFiles(sessionId, turnId).catch(() => []) : [];
    const changed = await this.deps.changedFiles(sessionId).catch(() => []);
    const text = switchBrief(briefInputFrom(events), changed, cutOffFiles, v.reached?.kind ?? 'usage', AGENT_LABELS[session.agentId]);
    const quotas = new Map(this.agents().map((q) => [q.agentId, q]));
    const statuses = await this.deps.agents(session.workspaceId).catch(() => []);
    const agents = statuses
      .filter((a) => a.id !== session.agentId)
      .map((a) => ({
        agentId: a.id,
        ready: a.health === 'ready',
        reason: a.health === 'ready' ? null : a.health === 'needs-sign-in' ? 'Needs sign-in in its own flow' : 'Not installed',
        quota: quotas.get(a.id) ?? null,
      }));
    return { text, cutOffFiles: cutOffFiles.slice(0, 500), agents };
  }

  // ---------------------------------------------------------------- user actions

  arm(sessionId: string, at: string, message: string, retries: number): void {
    const session = this.require(sessionId);
    const v = this.viewOf(sessionId);
    if (!v.reached) throw new RpcError('not_found', 'This session has no usage limit to wait for.');
    if (!canWait(v.reached.kind)) throw new RpcError('invalid', 'Waiting does not help when the agent is out of credit.');
    this.deps.record(sessionId, { type: 'quota.resume_armed', reachedSeq: v.reached.seq, at: new Date(at).toISOString(), message, retries });
    this.retries.delete(sessionId);
    this.deps.audit({ workspaceId: session.workspaceId, sessionId, actor: 'user', action: 'quota.resume_armed', detail: { at, retries } });
  }

  /** Arms every session of the agent that stopped on its limit and has nothing armed, each with the default message. */
  armAll(agentId: AgentId, at: string): string[] {
    const q = this.agents().find((a) => a.agentId === agentId);
    if (!q) return [];
    const armed: string[] = [];
    for (const sessionId of q.sessions) {
      const v = this.viewOf(sessionId);
      if (!v.reached || v.armed || !canWait(v.reached.kind)) continue;
      this.arm(sessionId, at, DEFAULT_RESUME_MESSAGE, 0);
      armed.push(sessionId);
    }
    return armed;
  }

  cancel(sessionId: string): void {
    this.require(sessionId);
    this.cancelWith(sessionId, 'user');
  }

  /** "Resume now", after a missed time or instead of waiting. */
  async resumeNow(sessionId: string, message: string): Promise<void> {
    this.require(sessionId);
    const v = this.viewOf(sessionId);
    if (!v.reached) throw new RpcError('not_found', 'This session has no usage limit to resume from.');
    if (v.armed) this.cancelWith(sessionId, 'user');
    await this.send(sessionId, v.reached.seq, message, 0);
  }

  /** "Mark as usage limit..." for a message ADE did not recognise. */
  mark(sessionId: string, kind: QuotaKind, resetAt: string | null): void {
    const session = this.require(sessionId);
    if (isTerminal(session.state)) throw new RpcError('session_ended', 'This session has ended.');
    const events = this.deps.events(sessionId);
    const lastTurn = events.findLast((e) => e.type === 'turn.started');
    const turnId = lastTurn?.type === 'turn.started' ? lastTurn.turnId : null;
    const said = events.findLast((e) => (e.type === 'notice' && e.level === 'error') || (e.type === 'agent.message' && !e.parentToolCallId));
    const quote = said?.type === 'notice' || said?.type === 'agent.message' ? maskQuote(said.text) : 'Marked by you.';
    this.deps.record(
      sessionId,
      { type: 'quota.reached', turnId, agentId: session.agentId, kind, resetAt: resetAt ? new Date(resetAt).toISOString() : null, localAssumed: false, quote, confidence: 'manual' },
      turnId,
    );
  }

  /** "Not a limit": the card and the agent-wide state from it go; the plain error notice stays. */
  dismiss(sessionId: string): void {
    this.require(sessionId);
    const v = this.viewOf(sessionId);
    if (!v.reached) return;
    this.deps.record(sessionId, { type: 'quota.resume_cancelled', reachedSeq: v.reached.seq, reason: 'not-a-limit' });
  }

  /** The session went to another agent (SR-07). */
  handedOff(sessionId: string): void {
    const v = this.viewOf(sessionId);
    if (v.reached) this.deps.record(sessionId, { type: 'quota.resume_cancelled', reachedSeq: v.reached.seq, reason: 'handed-off' });
  }

  // ---------------------------------------------------------------- the watch

  private require(sessionId: string): Session {
    const session = this.deps.session(sessionId);
    if (!session) throw new RpcError('not_found', 'Session not found.');
    return session;
  }

  private viewOf(sessionId: string): QuotaSessionView {
    return this.views.get(sessionId) ?? emptyQuota();
  }

  /**
   * Start-up: limits and armed resumes come back from the log. A resume whose time passed while ADE was not running
   * is marked missed and never sent.
   */
  private rebuild() {
    for (const sessionId of this.deps.sessionsWithType('quota.reached')) {
      const session = this.deps.session(sessionId);
      if (!session || isTerminal(session.state)) continue;
      const v = foldQuota(this.deps.events(sessionId, QUOTA_EVENTS));
      if (!v.reached) continue;
      this.views.set(sessionId, v);
      if (v.armed) {
        if (new Date(v.armed.at).getTime() <= this.clock.now()) this.deps.record(sessionId, { type: 'quota.resume_cancelled', reachedSeq: v.armed.reachedSeq, reason: 'missed' });
        else this.schedule(sessionId);
      }
    }
  }

  private onEvent(e: SessionEvent) {
    if (this.disposed || TRANSIENT_EVENTS.has(e.type)) return;
    const sessionId = e.sessionId;
    if (e.type === 'session.state_changed' && isTerminal(e.to)) {
      const v = this.views.get(sessionId);
      // Recorded after the bus has delivered `e` to every listener.
      if (v?.reached) queueMicrotask(() => !this.disposed && this.deps.record(sessionId, { type: 'quota.resume_cancelled', reachedSeq: v.reached!.seq, reason: 'ended' }));
      this.unschedule(sessionId);
      this.retries.delete(sessionId);
      return;
    }
    const prev = this.views.get(sessionId);
    const base = prev ?? emptyQuota();
    const next = applyQuotaEvent(base, e);
    if (next !== base) {
      if (next.reached) this.views.set(sessionId, next);
      else this.views.delete(sessionId);
      this.afterChange(sessionId, base, next);
    }
    if (e.type === 'turn.started' && prev?.armed) {
      // A turn the armed resume did not start: the user continued themselves (or a queued message went first).
      const last = this.deps.events(sessionId, ['user.message']).at(-1);
      if (last?.type !== 'user.message' || last.origin !== 'quota-resume') queueMicrotask(() => this.cancelWith(sessionId, 'continued'));
    }
    if (e.type === 'turn.ended') queueMicrotask(() => this.onTurnEnded(sessionId, e));
  }

  private afterChange(sessionId: string, prev: QuotaSessionView, next: QuotaSessionView) {
    if (next.armed) {
      if (next.armed.at !== prev.armed?.at || !this.timers.has(sessionId)) this.schedule(sessionId);
    } else this.unschedule(sessionId);
    if (quotaNeedsYou(prev) !== quotaNeedsYou(next) || prev.missed !== next.missed || prev.reached?.seq !== next.reached?.seq) this.deps.refreshInbox();
    this.deps.bus.emit('quota.changed', { sessionId });
  }

  private onTurnEnded(sessionId: string, e: Extract<SessionEvent, { type: 'turn.ended' }>) {
    if (this.disposed || cutShort(e.stopReason)) return;
    const session = this.deps.session(sessionId);
    if (!session || isTerminal(session.state)) return;
    const turn = this.turnEvents(sessionId, e.turnId);
    const settings = this.deps.settings();
    const now = new Date(this.clock.now());
    let finding = null;
    if (e.stopReason === 'error') {
      const notice = turn.findLast((x) => x.type === 'notice' && x.level === 'error');
      if (notice?.type === 'notice') finding = detectQuota(notice.text, { now, extraPatterns: settings.patterns, source: 'error' });
    } else {
      // Only a short reply that is the agent's whole answer in the turn.
      const messages = turn.filter((x) => x.type === 'agent.message' && !x.parentToolCallId);
      const only = messages.length === 1 ? messages[0] : null;
      if (only?.type === 'agent.message') finding = detectQuota(only.text, { now, extraPatterns: settings.patterns, source: 'message' });
    }
    if (!finding) {
      this.retries.delete(sessionId);
      return;
    }
    this.deps.record(sessionId, { type: 'quota.reached', turnId: e.turnId, agentId: session.agentId, ...finding }, e.turnId);
    const v = this.viewOf(sessionId);
    const retry = this.retries.get(sessionId);
    if (retry && retry.left > 0 && v.reached && canWait(v.reached.kind)) {
      // "If it fails again, try up to 3 times": the next try at the new reset.
      const at = suggestedResume(v.reached, now, settings.marginMinutes).toISOString();
      this.deps.record(sessionId, { type: 'quota.resume_armed', reachedSeq: v.reached.seq, at, message: retry.message, retries: retry.left - 1 });
    } else this.retries.delete(sessionId);
    this.notify(session, finding.kind, finding.resetAt);
  }

  /** The events between the turn's start and its end. */
  private turnEvents(sessionId: string, turnId: string): SessionEvent[] {
    const all = this.deps.events(sessionId);
    const start = all.findLastIndex((x) => x.type === 'turn.started' && x.turnId === turnId);
    if (start === -1) return [];
    const end = all.findIndex((x, n) => n > start && x.type === 'turn.ended' && x.turnId === turnId);
    return all.slice(start, end === -1 ? undefined : end + 1);
  }

  /** One notification per agent and reset window (resets within 15 minutes of each other share one). */
  private notify(session: Session, kind: QuotaKind, resetAt: string | null) {
    if (!this.deps.settings().notify) return;
    const now = this.clock.now();
    const window = resetAt ? Math.round(new Date(resetAt).getTime() / (15 * 60_000)) : `n${Math.floor(now / 3_600_000)}`;
    const key = `${session.agentId}:${kind}:${window}`;
    if (this.notified.has(key)) return;
    this.notified.add(key);
    const stopped = this.agents().find((a) => a.agentId === session.agentId)?.sessions.length ?? 1;
    this.deps.bus.emit('notify', {
      sessionId: session.id,
      kind: 'usage-limit',
      title: `${quotaTitle(AGENT_LABELS[session.agentId], kind)}`,
      body: `${quotaTitle(AGENT_LABELS[session.agentId], kind)}. ${stopped} ${stopped === 1 ? 'session' : 'sessions'} stopped.`,
    });
  }

  private cancelWith(sessionId: string, reason: QuotaCancelReason) {
    if (this.disposed) return;
    const v = this.viewOf(sessionId);
    if (!v.armed) return;
    this.deps.record(sessionId, { type: 'quota.resume_cancelled', reachedSeq: v.armed.reachedSeq, reason });
  }

  private schedule(sessionId: string) {
    this.unschedule(sessionId);
    const armed = this.viewOf(sessionId).armed;
    if (!armed || this.disposed) return;
    const wait = Math.max(0, new Date(armed.at).getTime() - this.clock.now());
    this.timers.set(
      sessionId,
      this.clock.setTimeout(() => {
        this.timers.delete(sessionId);
        this.fire(sessionId);
      }, Math.min(wait, MAX_TIMER_MS)),
    );
  }

  private unschedule(sessionId: string) {
    const t = this.timers.get(sessionId);
    if (t !== undefined) this.clock.clearTimeout(t);
    this.timers.delete(sessionId);
  }

  /** The timer fired: send if the time has come, wait more if not, and never send more than an hour late. */
  private fire(sessionId: string) {
    if (this.disposed) return;
    const v = this.viewOf(sessionId);
    if (!v.armed || !v.reached) return;
    const at = new Date(v.armed.at).getTime();
    const now = this.clock.now();
    if (now < at) return this.schedule(sessionId);
    if (now - at > QUOTA_LIMITS.missedAfterMinutes * 60_000) {
      this.cancelWith(sessionId, 'missed');
      return;
    }
    const session = this.deps.session(sessionId);
    if (!session || isTerminal(session.state)) return;
    const { message, retriesLeft } = v.armed;
    void this.send(sessionId, v.reached.seq, message, retriesLeft).catch((err: Error) =>
      this.deps.record(sessionId, { type: 'notice', level: 'error', text: `The armed resume could not be sent: ${err.message}` }),
    );
  }

  private async send(sessionId: string, reachedSeq: number, message: string, retriesLeft: number) {
    const attempt = (this.retries.get(sessionId)?.attempt ?? 0) + 1;
    this.retries.set(sessionId, { left: retriesLeft, message, attempt });
    this.deps.record(sessionId, { type: 'quota.resumed', reachedSeq, attempt });
    await this.deps.prompt(sessionId, [{ type: 'text', text: message }], 'quota-resume');
  }
}

/**
 * The brief "Continue with another agent" shows: who stopped and why, the files the cut-off turn changed, then
 * WA-13's brief sections. The hand-off adds the previous agent's last message and the diff itself, so those are left
 * out. Capped at the hand-off note's limit by trimming the changed-file lists first.
 */
export function switchBrief(input: ReturnType<typeof briefInputFrom>, changed: BriefFile[], cutOff: string[], kind: QuotaKind, fromLabel: string): string {
  const build = (files: BriefFile[], cut: string[], max: number) => {
    const parts = briefParts({ ...input, changedFiles: files });
    const body = (['first-prompt', 'later-prompts', 'corrections', 'plan', 'changed-files', 'failing-command', 'receipt', 'fence'] as const).flatMap((s) => (parts[s] ? [parts[s]] : []));
    return [`${fromLabel} stopped before finishing. Carry on with the task in the same worktree.`, cutOffSection(cut, kind, max), ...body].join('\n\n');
  };
  let files = changed;
  let max = 50;
  let text = build(files, cutOff, max);
  while (text.length > QUOTA_LIMITS.brief && (files.length > 0 || max > 5)) {
    files = files.slice(0, Math.floor(files.length / 2));
    max = Math.max(5, Math.floor(max / 2));
    text = build(files, cutOff, max);
  }
  return text.length > QUOTA_LIMITS.brief ? `${text.slice(0, QUOTA_LIMITS.brief - 20)}\n[brief trimmed]` : text;
}

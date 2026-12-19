import {
  RpcError,
  TRANSIENT_EVENTS,
  type BriefPreview,
  type BriefSection,
  type ContextFill,
  type ContextSettings,
  type ContextView,
  type DistributiveOmit,
  type NewSessionEvent,
  type Session,
  type SessionEvent,
} from '@ade/contracts';
import {
  applyContextWatchEvent,
  applyReport,
  availableSections,
  briefInputFrom,
  buildBrief,
  buildReminder,
  CONTEXT_EVENTS,
  contextFold,
  contextView,
  emptyContextWatch,
  estimateTokens,
  isTerminal,
  type BriefFile,
  type ContextAction,
  type ContextWatchState,
} from '@ade/session-core';
import type { EventBus } from './bus.ts';

type EventInput = DistributiveOmit<NewSessionEvent, 'sessionId'>;

export interface ContextWatchDeps {
  bus: EventBus;
  /** `SessionService.record`: stores and publishes an event. */
  record(sessionId: string, event: EventInput, turnId?: string | null): unknown;
  /** Read at every report, so a change in Settings applies at once. */
  settings(): ContextSettings;
  session(sessionId: string): Session | null;
  /** PL-11: the name the session shows (defaults to its title). */
  name?(session: Session): string;
  sessions(workspaceId: string): Session[];
  /** The session's stored events of the given types, in order. */
  events(sessionId: string, types?: readonly SessionEvent['type'][]): SessionEvent[];
  /** The files the session changed against its base, from Git, with line counts. */
  changedFiles(sessionId: string): Promise<BriefFile[]>;
  /** ED-05: the texts of the workspace's enabled lessons that go with first prompts. */
  lessons(workspaceId: string): string[];
}

/**
 * WA-13: watches every session's usage reports (the host's `context.usage` topic) and stored events with the pure
 * `applyReport` fold. It records how full the context is (`context.measured`), a fall that means the agent shortened
 * its memory (`context.compacted`) and one "nearly full" warning per conversation (`context.warned`). It never sends
 * anything to an agent; the brief and the reminder it builds are only shown to the user.
 */
export class ContextWatch {
  private readonly states = new Map<string, ContextWatchState>();
  private readonly offs: (() => void)[];
  private disposed = false;

  constructor(private readonly deps: ContextWatchDeps) {
    this.offs = [deps.bus.on('session.event', (e) => this.onEvent(e)), deps.bus.on('context.usage', (u) => this.onUsage(u))];
  }

  dispose(): void {
    this.disposed = true;
    for (const off of this.offs) off();
  }

  // ---------------------------------------------------------------- queries

  get(sessionId: string): ContextView {
    this.require(sessionId);
    return contextView(contextFold(this.deps.events(sessionId, CONTEXT_EVENTS)), this.deps.settings().warnAt);
  }

  /** The sessions of a workspace that are nearly full now (for the Sessions list). */
  nearlyFull(workspaceId: string): ContextFill[] {
    const warnAt = this.deps.settings().warnAt;
    return this.deps.sessions(workspaceId).flatMap((s) => {
      if (isTerminal(s.state)) return [];
      const v = contextView(contextFold(this.deps.events(s.id, CONTEXT_EVENTS)), warnAt);
      return v.nearlyFull && v.percent !== null ? [{ sessionId: s.id, percent: v.percent }] : [];
    });
  }

  async briefPreview(sessionId: string, sections: readonly BriefSection[]): Promise<BriefPreview> {
    this.require(sessionId);
    const input = { ...briefInputFrom(this.deps.events(sessionId)), changedFiles: await this.deps.changedFiles(sessionId).catch(() => []) };
    const text = buildBrief(input, sections);
    return { text, estimatedTokens: estimateTokens(text), available: availableSections(input) };
  }

  reminderPreview(sessionId: string): { text: string } {
    const session = this.require(sessionId);
    const input = briefInputFrom(this.deps.events(sessionId));
    return { text: buildReminder({ corrections: input.corrections, lessons: this.deps.lessons(session.workspaceId), fence: input.fence, receiptItems: input.receiptItems }) };
  }

  /** "Not needed" on a compaction card. */
  dismissCompaction(sessionId: string, seq: number): void {
    this.require(sessionId);
    const fold = contextFold(this.deps.events(sessionId, CONTEXT_EVENTS));
    const card = fold.compactions.find((c) => c.seq === seq);
    if (!card) throw new RpcError('not_found', 'That card is no longer in the timeline.');
    if (!card.dismissed) this.deps.record(sessionId, { type: 'context.compaction_dismissed', compactedSeq: seq });
  }

  // ---------------------------------------------------------------- the watch

  private require(sessionId: string): Session {
    const session = this.deps.session(sessionId);
    if (!session) throw new RpcError('not_found', 'Session not found.');
    return session;
  }

  /** The watch state, rebuilt from the log the first time a session is seen (after a restart, say). */
  private stateOf(sessionId: string): { state: ContextWatchState; fresh: boolean } {
    const known = this.states.get(sessionId);
    if (known) return { state: known, fresh: false };
    const state = this.deps.events(sessionId, CONTEXT_EVENTS).reduce(applyContextWatchEvent, emptyContextWatch());
    this.states.set(sessionId, state);
    return { state, fresh: true };
  }

  private onUsage(u: { sessionId: string; used: number | null; size: number | null }) {
    // WA-14: reports with only a cost say nothing about the context.
    if (this.disposed || u.used === null || u.size === null) return;
    const { state } = this.stateOf(u.sessionId);
    const out = applyReport(state, { used: u.used, size: u.size }, this.deps.settings().warnAt);
    this.states.set(u.sessionId, out.state);
    // Not inside an event listener, so the actions can be recorded at once.
    this.act(u.sessionId, out.actions);
  }

  private onEvent(e: SessionEvent) {
    if (this.disposed || TRANSIENT_EVENTS.has(e.type)) return;
    if (e.type === 'session.state_changed' && isTerminal(e.to)) {
      this.states.delete(e.sessionId);
      return;
    }
    const { state, fresh } = this.stateOf(e.sessionId);
    // A rebuilt state already contains `e`.
    let next = fresh ? state : applyContextWatchEvent(state, e);
    if (e.type === 'turn.ended') {
      const used = e.usage?.contextUsed ?? null;
      const size = e.usage?.contextSize ?? null;
      if (used !== null && size !== null && size > 0) {
        const out = applyReport({ ...next, turnId: e.turnId }, { used, size }, this.deps.settings().warnAt, true);
        next = { ...out.state, turnId: null, step: null };
        // Recorded after the bus has delivered `e` to every listener, so the renderer sees the turn end first (its
        // projection skips sequence numbers it has already passed).
        queueMicrotask(() => this.act(e.sessionId, out.actions));
      }
    }
    this.states.set(e.sessionId, next);
  }

  private act(sessionId: string, actions: ContextAction[]) {
    if (this.disposed || !actions.length) return;
    const session = this.deps.session(sessionId);
    if (!session || isTerminal(session.state)) return;
    for (const a of actions) {
      if (a.kind === 'measured') this.deps.record(sessionId, { type: 'context.measured', turnId: a.turnId, used: a.used, size: a.size }, a.turnId);
      else if (a.kind === 'compacted') this.deps.record(sessionId, { type: 'context.compacted', turnId: a.turnId, before: a.before, after: a.after, size: a.size }, a.turnId);
      else {
        this.deps.record(sessionId, { type: 'context.warned', turnId: a.turnId, used: a.used, size: a.size, percent: a.percent }, a.turnId);
        if (this.deps.settings().notify) {
          this.deps.bus.emit('notify', { sessionId, kind: 'context-nearly-full', title: 'A session is nearly out of context', body: `${this.deps.name?.(session) ?? session.title}: context ${a.percent}% full` });
        }
      }
    }
  }
}

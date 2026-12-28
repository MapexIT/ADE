import type { AgentId, AgentQuota, DistributiveOmit, LimitWindow, NewSessionEvent, Session, SessionEvent, UsageView } from '@ade/contracts';
import { givenTitle, buildUsage, USAGE_EVENTS, usageSince, type UsageSessionInput } from '@ade/session-core';
import type { EventBus } from './bus.ts';
import type { Database } from './db.ts';

type EventInput = DistributiveOmit<NewSessionEvent, 'sessionId'>;

export interface UsageServiceDeps {
  bus: EventBus;
  db: Database;
  /** `SessionService.record`: stores and publishes an event. */
  record(sessionId: string, event: EventInput, turnId?: string | null): unknown;
  session(sessionId: string): Session | null;
  /** Sessions whose agent process runs now. */
  liveSessions(): Session[];
  /** The installed CLIs (one card each). */
  agents(): Promise<AgentId[]>;
  /** SR-11: limits a turn stopped on that still hold. */
  limits(): AgentQuota[];
  now?: () => number;
  /** The shortest gap between two `usage.changed` pushes. */
  throttleMs?: number;
}

/** Stored events that change the totals, the window or the limits. */
const STORED: ReadonlySet<SessionEvent['type']> = new Set<SessionEvent['type']>([...USAGE_EVENTS, 'quota.resume_cancelled']);

/** A limit window is recorded again when its status, id or reset changes, or its use moves by this much. */
const UTILIZATION_STEP = 0.05;

/** SQLite allows 999 bound parameters in older builds; stay well below it. */
const CHUNK = 400;

/**
 * ST-08: usage per CLI. Subscribes to the host bus (stored session events, the live `context.usage` reports and
 * the limit windows on `usage.report`, session and limit changes), folds stored events of the last 7 days with the pure
 * `buildUsage`, and pushes the whole view as `usage.changed` at most every `throttleMs` (500 ms: twice a second).
 * Totals come from stored events only (no table of their own), so they survive a restart unchanged. Limit windows
 * an agent reports are recorded as `usage.window` events when they change. Nothing here leaves the machine.
 */
export class UsageService {
  private readonly offs: (() => void)[];
  private readonly context = new Map<string, { used: number; size: number }>();
  private readonly lastWindow = new Map<string, LimitWindow>();
  private stored: { day: string; sessions: UsageSessionInput[] } | null = null;
  private installed: AgentId[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastPush = 0;
  private disposed = false;
  private readonly now: () => number;
  private readonly throttleMs: number;

  constructor(private readonly deps: UsageServiceDeps) {
    this.now = deps.now ?? Date.now;
    this.throttleMs = deps.throttleMs ?? 500;
    this.offs = [
      deps.bus.on('session.event', (e) => {
        if (!STORED.has(e.type)) return;
        this.stored = null;
        this.schedule();
      }),
      deps.bus.on('session.changed', ({ session }) => {
        if (!this.deps.liveSessions().some((s) => s.id === session.id)) this.context.delete(session.id);
        this.schedule();
      }),
      deps.bus.on('context.usage', (u) => {
        // WA-14 also publishes reports with only a cost; the context fill needs both numbers.
        if (u.used === null || u.size === null) return;
        this.context.set(u.sessionId, { used: u.used, size: u.size });
        this.schedule();
      }),
      deps.bus.on('usage.report', (u) => this.onReport(u.sessionId, u.turnId, u.limit)),
      deps.bus.on('quota.changed', () => this.schedule()),
    ];
    void this.refreshAgents();
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const off of this.offs) off();
  }

  async get(): Promise<UsageView> {
    await this.refreshAgents();
    return this.view();
  }

  /** The view now, from the cached stored part and the live reports. */
  view(): UsageView {
    const now = new Date(this.now());
    const day = now.toDateString();
    if (!this.stored || this.stored.day !== day) this.stored = { day, sessions: this.load(now) };
    const live = this.deps.liveSessions().map((s) => {
      const c = this.context.get(s.id) ?? this.lastContext(s.id);
      return { agentId: s.agentId, sessionId: s.id, workspaceId: s.workspaceId, title: givenTitle(s), state: s.state, contextUsed: c?.used ?? null, contextSize: c?.size ?? null };
    });
    return { at: now.toISOString(), agents: buildUsage({ sessions: this.stored.sessions, agents: this.installed, limits: this.deps.limits(), live, now }) };
  }

  private async refreshAgents() {
    try {
      this.installed = await this.deps.agents();
    } catch {
      // Keep the last list; cards for CLIs with usage still show.
    }
  }

  /** Every session with a usage event in the last 7 days, with all its usage events (a conversation's cost may start earlier). */
  private load(now: Date): UsageSessionInput[] {
    const since = usageSince(now).toISOString();
    const marks = USAGE_EVENTS.map(() => '?').join(', ');
    const ids = this.deps.db
      .all<{ session_id: string; agent_id: string }>(
        `SELECT DISTINCT e.session_id, s.agent_id FROM events e JOIN sessions s ON s.id = e.session_id WHERE e.type IN (${marks}) AND e.ts >= ?`,
        ...USAGE_EVENTS,
        since,
      )
      .map((r) => ({ id: String(r.session_id), agentId: r.agent_id as AgentId }));
    const events = new Map<string, SessionEvent[]>();
    for (let i = 0; i < ids.length; i += CHUNK) {
      const part = ids.slice(i, i + CHUNK);
      for (const r of this.deps.db.all<{ session_id: string; payload_json: string }>(
        `SELECT session_id, payload_json FROM events WHERE type IN (${marks}) AND session_id IN (${part.map(() => '?').join(', ')}) ORDER BY session_id, seq`,
        ...USAGE_EVENTS,
        ...part.map((p) => p.id),
      )) {
        const list = events.get(String(r.session_id)) ?? [];
        list.push(JSON.parse(r.payload_json) as SessionEvent);
        events.set(String(r.session_id), list);
      }
    }
    return ids.flatMap((s) => this.byAgent(s, events.get(s.id) ?? []));
  }

  /** SR-07: a session handed off to another agent counts for each agent what happened while it ran. */
  private byAgent(s: { id: string; agentId: AgentId }, events: SessionEvent[]): UsageSessionInput[] {
    const swaps = this.deps.db.all<{ ts: string; detail_json: string }>(`SELECT ts, detail_json FROM audit_log WHERE session_id = ? AND action = 'session.handed_off' ORDER BY ts, rowid`, s.id);
    const parts: UsageSessionInput[] = [];
    let rest = events;
    for (const swap of swaps) {
      const { from } = JSON.parse(swap.detail_json) as { from?: AgentId };
      if (!from) continue;
      parts.push({ id: s.id, agentId: from, events: rest.filter((e) => e.ts < swap.ts) });
      rest = rest.filter((e) => e.ts >= swap.ts);
    }
    return [...parts, { ...s, events: rest }].filter((p) => p.events.length);
  }

  /** A live session that has not reported since ADE started: the context its last turn ended with. */
  private lastContext(sessionId: string): { used: number; size: number } | null {
    const r = this.deps.db.get<{ payload_json: string }>(`SELECT payload_json FROM events WHERE session_id = ? AND type = 'turn.ended'
         AND seq > COALESCE((SELECT MAX(seq) FROM events WHERE session_id = ? AND type = 'agent.features' AND json_extract(payload_json, '$.conversation') = 'new'), 0)
       ORDER BY seq DESC LIMIT 1`, sessionId, sessionId);
    if (!r) return null;
    const u = (JSON.parse(r.payload_json) as Extract<SessionEvent, { type: 'turn.ended' }>).usage;
    return u?.contextUsed != null && u.contextSize != null ? { used: u.contextUsed, size: u.contextSize } : null;
  }

  private onReport(sessionId: string, turnId: string | null, limit: LimitWindow) {
    const s = this.deps.session(sessionId);
    if (!s) return;
    const key = `${s.agentId}\u0000${sessionId}`;
    const prev = this.lastWindow.get(key);
    const moved =
      !prev ||
      prev.window !== limit.window ||
      prev.status !== limit.status ||
      Math.abs(Date.parse(prev.resetsAt ?? '0') - Date.parse(limit.resetsAt ?? '0')) > 60_000 ||
      (prev.utilization === null) !== (limit.utilization === null) ||
      Math.abs((prev.utilization ?? 0) - (limit.utilization ?? 0)) >= UTILIZATION_STEP;
    if (!moved) return;
    this.lastWindow.set(key, limit);
    this.deps.record(sessionId, { type: 'usage.window', turnId, limit }, turnId);
  }

  private schedule() {
    if (this.disposed || this.timer) return;
    const wait = Math.max(0, this.lastPush + this.throttleMs - this.now());
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.disposed) return;
      this.lastPush = this.now();
      try {
        this.deps.bus.emit('usage.changed', this.view());
      } catch (err) {
        console.error('[host] usage view failed', err);
      }
    }, wait);
  }
}

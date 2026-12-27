import { randomUUID } from 'node:crypto';
import {
  SessionEvent,
  type AuditEntry,
  type HistoryEntry,
  type LandedOrigin,
  type LandingRecord,
  type NewSessionEvent,
  type PermissionDecision,
  type PermissionOption,
  type PermissionRequest,
  type PromptBlock,
  ProblemSnapshot,
  redactArgs,
  redactCommand,
  redactDeep,
  redactKnownSecrets,
  type Problem,
  type Run,
  type RunConfig,
  type Session,
  type SessionEventOf,
  type SessionIdentity,
  type SessionState,
  type Turn,
  type Workspace,
} from '@ade/contracts';
import { maskedEvent } from './masked-events.ts';
import type { Database } from './db.ts';

const now = () => new Date().toISOString();
type R = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));

/** Repository pattern: each class owns one table and maps rows to contract types. */
/** HI-17: `{ host, path }` from `workspaces.remote_json`, or null. */
function parseRemote(value: unknown): Workspace['remote'] {
  if (typeof value !== 'string' || !value) return null;
  try {
    const v = JSON.parse(value) as { host?: unknown; path?: unknown };
    return typeof v.host === 'string' && typeof v.path === 'string' ? { host: v.host, path: v.path } : null;
  } catch {
    return null;
  }
}

export class WorkspaceRepo {
  constructor(private readonly db: Database) {}

  private map = (r: R): Workspace => ({
    id: String(r.id),
    rootPath: String(r.root_path),
    name: String(r.name),
    createdAt: String(r.created_at),
    lastOpenedAt: String(r.last_opened_at),
    remote: parseRemote(r.remote_json),
  });

  list(): Workspace[] {
    return this.db.all<R>('SELECT * FROM workspaces ORDER BY last_opened_at DESC').map(this.map);
  }

  /** The workspaces on the user's list. `list` has the removed ones too: their sessions and worktrees still exist. */
  shown(): Workspace[] {
    return this.db.all<R>('SELECT * FROM workspaces WHERE removed_at IS NULL ORDER BY last_opened_at DESC').map(this.map);
  }

  /** HI-19: takes it off the list; `upsert` of the same folder brings it back. */
  remove(id: string): void {
    this.db.run('UPDATE workspaces SET removed_at = ? WHERE id = ?', now(), id);
  }

  /** HI-19: another folder for a workspace. A workspace without sessions that has the folder already gives way. */
  relocate(id: string, rootPath: string, name: string): Workspace {
    return this.db.transaction(() => {
      const other = this.db.get<R>('SELECT id FROM workspaces WHERE root_path = ? AND id <> ?', rootPath, id);
      if (other) this.db.run('UPDATE workspaces SET root_path = ?, removed_at = ? WHERE id = ?', `${rootPath}#replaced-${String(other.id)}`, now(), String(other.id));
      this.db.run('UPDATE workspaces SET root_path = ?, name = ?, removed_at = NULL WHERE id = ?', rootPath, name, id);
      return this.get(id)!;
    });
  }

  /** The workspace while it is on the user's list: null once removed, or given way to another (`#replaced-`). */
  getShown(id: string): Workspace | null {
    const r = this.db.get<R>('SELECT * FROM workspaces WHERE id = ? AND removed_at IS NULL', id);
    return r ? this.map(r) : null;
  }

  /** How many items the Sentinel watches with this workspace as their home. */
  sentinelWatches(id: string): number {
    return Number(this.db.get<R>('SELECT COUNT(*) AS n FROM sentinel_watches WHERE workspace_id = ?', id)?.n ?? 0);
  }

  byRoot(rootPath: string): Workspace | null {
    const r = this.db.get<R>('SELECT * FROM workspaces WHERE root_path = ?', rootPath);
    return r ? this.map(r) : null;
  }

  get(id: string): Workspace | null {
    const r = this.db.get<R>('SELECT * FROM workspaces WHERE id = ?', id);
    return r ? this.map(r) : null;
  }

  /** Inserts the workspace or bumps its last-opened time. */
  upsert(rootPath: string, name: string, remote: Workspace['remote'] = null): Workspace {
    const existing = this.db.get<R>('SELECT * FROM workspaces WHERE root_path = ?', rootPath);
    const ts = now();
    const remoteJson = remote ? JSON.stringify(remote) : null;
    if (existing) {
      this.db.run('UPDATE workspaces SET last_opened_at = ?, remote_json = ?, removed_at = NULL WHERE id = ?', ts, remoteJson, String(existing.id));
      return this.map({ ...existing, last_opened_at: ts, remote_json: remoteJson });
    }
    const id = randomUUID();
    this.db.run('INSERT INTO workspaces (id, root_path, name, created_at, last_opened_at, remote_json) VALUES (?, ?, ?, ?, ?, ?)', id, rootPath, name, ts, ts, remoteJson);
    return { id, rootPath, name, createdAt: ts, lastOpenedAt: ts, remote };
  }
}

export class SessionRepo {
  constructor(private readonly db: Database) {}

  private map = (r: R): Session => ({
    id: String(r.id),
    workspaceId: String(r.workspace_id),
    agentId: String(r.agent_id) as Session['agentId'],
    title: String(r.title),
    state: String(r.state) as SessionState,
    baseCommit: str(r.base_commit),
    branch: str(r.branch),
    worktreePath: str(r.worktree_path),
    permissionProfile: String(r.permission_profile) as Session['permissionProfile'],
    sandboxState: String(r.sandbox_state) as Session['sandboxState'],
    containment: String(r.containment ?? 'none') as Session['containment'],
    inPlace: Number(r.in_place ?? 0) === 1,
    compareGroup: str(r.compare_group),
    benchRunId: str(r.bench_run_id),
    ...(r.loop_run_id ? { loopRunId: String(r.loop_run_id) } : {}), // PL-22
    ...(r.started_by === 'sentinel' ? { startedBy: 'sentinel' as const } : {}), // CO-17
    agentSessionId: str(r.agent_session_id),
    workItemRef: str(r.work_item_ref),
    createdAt: String(r.created_at),
    endedAt: str(r.ended_at),
    ...this.identity(String(r.id)),
  });

  /** PL-11: the latest `session.identity` event, so no column is needed. Sessions from before PL-11 have none until backfilled. */
  private identity(id: string): { identity?: SessionIdentity } {
    const row = this.db.get<{ payload_json: string }>("SELECT payload_json FROM events WHERE session_id = ? AND type = 'session.identity' ORDER BY seq DESC LIMIT 1", id);
    if (!row) return {};
    const e = JSON.parse(row.payload_json) as SessionEventOf<'session.identity'>;
    return { identity: { shape: e.shape, fill: e.fill, name: e.name } };
  }

  insert(s: Session): void {
    this.db.run(
      `INSERT INTO sessions (id, workspace_id, agent_id, title, state, base_commit, branch, worktree_path, permission_profile,
        sandbox_state, containment, in_place, compare_group, bench_run_id, agent_session_id, work_item_ref, created_at, ended_at, started_by, loop_run_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      s.id, s.workspaceId, s.agentId, s.title, s.state, s.baseCommit, s.branch, s.worktreePath, s.permissionProfile,
      s.sandboxState, s.containment, s.inPlace ? 1 : 0, s.compareGroup, s.benchRunId, s.agentSessionId, s.workItemRef, s.createdAt, s.endedAt, s.startedBy ?? null, s.loopRunId ?? null,
    );
  }

  get(id: string): Session | null {
    const r = this.db.get<R>('SELECT * FROM sessions WHERE id = ?', id);
    return r ? this.map(r) : null;
  }

  /**
   * HI-13: deletes ended (landed or discarded) sessions of one workspace with everything stored for them, except the
   * audit log, which stays append-only. All ended sessions without ids. Returns the ids that were deleted.
   */
  deleteEnded(workspaceId: string, sessionIds?: string[]): string[] {
    const filter = sessionIds ? ` AND id IN (${sessionIds.map(() => '?').join(', ')})` : '';
    const ids = this.db
      .all<R>(`SELECT id FROM sessions WHERE workspace_id = ? AND state IN ('landed', 'discarded')${filter}`, workspaceId, ...(sessionIds ?? []))
      .map((r) => String(r.id));
    if (!ids.length) return [];
    const marks = ids.map(() => '?').join(', ');
    this.db.transaction(() => {
      for (const table of ['review_marks', 'queued_messages', 'permission_requests', 'events', 'turns']) this.db.run(`DELETE FROM ${table} WHERE session_id IN (${marks})`, ...ids);
      this.db.run(`DELETE FROM settings WHERE key IN (${marks})`, ...ids.map((id) => `composer.${id}`));
      // RV-28: their landings stay for blame, without the prompts and approvals that go with the history.
      for (const r of this.db.all<R>(`SELECT landing_id, origins_json FROM landing_blame WHERE session_id IN (${marks})`, ...ids)) {
        const origins = (JSON.parse(String(r.origins_json)) as LandedOrigin[]).map((o) => ({ ...o, prompt: null, approval: null, focusKey: null }));
        this.db.run('UPDATE landing_blame SET origins_json = ? WHERE landing_id = ?', JSON.stringify(origins), String(r.landing_id));
      }
      this.db.run(`DELETE FROM sessions WHERE id IN (${marks})`, ...ids);
    });
    return ids;
  }

  require(id: string): Session {
    const s = this.get(id);
    if (!s) throw new Error(`Unknown session ${id}`);
    return s;
  }

  /** The sessions that have, or had, a worktree in a folder of this name. */
  inWorktreeNamed(name: string): Session[] {
    const like = `%${name.replace(/[\\%_]/g, (c) => `\\${c}`)}`;
    return this.db.all<R>("SELECT * FROM sessions WHERE worktree_path LIKE ? ESCAPE '\\'", like).map(this.map);
  }

  list(workspaceId: string): Session[] {
    return this.db.all<R>('SELECT * FROM sessions WHERE workspace_id = ? ORDER BY created_at DESC', workspaceId).map(this.map);
  }

  inStates(states: SessionState[]): Session[] {
    const marks = states.map(() => '?').join(',');
    return this.db.all<R>(`SELECT * FROM sessions WHERE state IN (${marks}) ORDER BY created_at ASC`, ...states).map(this.map);
  }

  update(id: string, patch: Partial<Pick<Session, 'state' | 'agentId' | 'agentSessionId' | 'endedAt' | 'baseCommit' | 'branch' | 'worktreePath' | 'sandboxState' | 'permissionProfile' | 'title' | 'loopRunId'>>): Session {
    const cols: Record<string, string> = {
      agentId: 'agent_id',
      state: 'state',
      agentSessionId: 'agent_session_id',
      endedAt: 'ended_at',
      baseCommit: 'base_commit',
      branch: 'branch',
      worktreePath: 'worktree_path',
      sandboxState: 'sandbox_state',
      permissionProfile: 'permission_profile',
      title: 'title',
      loopRunId: 'loop_run_id',
    };
    const entries = Object.entries(patch).filter(([k]) => k in cols);
    if (entries.length) {
      this.db.run(
        `UPDATE sessions SET ${entries.map(([k]) => `${cols[k]} = ?`).join(', ')} WHERE id = ?`,
        ...entries.map(([, v]) => (v ?? null) as string | null),
        id,
      );
    }
    return this.require(id);
  }
}

export class TurnRepo {
  constructor(private readonly db: Database) {}

  private map = (r: R): Turn => ({
    id: String(r.id),
    sessionId: String(r.session_id),
    index: Number(r.index),
    startedAt: String(r.started_at),
    endedAt: str(r.ended_at),
    stopReason: str(r.stop_reason),
    startCheckpoint: str(r.start_checkpoint),
    endCheckpoint: str(r.end_checkpoint),
  });

  start(sessionId: string, startCheckpoint: string | null): Turn {
    const index = (this.db.get<{ n: number | null }>('SELECT MAX("index") AS n FROM turns WHERE session_id = ?', sessionId)?.n ?? -1) + 1;
    const t: Turn = { id: randomUUID(), sessionId, index, startedAt: now(), endedAt: null, stopReason: null, startCheckpoint, endCheckpoint: null };
    this.db.run(
      'INSERT INTO turns (id, session_id, "index", started_at, start_checkpoint) VALUES (?, ?, ?, ?, ?)',
      t.id, sessionId, index, t.startedAt, startCheckpoint,
    );
    return t;
  }

  end(id: string, stopReason: string, endCheckpoint: string | null): void {
    this.db.run('UPDATE turns SET ended_at = ?, stop_reason = ?, end_checkpoint = ? WHERE id = ?', now(), stopReason, endCheckpoint, id);
  }

  list(sessionId: string): Turn[] {
    return this.db.all<R>('SELECT * FROM turns WHERE session_id = ? ORDER BY "index"', sessionId).map(this.map);
  }

  byIndex(sessionId: string, index: number): Turn | null {
    const r = this.db.get<R>('SELECT * FROM turns WHERE session_id = ? AND "index" = ?', sessionId, index);
    return r ? this.map(r) : null;
  }

  /** Turns left open when the app closed. */
  closeDangling(sessionId: string, reason: string): void {
    this.db.run('UPDATE turns SET ended_at = ?, stop_reason = ? WHERE session_id = ? AND ended_at IS NULL', now(), reason, sessionId);
  }
}

/** Append-only event store. `seq` is assigned here, unique per session. */
export class EventStore {
  constructor(private readonly db: Database) {}

  append(event: NewSessionEvent, turnId: string | null = null): SessionEvent {
    return this.db.transaction(() => {
      const seq = (this.db.get<{ n: number | null }>('SELECT MAX(seq) AS n FROM events WHERE session_id = ?', event.sessionId)?.n ?? -1) + 1;
      const full = SessionEvent.parse({ ...maskedEvent(event), seq, ts: now() });
      this.db.run(
        'INSERT INTO events (session_id, seq, ts, type, turn_id, payload_json) VALUES (?, ?, ?, ?, ?, ?)',
        full.sessionId, full.seq, full.ts, full.type, turnId, JSON.stringify(full),
      );
      return full;
    });
  }

  list(sessionId: string): SessionEvent[] {
    return this.db
      .all<{ payload_json: string }>('SELECT payload_json FROM events WHERE session_id = ? ORDER BY seq', sessionId)
      .map((r) => JSON.parse(r.payload_json) as SessionEvent);
  }

  /** WA-01: the events after `seq`, in order. */
  listAfter(sessionId: string, seq: number): SessionEvent[] {
    return this.db
      .all<{ payload_json: string }>('SELECT payload_json FROM events WHERE session_id = ? AND seq > ? ORDER BY seq', sessionId, seq)
      .map((r) => JSON.parse(r.payload_json) as SessionEvent);
  }

  /** Only the events of the given types, in order (RV-16 reads its receipts without the rest of the log). */
  listOfTypes(sessionId: string, types: readonly SessionEvent['type'][]): SessionEvent[] {
    if (!types.length) return [];
    return this.db
      .all<{ payload_json: string }>(
        `SELECT payload_json FROM events WHERE session_id = ? AND type IN (${types.map(() => '?').join(', ')}) ORDER BY seq`,
        sessionId,
        ...types,
      )
      .map((r) => JSON.parse(r.payload_json) as SessionEvent);
  }

  /**
   * AP-09: the newest `limit` events of the given types across a workspace's sessions, returned oldest first.
   */
  forWorkspace(workspaceId: string, types: readonly SessionEvent['type'][], limit: number): SessionEvent[] {
    if (!types.length || limit <= 0) return [];
    return this.db
      .all<{ payload_json: string }>(
        `SELECT e.payload_json FROM events e JOIN sessions s ON s.id = e.session_id
         WHERE s.workspace_id = ? AND e.type IN (${types.map(() => '?').join(', ')})
         ORDER BY e.ts DESC, e.seq DESC LIMIT ?`,
        workspaceId,
        ...types,
        limit,
      )
      .map((r) => JSON.parse(r.payload_json) as SessionEvent)
      .reverse();
  }

  /** SR-11: the sessions that have at least one event of the type (the `events_type` index). */
  sessionsWithType(type: SessionEvent['type']): string[] {
    return this.db.all<{ session_id: string }>('SELECT DISTINCT session_id FROM events WHERE type = ?', type).map((r) => String(r.session_id));
  }

  /** WA-16: the newest `limit` events of a session, oldest first (the primary key serves it). */
  tail(sessionId: string, limit: number): SessionEvent[] {
    if (limit <= 0) return [];
    return this.db
      .all<{ payload_json: string }>('SELECT payload_json FROM events WHERE session_id = ? ORDER BY seq DESC LIMIT ?', sessionId, limit)
      .map((r) => JSON.parse(r.payload_json) as SessionEvent)
      .reverse();
  }

  /** WA-16: a workspace's sessions that have events, by the time of their newest event, newest first. */
  latestSessions(workspaceId: string, limit: number): { sessionId: string; lastTs: string }[] {
    return this.db
      .all<{ id: string; ts: string | null }>(
        `SELECT s.id, (SELECT e.ts FROM events e WHERE e.session_id = s.id ORDER BY e.seq DESC LIMIT 1) AS ts
         FROM sessions s WHERE s.workspace_id = ? AND ts IS NOT NULL ORDER BY ts DESC LIMIT ?`,
        workspaceId,
        limit,
      )
      .map((r) => ({ sessionId: String(r.id), lastTs: String(r.ts) }));
  }

  lastSeq(sessionId: string): number {
    return this.db.get<{ n: number | null }>('SELECT MAX(seq) AS n FROM events WHERE session_id = ?', sessionId)?.n ?? -1;
  }
}

export class PermissionRepo {
  constructor(private readonly db: Database) {}

  private map = (r: R): PermissionRequest => ({
    id: String(r.id),
    sessionId: String(r.session_id),
    turnId: str(r.turn_id),
    toolCallId: String(r.tool_call_id),
    title: String(r.title),
    options: JSON.parse(String(r.options_json)) as PermissionOption[],
    decision: r.decision_json ? (JSON.parse(String(r.decision_json)) as PermissionDecision) : null,
    decidedBy: str(r.decided_by),
    decidedAt: str(r.decided_at),
  });

  insert(p: Omit<PermissionRequest, 'decision' | 'decidedBy' | 'decidedAt'>): void {
    this.db.run(
      'INSERT INTO permission_requests (id, session_id, turn_id, tool_call_id, title, options_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      p.id, p.sessionId, p.turnId, p.toolCallId, redactCommand(p.title), JSON.stringify(p.options.map((o) => ({ ...o, name: redactCommand(o.name) }))), now(),
    );
  }

  decide(id: string, decision: PermissionDecision, decidedBy: string): void {
    this.db.run('UPDATE permission_requests SET decision_json = ?, decided_by = ?, decided_at = ? WHERE id = ?', JSON.stringify(decision), decidedBy, now(), id);
  }

  pending(): PermissionRequest[] {
    return this.db.all<R>('SELECT * FROM permission_requests WHERE decision_json IS NULL ORDER BY created_at').map(this.map);
  }

  /** Requests left unanswered when the app closed are recorded as cancelled. */
  cancelDangling(sessionId: string): void {
    this.db.run(
      "UPDATE permission_requests SET decision_json = ?, decided_by = 'system', decided_at = ? WHERE session_id = ? AND decision_json IS NULL",
      JSON.stringify({ outcome: 'cancelled' }), now(), sessionId,
    );
  }
}

export class QueueRepo {
  constructor(private readonly db: Database) {}

  list(sessionId: string): { id: string; content: PromptBlock[] }[] {
    return this.db
      .all<R>('SELECT id, content_json FROM queued_messages WHERE session_id = ? ORDER BY position', sessionId)
      .map((r) => ({ id: String(r.id), content: JSON.parse(String(r.content_json)) as PromptBlock[] }));
  }

  push(sessionId: string, content: PromptBlock[], front = false): string {
    const id = randomUUID();
    const edge = this.db.get<{ lo: number | null; hi: number | null }>('SELECT MIN(position) AS lo, MAX(position) AS hi FROM queued_messages WHERE session_id = ?', sessionId);
    const position = front ? (edge?.lo ?? 0) - 1 : (edge?.hi ?? 0) + 1;
    this.db.run('INSERT INTO queued_messages (id, session_id, position, content_json, created_at) VALUES (?, ?, ?, ?, ?)', id, sessionId, position, JSON.stringify(content), now());
    return id;
  }

  shift(sessionId: string): { id: string; content: PromptBlock[] } | null {
    const first = this.list(sessionId)[0];
    if (!first) return null;
    this.remove(sessionId, first.id);
    return first;
  }

  edit(sessionId: string, id: string, content: PromptBlock[]): boolean {
    return this.db.run('UPDATE queued_messages SET content_json = ? WHERE id = ? AND session_id = ?', JSON.stringify(content), id, sessionId).changes > 0;
  }

  remove(sessionId: string, id: string): boolean {
    return this.db.run('DELETE FROM queued_messages WHERE id = ? AND session_id = ?', id, sessionId).changes > 0;
  }
}

/** RV-15: files the user marked as reviewed, with the fingerprint of the content they were shown. */
export interface ReviewMark {
  path: string;
  fingerprint: string;
  markedAt: string;
}

export class ReviewMarkRepo {
  constructor(private readonly db: Database) {}

  list(sessionId: string): ReviewMark[] {
    return this.db
      .all<R>('SELECT path, fingerprint, marked_at FROM review_marks WHERE session_id = ? ORDER BY path', sessionId)
      .map((r) => ({ path: String(r.path), fingerprint: String(r.fingerprint), markedAt: String(r.marked_at) }));
  }

  set(sessionId: string, path: string, fingerprint: string): void {
    this.db.run(
      'INSERT INTO review_marks (session_id, path, fingerprint, marked_at) VALUES (?, ?, ?, ?) ON CONFLICT(session_id, path) DO UPDATE SET fingerprint = excluded.fingerprint, marked_at = excluded.marked_at',
      sessionId,
      path,
      fingerprint,
      now(),
    );
  }

  remove(sessionId: string, path: string): boolean {
    return this.db.run('DELETE FROM review_marks WHERE session_id = ? AND path = ?', sessionId, path).changes > 0;
  }
}

export class SettingsRepo {
  constructor(private readonly db: Database) {}

  get<T>(key: string, fallback: T): T {
    const r = this.db.get<{ value_json: string }>('SELECT value_json FROM settings WHERE key = ?', key);
    return r ? (JSON.parse(r.value_json) as T) : fallback;
  }

  raw(key: string): unknown {
    const r = this.db.get<{ value_json: string }>('SELECT value_json FROM settings WHERE key = ?', key);
    return r ? JSON.parse(r.value_json) : null;
  }

  set(key: string, value: unknown): void {
    this.db.run(
      'INSERT INTO settings (key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json',
      key, JSON.stringify(value ?? null),
    );
  }

  delete(key: string): void {
    this.db.run('DELETE FROM settings WHERE key = ?', key);
  }
}

export class AuditRepo {
  constructor(private readonly db: Database) {}

  append(e: Omit<AuditEntry, 'id' | 'ts'>): AuditEntry {
    const entry: AuditEntry = { id: randomUUID(), ts: now(), ...e, detail: redactDeep(e.detail) };
    this.db.run(
      'INSERT INTO audit_log (id, ts, workspace_id, session_id, actor, action, detail_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
      entry.id, entry.ts, entry.workspaceId, entry.sessionId, entry.actor, entry.action, JSON.stringify(entry.detail),
    );
    return entry;
  }

  /** HI-07: every entry for a workspace, oldest first. */
  exportAll(workspaceId: string): AuditEntry[] {
    return this.db.all<R>('SELECT * FROM audit_log WHERE workspace_id = ? ORDER BY ts ASC', workspaceId).map((r) => ({
      id: String(r.id),
      ts: String(r.ts),
      workspaceId: str(r.workspace_id),
      sessionId: str(r.session_id),
      actor: String(r.actor),
      action: String(r.action),
      detail: JSON.parse(String(r.detail_json)) as Record<string, unknown>,
    }));
  }

  list(workspaceId: string): AuditEntry[] {
    return this.db.all<R>('SELECT * FROM audit_log WHERE workspace_id = ? ORDER BY ts DESC LIMIT 1000', workspaceId).map((r) => ({
      id: String(r.id),
      ts: String(r.ts),
      workspaceId: str(r.workspace_id),
      sessionId: str(r.session_id),
      actor: String(r.actor),
      action: String(r.action),
      detail: JSON.parse(String(r.detail_json)) as Record<string, unknown>,
    }));
  }

  /** RV-11: the base the session had at `since`, when it has moved onto another commit after that. */
  movedFrom(sessionId: string, since: string): string | null {
    const r = this.db.get<R>("SELECT detail_json FROM audit_log WHERE session_id = ? AND action IN ('session.rebased', 'integration.resolve') AND ts >= ? ORDER BY ts ASC, rowid ASC LIMIT 1", sessionId, since);
    const from = r ? (JSON.parse(String(r.detail_json)) as { from?: unknown }).from : null;
    return typeof from === 'string' ? from : null;
  }

  /** RV-22: the newest entries of a workspace whose action starts with one of `prefixes`, newest first. */
  byActionPrefix(workspaceId: string, prefixes: readonly string[], limit: number): AuditEntry[] {
    if (!prefixes.length) return [];
    const where = prefixes.map(() => "action LIKE ? ESCAPE '\\'").join(' OR ');
    const like = prefixes.map((p) => `${p.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    return this.db.all<R>(`SELECT * FROM audit_log WHERE workspace_id = ? AND (${where}) ORDER BY ts DESC LIMIT ?`, workspaceId, ...like, limit).map((r) => ({
      id: String(r.id),
      ts: String(r.ts),
      workspaceId: str(r.workspace_id),
      sessionId: str(r.session_id),
      actor: String(r.actor),
      action: String(r.action),
      detail: JSON.parse(String(r.detail_json)) as Record<string, unknown>,
    }));
  }

  forSession(sessionId: string, action: string): AuditEntry[] {
    return this.db.all<R>('SELECT * FROM audit_log WHERE session_id = ? AND action = ? ORDER BY ts', sessionId, action).map((r) => ({
      id: String(r.id),
      ts: String(r.ts),
      workspaceId: str(r.workspace_id),
      sessionId: str(r.session_id),
      actor: String(r.actor),
      action: String(r.action),
      detail: JSON.parse(String(r.detail_json)) as Record<string, unknown>,
    }));
  }
}

export class RunRepo {
  constructor(private readonly db: Database) {}

  private mapConfig = (r: R): RunConfig => ({
    id: String(r.id),
    workspaceId: String(r.workspace_id),
    name: String(r.name),
    command: JSON.parse(String(r.command_json)) as string[],
    cwd: String(r.cwd),
    source: String(r.source) as RunConfig['source'],
  });

  configs(workspaceId: string): RunConfig[] {
    return this.db.all<R>('SELECT * FROM run_configs WHERE workspace_id = ? ORDER BY source DESC, name', workspaceId).map(this.mapConfig);
  }

  replaceDetected(workspaceId: string, configs: Omit<RunConfig, 'id' | 'workspaceId' | 'source'>[]): void {
    this.db.transaction(() => {
      // A configuration that is still there keeps its id: the page, the history and a run just started name it by that.
      const key = (c: { name: string; command: string[]; cwd: string }) => JSON.stringify([c.name, c.command, c.cwd]);
      const gone = new Map(this.configs(workspaceId).filter((c) => c.source === 'detected').map((c) => [key(c), c.id]));
      const added = configs.filter((c) => !gone.delete(key(c)));
      for (const id of gone.values()) this.deleteConfig(workspaceId, id);
      for (const c of added) {
        this.db.run(
          "INSERT INTO run_configs (id, workspace_id, name, command_json, cwd, source) VALUES (?, ?, ?, ?, ?, 'detected')",
          randomUUID(), workspaceId, c.name, JSON.stringify(c.command), c.cwd,
        );
      }
    });
  }

  config(workspaceId: string, id: string): RunConfig | null {
    const r = this.db.get<R>('SELECT * FROM run_configs WHERE workspace_id = ? AND id = ?', workspaceId, id);
    return r ? this.mapConfig(r) : null;
  }

  deleteConfig(workspaceId: string, id: string): void {
    this.db.run('DELETE FROM run_configs WHERE workspace_id = ? AND id = ?', workspaceId, id);
  }

  saveUser(c: Omit<RunConfig, 'id' | 'source'> & { id?: string }): RunConfig {
    const id = c.id ?? randomUUID();
    this.db.run(
      `INSERT INTO run_configs (id, workspace_id, name, command_json, cwd, source) VALUES (?, ?, ?, ?, ?, 'user')
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, command_json = excluded.command_json, cwd = excluded.cwd, source = 'user'`,
      id, c.workspaceId, c.name, JSON.stringify(c.command), c.cwd,
    );
    return { ...c, id, source: 'user' };
  }

  record(run: Omit<Run, 'id'>, workspaceId: string | null): Run {
    const id = randomUUID();
    this.db.run(
      'INSERT INTO runs (id, run_config_id, session_id, workspace_id, worktree_path, command_json, started_at, ended_at, exit_code, output, again_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, run.runConfigId, run.sessionId, workspaceId, run.worktreePath, JSON.stringify(redactArgs(run.command)), run.startedAt, run.endedAt, run.exitCode, redactKnownSecrets(run.output.slice(-200_000)),
      run.base || run.envSetId ? JSON.stringify({ base: run.base, envSetId: run.envSetId }) : null,
    );
    return { ...run, id };
  }

  /** CR-15: removes runs of one workspace (only that workspace's, whatever ids are given); all of them without ids. */
  delete(workspaceId: string, runIds?: string[]): number {
    if (!runIds) return Number(this.db.run('DELETE FROM runs WHERE workspace_id = ?', workspaceId).changes);
    return Number(this.db.run(`DELETE FROM runs WHERE workspace_id = ? AND id IN (${runIds.map(() => '?').join(', ')})`, workspaceId, ...runIds).changes);
  }

  history(workspaceId: string): Run[] {
    return this.db.all<R>('SELECT * FROM runs WHERE workspace_id = ? ORDER BY started_at DESC LIMIT 200', workspaceId).map((r) => ({
      id: String(r.id),
      runConfigId: str(r.run_config_id),
      sessionId: str(r.session_id),
      worktreePath: String(r.worktree_path),
      command: JSON.parse(String(r.command_json)) as string[],
      startedAt: String(r.started_at),
      endedAt: str(r.ended_at),
      exitCode: r.exit_code === null ? null : Number(r.exit_code),
      output: String(r.output),
      ...(r.again_json ? (JSON.parse(String(r.again_json)) as Pick<Run, 'base' | 'envSetId'>) : {}),
    }));
  }
}

export interface WorkflowRunRow {
  id: string;
  workspaceId: string;
  workflowId: string;
  yaml: string;
  status: string;
  state: unknown;
  context: unknown;
  createdAt: string;
}

/** Workflow run persistence (M6-T02). State and context are JSON owned by the workflow service. */
export class WorkflowRunRepo {
  constructor(private readonly db: Database) {}

  private map = (r: R): WorkflowRunRow => ({
    id: String(r.id),
    workspaceId: String(r.workspace_id),
    workflowId: String(r.workflow_id),
    yaml: String(r.workflow_yaml),
    status: String(r.status),
    state: JSON.parse(String(r.state_json)),
    context: JSON.parse(String(r.context_json)),
    createdAt: String(r.created_at),
  });

  insert(row: Omit<WorkflowRunRow, 'createdAt'>): WorkflowRunRow {
    const now = new Date().toISOString();
    this.db.run(
      'INSERT INTO workflow_runs (id, workspace_id, workflow_id, workflow_yaml, status, state_json, context_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      row.id, row.workspaceId, row.workflowId, row.yaml, row.status, JSON.stringify(row.state), JSON.stringify(row.context), now, now,
    );
    return { ...row, createdAt: now };
  }

  save(id: string, status: string, state: unknown, context: unknown): void {
    this.db.run('UPDATE workflow_runs SET status = ?, state_json = ?, context_json = ?, updated_at = ? WHERE id = ?', status, JSON.stringify(state), JSON.stringify(context), new Date().toISOString(), id);
  }

  get(id: string): WorkflowRunRow | null {
    const r = this.db.get<R>('SELECT * FROM workflow_runs WHERE id = ?', id);
    return r ? this.map(r) : null;
  }

  list(workspaceId: string): WorkflowRunRow[] {
    return this.db.all<R>('SELECT * FROM workflow_runs WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 100', workspaceId).map(this.map);
  }

  /** HI-13: deletes finished runs (succeeded, failed or cancelled) of one workspace; all of them without ids. */
  deleteFinished(workspaceId: string, runIds?: string[]): number {
    const filter = runIds ? ` AND id IN (${runIds.map(() => '?').join(', ')})` : '';
    return Number(this.db.run(`DELETE FROM workflow_runs WHERE workspace_id = ? AND status IN ('succeeded', 'failed', 'cancelled')${filter}`, workspaceId, ...(runIds ?? [])).changes);
  }

  /** Every session a workflow step ever started. */
  allSessionIds(): string[] {
    const ids: string[] = [];
    for (const r of this.db.all<R>('SELECT state_json FROM workflow_runs')) {
      const state = JSON.parse(String(r.state_json)) as { nodes?: Record<string, { sessionId?: string | null }> } | null;
      for (const n of Object.values(state?.nodes ?? {})) if (n.sessionId) ids.push(n.sessionId);
    }
    return ids;
  }

  inStatuses(statuses: string[]): WorkflowRunRow[] {
    return this.db.all<R>(`SELECT * FROM workflow_runs WHERE status IN (${statuses.map(() => '?').join(', ')})`, ...statuses).map(this.map);
  }
}

/** SM-11: commands typed in terminals, searched together with runs and the commands agents ran. */
/** SM-18: problem snapshots per workspace, scope (a session, or the checkout when null) and command. */
export class ProblemSnapshotRepo {
  static readonly KEEP = 3;
  constructor(private readonly db: Database) {}

  latest(workspaceId: string, sessionId: string | null, commandKey: string): ProblemSnapshot | null {
    const r = this.db.get<R>(
      `SELECT * FROM problem_snapshots WHERE workspace_id = ? AND session_id IS ? AND command_key = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      workspaceId,
      sessionId,
      commandKey,
    );
    if (!r) return null;
    const parsed = ProblemSnapshot.safeParse({
      commandKey: String(r.command_key),
      sessionId: str(r.session_id),
      exitCode: r.exit_code === null ? null : Number(r.exit_code),
      turnCount: r.turn_count === null ? null : Number(r.turn_count),
      cut: Number(r.cut) === 1,
      at: String(r.created_at),
      problems: JSON.parse(String(r.problems_json)) as unknown,
    });
    return parsed.success ? parsed.data : null;
  }

  /** Stores a snapshot and keeps only the newest `KEEP` for that workspace, scope and command. */
  record(s: { workspaceId: string; sessionId: string | null; commandKey: string; exitCode: number | null; turnCount: number | null; cut: boolean; problems: Problem[] }): void {
    this.db.transaction(() => {
      this.db.run(
        'INSERT INTO problem_snapshots (id, workspace_id, session_id, command_key, exit_code, turn_count, cut, problems_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        randomUUID(), s.workspaceId, s.sessionId, s.commandKey, s.exitCode, s.turnCount, s.cut ? 1 : 0, JSON.stringify(s.problems), now(),
      );
      this.db.run(
        `DELETE FROM problem_snapshots WHERE workspace_id = ? AND session_id IS ? AND command_key = ? AND id NOT IN (
           SELECT id FROM problem_snapshots WHERE workspace_id = ? AND session_id IS ? AND command_key = ? ORDER BY created_at DESC, rowid DESC LIMIT ?)`,
        s.workspaceId, s.sessionId, s.commandKey, s.workspaceId, s.sessionId, s.commandKey, ProblemSnapshotRepo.KEEP,
      );
    });
  }

  count(workspaceId: string, sessionId: string | null, commandKey: string): number {
    return Number(this.db.get<R>('SELECT COUNT(*) AS n FROM problem_snapshots WHERE workspace_id = ? AND session_id IS ? AND command_key = ?', workspaceId, sessionId, commandKey)?.n ?? 0);
  }

  deleteForSession(sessionId: string): void {
    this.db.run('DELETE FROM problem_snapshots WHERE session_id = ?', sessionId);
  }
}

export class CommandHistoryRepo {
  constructor(private readonly db: Database) {}

  record(e: { workspaceId: string | null; sessionId: string | null; command: string; cwd: string | null; exitCode: number | null }): void {
    this.db.run(
      'INSERT INTO command_history (id, workspace_id, session_id, command, cwd, exit_code, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      randomUUID(), e.workspaceId, e.sessionId, redactCommand(e.command), e.cwd, e.exitCode, now(),
    );
  }

  /** HI-13: forgets commands typed in terminals: the given ones (by text), or all of them. Per workspace when given. */
  clear(workspaceId?: string, commands?: string[]): number {
    const ws = workspaceId ? ' AND workspace_id = ?' : '';
    const only = commands ? ` AND command IN (${commands.map(() => '?').join(', ')})` : '';
    return Number(this.db.run(`DELETE FROM command_history WHERE 1 = 1${ws}${only}`, ...(workspaceId ? [workspaceId] : []), ...(commands ?? [])).changes);
  }

  search(query: string, workspaceId?: string): HistoryEntry[] {
    const like = `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const ws = workspaceId ? ' AND workspace_id = ?' : '';
    const args = workspaceId ? [like, workspaceId] : [like];
    const typed = this.db
      .all<R>(`SELECT * FROM command_history WHERE command LIKE ? ESCAPE '\\'${ws} ORDER BY created_at DESC LIMIT 200`, ...args)
      .map((r): HistoryEntry => ({ command: String(r.command), cwd: str(r.cwd), source: 'terminal', sessionId: str(r.session_id), exitCode: r.exit_code === null ? null : Number(r.exit_code), at: String(r.created_at) }));
    // Runs store an argument array and tool calls JSON, so those two are filtered after reading the latest rows.
    const runs = this.db
      .all<R>(`SELECT * FROM runs${workspaceId ? ' WHERE workspace_id = ?' : ''} ORDER BY started_at DESC LIMIT 500`, ...(workspaceId ? [workspaceId] : []))
      .map((r): HistoryEntry => ({
        command: (JSON.parse(String(r.command_json)) as string[]).join(' '),
        cwd: str(r.worktree_path),
        source: 'run',
        sessionId: str(r.session_id),
        exitCode: r.exit_code === null ? null : Number(r.exit_code),
        at: String(r.started_at),
      }));
    // Commands agents ran show up as execute tool calls in the session events.
    const agentRows = this.db.all<R>(
      `SELECT e.session_id, e.ts, e.payload_json FROM events e JOIN sessions s ON s.id = e.session_id
       WHERE e.type = 'tool.call' AND e.payload_json LIKE '%"kind":"execute"%'${workspaceId ? ' AND s.workspace_id = ?' : ''}
       ORDER BY e.ts DESC LIMIT 500`,
      ...(workspaceId ? [workspaceId] : []),
    );
    const agent = agentRows.map((r): HistoryEntry => {
      const p = JSON.parse(String(r.payload_json)) as { title?: string };
      return { command: String(p.title ?? '').replace(/^Run /, ''), cwd: null, source: 'agent', sessionId: str(r.session_id), exitCode: null, at: String(r.ts) };
    });
    const seen = new Set<string>();
    return [...typed, ...runs, ...agent]
      .filter((e) => e.command.toLowerCase().includes(query.toLowerCase()))
      .sort((a, b) => b.at.localeCompare(a.at))
      .filter((e) => {
        const key = `${e.source}:${e.command}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 200);
  }
}

/** RV-28: what each landing landed, for blame after landing. Never written into the repository. */
export class LandingBlameRepo {
  constructor(private readonly db: Database) {}

  private map = (r: R): LandingRecord => ({
    landingId: String(r.landing_id),
    workspaceId: String(r.workspace_id),
    sessionId: String(r.session_id),
    sessionTitle: String(r.session_title),
    agentId: String(r.agent_id),
    mode: r.mode === 'commit' ? 'commit' : 'apply',
    commit: str(r.commit_sha),
    commits: JSON.parse(String(r.commits_json)) as string[],
    patchId: str(r.patch_id),
    landedAt: String(r.landed_at),
    hunks: JSON.parse(String(r.hunks_json)) as LandingRecord['hunks'],
    origins: JSON.parse(String(r.origins_json)) as LandingRecord['origins'],
    truncated: Number(r.truncated) === 1,
  });

  insert(l: LandingRecord): void {
    this.db.run(
      `INSERT OR REPLACE INTO landing_blame (landing_id, workspace_id, session_id, session_title, agent_id, mode, commit_sha, commits_json, patch_id, landed_at, hunks_json, origins_json, truncated)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      l.landingId,
      l.workspaceId,
      l.sessionId,
      l.sessionTitle,
      l.agentId,
      l.mode,
      l.commit,
      JSON.stringify(l.commits),
      l.patchId,
      l.landedAt,
      JSON.stringify(l.hunks),
      JSON.stringify(l.origins),
      l.truncated ? 1 : 0,
    );
  }

  forWorkspace(workspaceId: string): LandingRecord[] {
    return this.db.all<R>('SELECT * FROM landing_blame WHERE workspace_id = ? ORDER BY landed_at DESC', workspaceId).map(this.map);
  }
}

export class Repositories {
  readonly workspaces: WorkspaceRepo;
  readonly sessions: SessionRepo;
  readonly turns: TurnRepo;
  readonly events: EventStore;
  readonly permissions: PermissionRepo;
  readonly queue: QueueRepo;
  readonly reviewMarks: ReviewMarkRepo;
  readonly settings: SettingsRepo;
  readonly audit: AuditRepo;
  readonly runs: RunRepo;
  readonly workflowRuns: WorkflowRunRepo;
  readonly history: CommandHistoryRepo;
  readonly problems: ProblemSnapshotRepo;
  readonly landingBlame: LandingBlameRepo;

  constructor(readonly db: Database) {
    this.workspaces = new WorkspaceRepo(db);
    this.sessions = new SessionRepo(db);
    this.turns = new TurnRepo(db);
    this.events = new EventStore(db);
    this.permissions = new PermissionRepo(db);
    this.queue = new QueueRepo(db);
    this.reviewMarks = new ReviewMarkRepo(db);
    this.settings = new SettingsRepo(db);
    this.audit = new AuditRepo(db);
    this.history = new CommandHistoryRepo(db);
    this.problems = new ProblemSnapshotRepo(db);
    this.landingBlame = new LandingBlameRepo(db);
    this.runs = new RunRepo(db);
    this.workflowRuns = new WorkflowRunRepo(db);
  }
}

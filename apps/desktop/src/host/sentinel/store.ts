import { randomUUID } from 'node:crypto';
import { SENTINEL_LIMITS, SentinelActivity, SentinelItem, type SentinelActivityPage, type SentinelActivityType, type SentinelChange, type SentinelPull } from '@ade/contracts';
import type { SentinelCursor } from '@ade/session-core';
import type { Database } from '../db.ts';

/** What ADE keeps about a watched item between looks and between runs. */
export interface WatchState {
  cursor: SentinelCursor | null;
  /** Shortcut: the story's `updated_at` at the last look. */
  updatedAt: string | null;
  /** GitHub: what a comment is added to. */
  subjectId: string | null;
  pull: SentinelPull | null;
  failing: { name: string; url: string | null }[];
  lastPollAt: string | null;
  lastChangeAt: string | null;
  problem: string | null;
  /** Changes on their way to the session. They stay until it has them, so quitting in between loses nothing. */
  pending: SentinelChange[];
  /** Changes that wait for the user. */
  held: SentinelChange[];
  /** Signed comments not posted yet, and how often that was tried. */
  outbox: { text: string; cli: string; tries: number }[];
  /** When the Sentinel sent something to the session by itself, in the last hour. */
  sent: string[];
  /** Stop was pressed; the row stays until its session has ended. */
  stopping: { waits: 'changes' | 'interrupted' | null } | null;
}

export interface WatchRow {
  id: string;
  workspaceId: string;
  sessionId: string | null;
  item: SentinelItem;
  state: WatchState;
  createdAt: string;
}

const EMPTY: WatchState = { cursor: null, updatedAt: null, subjectId: null, pull: null, failing: [], lastPollAt: null, lastChangeAt: null, problem: null, pending: [], held: [], outbox: [], sent: [], stopping: null };
const DAY = 86_400_000;

type R = Record<string, string | number | null>;

/** CO-17: the watched items and the activity log in SQLite. */
export class SentinelStore {
  constructor(private readonly db: Database) {}

  private map = (r: R): WatchRow | null => {
    try {
      const item = SentinelItem.safeParse(JSON.parse(String(r.item_json)));
      if (!item.success) return null;
      return {
        id: String(r.id),
        workspaceId: String(r.workspace_id),
        sessionId: r.session_id === null ? null : String(r.session_id),
        item: item.data,
        state: { ...EMPTY, ...(JSON.parse(String(r.state_json)) as Partial<WatchState>) },
        createdAt: String(r.created_at),
      };
    } catch {
      return null;
    }
  };

  private one(sql: string, value: string): WatchRow | null {
    const r = this.db.get<R>(sql, value);
    return r ? this.map(r) : null;
  }

  list(): WatchRow[] {
    return this.db
      .all<R>('SELECT * FROM sentinel_watches ORDER BY created_at DESC, id')
      .map(this.map)
      .filter((r): r is WatchRow => !!r);
  }

  get(id: string): WatchRow | null {
    return this.one('SELECT * FROM sentinel_watches WHERE id = ?', id);
  }

  byUrl(url: string): WatchRow | null {
    return this.one('SELECT * FROM sentinel_watches WHERE url = ?', url);
  }

  bySession(sessionId: string): WatchRow | null {
    return this.one('SELECT * FROM sentinel_watches WHERE session_id = ?', sessionId);
  }

  add(item: SentinelItem, workspaceId: string): WatchRow {
    const row: WatchRow = { id: randomUUID(), workspaceId, sessionId: null, item, state: { ...EMPTY }, createdAt: new Date().toISOString() };
    this.db.run(
      'INSERT INTO sentinel_watches (id, url, workspace_id, session_id, item_json, state_json, created_at) VALUES (?, ?, ?, NULL, ?, ?, ?)',
      row.id, item.url, workspaceId, JSON.stringify(item), JSON.stringify(row.state), row.createdAt,
    );
    return row;
  }

  /** Writes a row back. A row that was switched off in the meantime stays gone. */
  save(row: WatchRow): void {
    this.db.run(
      'UPDATE sentinel_watches SET workspace_id = ?, session_id = ?, item_json = ?, state_json = ? WHERE id = ?',
      row.workspaceId, row.sessionId, JSON.stringify(row.item), JSON.stringify(row.state), row.id,
    );
  }

  remove(id: string): void {
    this.db.run('DELETE FROM sentinel_watches WHERE id = ?', id);
  }

  log(entry: Omit<SentinelActivity, 'id' | 'at'>, at = new Date().toISOString()): void {
    this.db.run('INSERT INTO sentinel_activity (at, type, entry_json) VALUES (?, ?, ?)', at, entry.type, JSON.stringify(entry));
  }

  private since = (now: number) => new Date(now - SENTINEL_LIMITS.activityDays * DAY).toISOString();

  /** Deletes what is older than 30 days. */
  prune(now = Date.now()): void {
    this.db.run('DELETE FROM sentinel_activity WHERE at < ?', this.since(now));
  }

  activity(types: readonly SentinelActivityType[], before: number | null, limit: number, now = Date.now()): SentinelActivityPage {
    const where = ['at >= ?', ...(before ? ['id < ?'] : []), ...(types.length ? [`type IN (${types.map(() => '?').join(', ')})`] : [])];
    const rows = this.db.all<R>(`SELECT * FROM sentinel_activity WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`, this.since(now), ...(before ? [before] : []), ...types, limit + 1);
    const entries = rows.slice(0, limit).flatMap((r) => {
      const e = SentinelActivity.safeParse({ ...(JSON.parse(String(r.entry_json)) as object), id: Number(r.id), at: String(r.at) });
      return e.success ? [e.data] : [];
    });
    return { entries, more: rows.length > limit };
  }
}

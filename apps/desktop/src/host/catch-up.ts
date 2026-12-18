import { GIVEN_TITLE_SQL } from './session-names.ts';
import { realpathSync } from 'node:fs';
import { type CatchUpItem, type SessionEvent, SessionState } from '@ade/contracts';
import { CATCH_UP_CONTEXT_EVENTS, CATCH_UP_EVENTS, catchUpDigest, catchUpRank, shownLines } from '@ade/session-core';
import type { Database } from './db.ts';

interface Row {
  id: string;
  title: string;
  agent_id: string;
  state: string;
  worktree_path: string | null;
  seen_seq: number | null;
  seen_at: string | null;
  last_seq: number | null;
}

/** The reading position of a session with no row: everything it has done is news until the user looks at it. */
export const NEVER_SEEN = -1;

const NEWS_TYPES = CATCH_UP_EVENTS.map(() => '?').join(', ');
const CONTEXT_TYPES = CATCH_UP_CONTEXT_EVENTS.map(() => '?').join(', ');

function rootsOf(worktree: string | null): string[] {
  if (!worktree) return [];
  const roots = [worktree];
  try {
    const real = realpathSync(worktree);
    if (real !== worktree) roots.push(real);
  } catch {
    // a removed worktree: reported relative paths still count
  }
  return roots;
}

/**
 * PL-07: one reading position per session (`session_seen`) and the digest of what happened after it. Reads only
 * the event types the digest needs after the position (never chunks or command output), so it stays fast on long
 * sessions and while a turn runs. Read-only apart from the reading position.
 */
export class CatchUpService {
  constructor(private readonly db: Database) {}

  /** The session's reading position, or null when it has none. */
  position(sessionId: string): { seq: number; seenAt: string } | null {
    const r = this.db.get<{ seq: number; seen_at: string }>('SELECT seq, seen_at FROM session_seen WHERE session_id = ?', sessionId);
    return r ? { seq: Number(r.seq), seenAt: String(r.seen_at) } : null;
  }

  /** Live sessions of the workspace with news, most pressing first, then newest. */
  list(workspaceId: string): CatchUpItem[] {
    const rows = this.db.all<Row>(
      `SELECT s.id, ${GIVEN_TITLE_SQL.replaceAll('sessions.', 's.')} AS title, s.agent_id, s.state, s.worktree_path, ss.seq AS seen_seq, ss.seen_at,
         (SELECT MAX(e.seq) FROM events e WHERE e.session_id = s.id) AS last_seq
       FROM sessions s LEFT JOIN session_seen ss ON ss.session_id = s.id
       WHERE s.workspace_id = ? AND s.state NOT IN ('landed', 'discarded') AND s.bench_run_id IS NULL`, // HI-16: bench attempts stay out of Catch up
      workspaceId,
    );
    const items: CatchUpItem[] = [];
    for (const r of rows) {
      const seen = r.seen_seq === null ? NEVER_SEEN : Number(r.seen_seq);
      const last = r.last_seq === null ? NEVER_SEEN : Number(r.last_seq);
      if (last <= seen) continue;
      const events = this.db
        .all<{ payload_json: string }>(
          `SELECT payload_json FROM events WHERE session_id = ? AND ((seq > ? AND type IN (${NEWS_TYPES})) OR type IN (${CONTEXT_TYPES})) ORDER BY seq`,
          r.id,
          seen,
          ...CATCH_UP_EVENTS,
          ...CATCH_UP_CONTEXT_EVENTS,
        )
        .map((e) => JSON.parse(e.payload_json) as SessionEvent);
      const d = catchUpDigest(events, seen, rootsOf(r.worktree_path));
      if (!d.news || !d.lastAt) continue;
      const shown = shownLines(d);
      const state = SessionState.safeParse(r.state);
      items.push({
        sessionId: String(r.id),
        title: String(r.title),
        agentId: String(r.agent_id),
        state: state.success ? state.data : 'ready',
        seenAt: r.seen_at === null ? null : String(r.seen_at),
        fromSeq: d.fromSeq,
        toSeq: d.toSeq,
        lastSeq: last,
        rank: catchUpRank(d),
        lines: shown.lines,
        more: shown.more,
        agentSaid: d.agentSaid,
        lastAt: d.lastAt,
      });
    }
    return items.sort((a, b) => a.rank - b.rank || b.lastAt.localeCompare(a.lastAt)).slice(0, 200);
  }

  /** Moves the reading position to `seq` (default: the newest event). It never moves backwards. */
  seen(sessionId: string, seq?: number): void {
    const target = seq ?? this.db.get<{ n: number | null }>('SELECT MAX(seq) AS n FROM events WHERE session_id = ?', sessionId)?.n ?? null;
    if (target === null || target === undefined) return;
    if (!this.db.get('SELECT 1 AS x FROM sessions WHERE id = ?', sessionId)) return;
    this.db.run(
      `INSERT INTO session_seen (session_id, seq, seen_at) VALUES (?, ?, ?)
       ON CONFLICT(session_id) DO UPDATE SET seq = MAX(seq, excluded.seq), seen_at = CASE WHEN excluded.seq >= seq THEN excluded.seen_at ELSE seen_at END`,
      sessionId,
      Number(target),
      new Date().toISOString(),
    );
  }

  /** Marks every live session of the workspace as seen up to its newest event. */
  seenAll(workspaceId: string): void {
    const ids = this.db.all<{ id: string }>("SELECT id FROM sessions WHERE workspace_id = ? AND state NOT IN ('landed', 'discarded') AND bench_run_id IS NULL", workspaceId);
    this.db.transaction(() => {
      for (const r of ids) this.seen(String(r.id));
    });
  }
}

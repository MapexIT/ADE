import { GIVEN_TITLE_SQL } from './session-names.ts';
import { SCORE_MAX_SESSIONS, type Scorecard, type ScorePeriod, type SessionEvent, type Turn } from '@ade/contracts';
import { buildScorecard, SCORECARD_EVENTS, sessionFacts, type ScoreInput } from '@ade/session-core';
import type { Database } from './db.ts';

const DAY_MS = 86_400_000;
/** SQLite allows 999 bound parameters in older builds; stay well below it. */
const CHUNK = 400;

interface SessionRow {
  id: string;
  agent_id: string;
  title: string;
  state: string;
  worktree_path: string | null;
  compare_group: string | null;
  created_at: string;
}

const chunks = <T>(list: readonly T[]): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += CHUNK) out.push(list.slice(i, i + CHUNK));
  return out;
};
const marks = (n: number) => Array.from({ length: n }, () => '?').join(', ');

/**
 * HI-14: the scorecard of one workspace. Read-only: a few indexed queries over sessions, turns, the events the
 * scorecard needs (never chunks or command output) and `turn.undone` audit rows, folded by the pure
 * `buildScorecard`. The result is cached until anything new is stored or a session is deleted (HI-13).
 */
export class ScorecardService {
  private readonly cache = new Map<string, { stamp: string; card: Scorecard }>();

  constructor(
    private readonly db: Database,
    private readonly workspaceRoot: (workspaceId: string) => string | null,
    private readonly now: () => number = () => Date.now(),
  ) {}

  get(workspaceId: string, days: ScorePeriod): Scorecard {
    // The period's start moves with the clock, a minute at a time.
    const since = days == null ? '' : new Date(Math.floor((this.now() - days * DAY_MS) / 60_000) * 60_000).toISOString();
    const stamp = this.stamp(workspaceId, since);
    const key = `${workspaceId}\u0000${days ?? 'all'}`;
    const hit = this.cache.get(key);
    if (hit && hit.stamp === stamp) return hit.card;
    const card = this.compute(workspaceId, days, since);
    this.cache.set(key, { stamp, card });
    return card;
  }

  /** Changes whenever an event, a session, a turn or an audit row is added or a session is deleted. */
  private stamp(workspaceId: string, since: string): string {
    const r = this.db.get<{ e: number | null; s: number; t: number | null; a: number | null; st: string | null }>(
      `SELECT (SELECT MAX(rowid) FROM events) AS e,
              (SELECT COUNT(*) FROM sessions WHERE workspace_id = ?) AS s,
              (SELECT MAX(rowid) FROM turns) AS t,
              (SELECT MAX(rowid) FROM audit_log) AS a,
              (SELECT group_concat(state) FROM (SELECT state FROM sessions WHERE workspace_id = ? ORDER BY id)) AS st`,
      workspaceId,
      workspaceId,
    );
    return `${since}|${r?.e ?? 0}|${r?.s ?? 0}|${r?.t ?? 0}|${r?.a ?? 0}|${r?.st ?? ''}`;
  }

  private compute(workspaceId: string, days: ScorePeriod, since: string): Scorecard {
    const rows = this.db.all<SessionRow>(
      `SELECT id, agent_id, ${GIVEN_TITLE_SQL} AS title, state, worktree_path, compare_group, created_at FROM sessions
       WHERE workspace_id = ? AND created_at >= ? AND bench_run_id IS NULL ORDER BY created_at DESC LIMIT ?`, // HI-16: bench attempts are not counted
      workspaceId,
      since,
      SCORE_MAX_SESSIONS + 1,
    );
    const truncated = rows.length > SCORE_MAX_SESSIONS;
    const sessions = rows.slice(0, SCORE_MAX_SESSIONS);
    const ids = sessions.map((s) => s.id);
    const events = new Map<string, SessionEvent[]>();
    const turns = new Map<string, Pick<Turn, 'startedAt' | 'endedAt'>[]>();
    const undone = new Map<string, number>();
    for (const part of chunks(ids)) {
      for (const r of this.db.all<{ session_id: string; payload_json: string }>(
        `SELECT session_id, payload_json FROM events WHERE type IN (${marks(SCORECARD_EVENTS.length)}) AND session_id IN (${marks(part.length)})
         ORDER BY session_id, seq`,
        ...SCORECARD_EVENTS,
        ...part,
      )) {
        const list = events.get(r.session_id) ?? [];
        list.push(JSON.parse(r.payload_json) as SessionEvent);
        events.set(r.session_id, list);
      }
      for (const r of this.db.all<{ session_id: string; started_at: string; ended_at: string | null }>(
        `SELECT session_id, started_at, ended_at FROM turns WHERE session_id IN (${marks(part.length)})`,
        ...part,
      )) {
        const list = turns.get(r.session_id) ?? [];
        list.push({ startedAt: r.started_at, endedAt: r.ended_at });
        turns.set(r.session_id, list);
      }
      for (const r of this.db.all<{ session_id: string; n: number }>(
        `SELECT session_id, COUNT(*) AS n FROM audit_log WHERE action = 'turn.undone' AND session_id IN (${marks(part.length)}) GROUP BY session_id`,
        ...part,
      )) {
        undone.set(r.session_id, Number(r.n));
      }
    }
    const root = this.workspaceRoot(workspaceId);
    const facts = sessions.map((s) => {
      const input: ScoreInput = {
        session: {
          id: s.id,
          agentId: s.agent_id as ScoreInput['session']['agentId'],
          title: s.title,
          state: s.state as ScoreInput['session']['state'],
          worktreePath: s.worktree_path,
          compareGroup: s.compare_group,
          createdAt: s.created_at,
        },
        turns: turns.get(s.id) ?? [],
        events: events.get(s.id) ?? [],
        undone: undone.get(s.id) ?? 0,
        workspaceRoot: root,
      };
      return sessionFacts(input);
    });
    return buildScorecard(facts, { days, truncated });
  }
}

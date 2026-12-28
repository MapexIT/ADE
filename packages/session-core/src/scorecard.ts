import {
  AgentId,
  SCORE_AREAS,
  SCORE_FEW,
  SCORE_OTHER_AREA,
  SCORE_TOP_AREA,
  type ScoreCell,
  type ScoreCompareRun,
  type Scorecard,
  type ScoreOutcome,
  type ScorePeriod,
  type ScoreRow,
  type ScoreSession,
  type Session,
  type SessionEvent,
  type Turn,
} from '@ade/contracts';
import { foldCorrections } from './lessons.ts';
import { claimVerdict, isOpenVerdict, receiptsFrom, repoPath } from './receipt.ts';
import { usageTotals, usageTurns } from './usage.ts';

/**
 * HI-14 Scorecard. Pure and agent-neutral: folds stored session events, turns and undo counts into per-agent
 * outcomes, a matrix of agents against parts of the repository, compare runs and the sessions that needed the
 * most steering. Nothing here ranks agents; every number keeps the sessions behind it.
 */

/** The event types the scorecard reads. Chunks and command output are never needed. */
export const SCORECARD_EVENTS = [
  'agent.features',
  'user.message',
  'turn.ended',
  'tool.call',
  'permission.requested',
  'permission.decided',
  'loop.detected',
  'receipt.issued',
  'receipt.checked',
  'session.landed',
  'session.discarded',
  'notice',
] as const satisfies readonly SessionEvent['type'][];

/** Top folders whose next level is the meaningful part (monorepo layouts). */
const TWO_LEVEL = new Set(['apps', 'packages']);

export interface ScoreInput {
  session: Pick<Session, 'id' | 'agentId' | 'title' | 'state' | 'worktreePath' | 'compareGroup' | 'createdAt'>;
  turns: readonly Pick<Turn, 'startedAt' | 'endedAt'>[];
  /** The session's events of `SCORECARD_EVENTS` types, in order. Other events are ignored. */
  events: readonly SessionEvent[];
  /** Turns the user undid (audit `turn.undone`). */
  undone: number;
  /** The repository root, for agents that report absolute paths. In-place sessions work there. */
  workspaceRoot: string | null;
}

/** One session's facts with its areas still unbucketed (real folder names). */
export type SessionFacts = ScoreSession;

/** The part of the repository a repository-relative path belongs to: its top folder, two levels under apps/ and packages/. */
export function areaOf(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/').filter((p) => p && p !== '.');
  if (parts.length <= 1) return SCORE_TOP_AREA;
  if (TWO_LEVEL.has(parts[0]!) && parts.length >= 3) return `${parts[0]}/${parts[1]}`;
  return parts[0]!;
}

const outcomeOf = (state: string): ScoreOutcome => (state === 'landed' ? 'landed' : state === 'discarded' ? 'discarded' : 'open');
const AUTOMATIC = /^(profile|rule):/;
const EDIT_KINDS = new Set(['edit', 'delete', 'move']);

export function sessionFacts(input: ScoreInput): SessionFacts {
  const { session, events } = input;
  let asked = 0;
  // The cost an agent reports is a running total, so each turn's own share is summed, as the usage page does.
  const { cost } = usageTotals(usageTurns({ id: session.id, agentId: session.agentId, events: events.filter((e) => e.type === 'agent.features' || e.type === 'turn.ended') }));
  const requests = new Set<string>();
  const automatic = new Set<string>();
  const loopKeys = new Set<string>();
  let landedFiles: string[] | null = null;
  const edited: string[] = [];
  for (const e of events) {
    switch (e.type) {
      case 'permission.requested':
        requests.add(e.requestId);
        break;
      case 'permission.decided':
        if (AUTOMATIC.test(e.decidedBy)) automatic.add(e.requestId);
        break;
      case 'loop.detected':
        // A loop that reaches "severe" after "warning" is one loop.
        loopKeys.add(`${e.turnId}\u0000${e.pattern}\u0000${e.subject}`);
        break;
      case 'session.landed':
        landedFiles = e.files;
        break;
      case 'tool.call':
        if (EDIT_KINDS.has(e.kind)) edited.push(...e.locations);
        break;
      default:
        break;
    }
  }
  for (const id of requests) if (!automatic.has(id)) asked++;
  const loops = loopKeys.size;

  const receipts = receiptsFrom(events);
  let claims = 0;
  let unsupported = 0;
  for (const r of receipts) {
    for (const claim of r.claims) {
      claims++;
      if (isOpenVerdict(claimVerdict(receipts, r, claim))) unsupported++;
    }
  }

  const roots = [session.worktreePath, input.workspaceRoot].filter((r): r is string => !!r);
  const files = landedFiles && landedFiles.length ? landedFiles : edited;
  const areas = new Set<string>();
  for (const f of files) {
    const rel = repoPath(f, roots);
    if (rel) areas.add(areaOf(rel));
  }

  let workingMs = 0;
  for (const t of input.turns) {
    if (!t.endedAt) continue;
    const ms = Date.parse(t.endedAt) - Date.parse(t.startedAt);
    if (Number.isFinite(ms) && ms > 0) workingMs += ms;
  }

  return {
    id: session.id,
    title: session.title,
    agentId: session.agentId,
    createdAt: session.createdAt,
    outcome: outcomeOf(session.state),
    compareGroup: session.compareGroup,
    turns: input.turns.length,
    corrections: foldCorrections(events, () => null).length,
    undone: input.undone,
    asked,
    claims,
    unsupported,
    loops,
    workingMs,
    costUsd: cost,
    areas: [...areas].sort().slice(0, 20),
  };
}

export function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

const mean = (values: readonly number[]): number | null => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);

/** A fixed, neutral order: the agents ADE knows in their usual order, then any others by id. Never by score. */
export function agentOrder(a: string, b: string): number {
  const known = AgentId.options as readonly string[];
  const ia = known.indexOf(a);
  const ib = known.indexOf(b);
  if (ia !== ib) return (ia < 0 ? known.length : ia) - (ib < 0 ? known.length : ib);
  return a.localeCompare(b);
}

const isEnded = (f: Pick<SessionFacts, 'outcome'>) => f.outcome !== 'open';

export function scoreRow(agentId: string, facts: readonly SessionFacts[]): ScoreRow {
  const ended = facts.filter(isEnded);
  const landed = ended.filter((f) => f.outcome === 'landed');
  const turns = sum(facts.map((f) => f.turns));
  const costs = facts.flatMap((f) => (f.costUsd == null ? [] : [f.costUsd]));
  return {
    agentId,
    sessions: facts.length,
    landed: { n: landed.length, of: ended.length },
    few: ended.length < SCORE_FEW,
    turnsMedian: median(landed.map((f) => f.turns)),
    corrections: mean(facts.map((f) => f.corrections)),
    undone: sum(facts.map((f) => f.undone)),
    askedPerTurn: turns ? sum(facts.map((f) => f.asked)) / turns : null,
    unsupported: { n: sum(facts.map((f) => f.unsupported)), of: sum(facts.map((f) => f.claims)) },
    loops: sum(facts.map((f) => f.loops)),
    workingMsMedian: median(ended.filter((f) => f.turns > 0).map((f) => f.workingMs)),
    costUsdMean: mean(costs),
    costSessions: costs.length,
  };
}

/** Keeps the busiest areas by name (most sessions first, then by name) and folds the rest into "Other". */
export function bucketAreas(facts: readonly Pick<SessionFacts, 'areas'>[], limit = SCORE_AREAS): { areas: string[]; bucket: (area: string) => string } {
  const counts = new Map<string, number>();
  for (const f of facts) for (const a of f.areas) counts.set(a, (counts.get(a) ?? 0) + 1);
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([a]) => a);
  if (ranked.length <= limit) return { areas: ranked, bucket: (a) => a };
  const named = new Set(ranked.slice(0, limit));
  return { areas: [...ranked.slice(0, limit), SCORE_OTHER_AREA], bucket: (a) => (named.has(a) ? a : SCORE_OTHER_AREA) };
}

/** PL-03 compare runs among the facts: groups of two or more sessions, and whose result was landed. */
export function compareRuns(facts: readonly SessionFacts[]): ScoreCompareRun[] {
  const groups = new Map<string, SessionFacts[]>();
  for (const f of facts) {
    if (!f.compareGroup) continue;
    const list = groups.get(f.compareGroup) ?? [];
    list.push(f);
    groups.set(f.compareGroup, list);
  }
  const runs: ScoreCompareRun[] = [];
  for (const [group, list] of groups) {
    if (list.length < 2) continue;
    const sorted = [...list].sort((a, b) => agentOrder(a.agentId, b.agentId) || a.createdAt.localeCompare(b.createdAt));
    const landedBy = [...new Set(sorted.filter((f) => f.outcome === 'landed').map((f) => f.agentId))];
    runs.push({
      group,
      sessionIds: sorted.map((f) => f.id).slice(0, 10),
      landedBy: landedBy.slice(0, 10),
      open: !landedBy.length && sorted.some((f) => !isEnded(f)),
    });
  }
  const newest = (r: ScoreCompareRun) => facts.find((f) => f.id === r.sessionIds[0])?.createdAt ?? '';
  return runs.sort((a, b) => newest(b).localeCompare(newest(a)));
}

/** The sessions that needed the most steering (corrections plus undone turns), at most five. */
export function steeringList(facts: readonly SessionFacts[], limit = 5): string[] {
  return facts
    .filter((f) => f.corrections + f.undone > 0)
    .sort((a, b) => b.corrections + b.undone - (a.corrections + a.undone) || b.undone - a.undone || b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit)
    .map((f) => f.id);
}

export function buildScorecard(facts: readonly SessionFacts[], opts: { days: ScorePeriod; truncated?: boolean }): Scorecard {
  const { areas, bucket } = bucketAreas(facts);
  const sessions = facts
    .map((f) => ({ ...f, areas: [...new Set(f.areas.map(bucket))].sort((a, b) => areas.indexOf(a) - areas.indexOf(b)) }))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  const byAgent = new Map<string, SessionFacts[]>();
  for (const f of sessions) byAgent.set(f.agentId, [...(byAgent.get(f.agentId) ?? []), f]);
  const agents = [...byAgent.keys()].sort(agentOrder).slice(0, 20);

  const cells: ScoreCell[] = [];
  for (const agentId of agents) {
    const mine = byAgent.get(agentId)!;
    for (const area of areas) {
      const inArea = mine.filter((f) => f.areas.includes(area));
      if (!inArea.length) continue;
      const ended = inArea.filter(isEnded);
      cells.push({
        agentId,
        area,
        landed: { n: ended.filter((f) => f.outcome === 'landed').length, of: ended.length },
        sessionIds: inArea.map((f) => f.id),
      });
    }
  }

  return {
    days: opts.days,
    truncated: opts.truncated ?? false,
    rows: agents.map((a) => scoreRow(a, byAgent.get(a)!)),
    areas,
    cells,
    compare: compareRuns(sessions),
    steering: steeringList(sessions),
    sessions,
  };
}

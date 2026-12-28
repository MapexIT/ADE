import type { SessionEvent } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import {
  agentOrder,
  areaOf,
  bucketAreas,
  buildScorecard,
  compareRuns,
  median,
  sessionFacts,
  steeringList,
  type ScoreInput,
  type SessionFacts,
} from '../src/scorecard.ts';

let seq = 0;
const ev = (sessionId: string, body: Record<string, unknown>): SessionEvent =>
  ({ sessionId, seq: ++seq, ts: '2026-11-01T10:00:00.000Z', ...body }) as SessionEvent;

function input(over: Partial<ScoreInput['session']> = {}, rest: Partial<Omit<ScoreInput, 'session'>> = {}): ScoreInput {
  return {
    session: {
      id: over.id ?? 's1',
      agentId: over.agentId ?? 'codex',
      title: over.title ?? 'A session',
      state: over.state ?? 'ready',
      worktreePath: over.worktreePath ?? '/home/me/.ade/wt/s1',
      compareGroup: over.compareGroup ?? null,
      createdAt: over.createdAt ?? '2026-11-01T09:00:00.000Z',
    },
    turns: rest.turns ?? [],
    events: rest.events ?? [],
    undone: rest.undone ?? 0,
    workspaceRoot: rest.workspaceRoot ?? '/home/me/repo',
  };
}

/** Facts made by hand, for the aggregation tests. */
function facts(over: Partial<SessionFacts>): SessionFacts {
  return {
    id: 'x',
    title: 'X',
    agentId: 'codex',
    createdAt: '2026-11-01T09:00:00.000Z',
    outcome: 'open',
    compareGroup: null,
    turns: 1,
    corrections: 0,
    undone: 0,
    asked: 0,
    claims: 0,
    unsupported: 0,
    loops: 0,
    workingMs: 0,
    costUsd: null,
    areas: [],
    ...over,
  };
}

const user = (s: string, text: string, origin?: string) => ev(s, { type: 'user.message', content: [{ type: 'text', text }], queued: false, ...(origin ? { origin } : {}) });
const requested = (s: string, requestId: string) => ev(s, { type: 'permission.requested', requestId, toolCallId: 't', title: 'Run npm test', kind: 'execute', detail: null, options: [] });
const decided = (s: string, requestId: string, decidedBy: string, note: string | null = null) =>
  ev(s, { type: 'permission.decided', requestId, decision: { outcome: 'selected', optionId: 'allow' }, decidedBy, note });
const toolCall = (s: string, kind: string, locations: string[]) => ev(s, { type: 'tool.call', toolCallId: `c${seq}`, title: 'Edit', kind, status: 'completed', content: [], locations });
const turnEnded = (s: string, costUsd: number | null) =>
  ev(s, { type: 'turn.ended', turnId: `t${seq}`, stopReason: 'end_turn', usage: costUsd == null ? null : { inputTokens: 1, outputTokens: 1, costUsd } });
const receipt = (s: string, turnIndex: number, statuses: string[], passed: string[] = []) =>
  ev(s, {
    type: 'receipt.issued',
    turnId: `turn${turnIndex}`,
    turnIndex,
    facts: { filesChanged: 1, additions: 1, deletions: 0, editsReported: 1, commands: 0, commandsFailed: 0 },
    claims: statuses.map((status) => ({ category: 'tests', quote: 'Tests pass.', status, evidence: null })),
    findings: [],
    passed,
  });

describe('areaOf', () => {
  it('uses the top folder, or two levels under apps/ and packages/', () => {
    expect(areaOf('packages/git/src/index.ts')).toBe('packages/git');
    expect(areaOf('apps/desktop/src/host/app.ts')).toBe('apps/desktop');
    expect(areaOf('apps/README.md')).toBe('apps');
    expect(areaOf('docs/PLAN.md')).toBe('docs');
    expect(areaOf('README.md')).toBe('Top level');
    expect(areaOf('./src/a.ts')).toBe('src');
  });

  it('reads Windows separators', () => {
    expect(areaOf('packages\\contracts\\src\\ipc.ts')).toBe('packages/contracts');
  });
});

describe('sessionFacts', () => {
  it('says how the session ended; anything not landed or discarded is open', () => {
    expect(sessionFacts(input({ state: 'landed' })).outcome).toBe('landed');
    expect(sessionFacts(input({ state: 'discarded' })).outcome).toBe('discarded');
    expect(sessionFacts(input({ state: 'interrupted' })).outcome).toBe('open');
    expect(sessionFacts(input({ state: 'ready' })).outcome).toBe('open');
  });

  it('counts corrections by origin only, and a reject note once', () => {
    const f = sessionFacts(
      input({}, {
        events: [
          user('s1', 'first prompt', 'composer'),
          user('s1', 'no, the other file', 'interrupt'),
          user('s1', 'please also add tests', 'composer'),
          requested('s1', 'r1'),
          decided('s1', 'r1', 'user', 'do not touch the lockfile'),
          user('s1', 'do not touch the lockfile', 'reject-note'),
          user('s1', 'fix the review comment', 'review-comment'),
        ],
      }),
    );
    expect(f.corrections).toBe(3);
  });

  it('counts only the requests the user had to answer, not those a profile or rule answered', () => {
    const f = sessionFacts(
      input({}, {
        events: [
          requested('s1', 'r1'),
          decided('s1', 'r1', 'user'),
          requested('s1', 'r2'),
          decided('s1', 'r2', 'rule:abc'),
          requested('s1', 'r3'),
          decided('s1', 'r3', 'profile:auto-edit'),
          requested('s1', 'r4'),
          // Stopped while waiting: the user was still asked.
          decided('s1', 'r4', 'system'),
        ],
      }),
    );
    expect(f.asked).toBe(2);
  });

  it('counts claims whose verdict is still open as without proof', () => {
    const f = sessionFacts(input({}, { events: [receipt('s1', 0, ['supported', 'unseen', 'stale']), receipt('s1', 1, ['contradicted'])] }));
    expect(f.claims).toBe(4);
    expect(f.unsupported).toBe(3);
  });

  it('does not count a claim a later passing run superseded', () => {
    const f = sessionFacts(input({}, { events: [receipt('s1', 0, ['unseen']), receipt('s1', 1, [], ['tests'])] }));
    expect(f).toMatchObject({ claims: 1, unsupported: 0 });
  });

  it('counts a loop that grew from warning to severe once', () => {
    const loop = (level: string, subject: string) => ev('s1', { type: 'loop.detected', turnId: 't1', pattern: 'repeated-action', subject, count: 3, level, detail: null });
    expect(sessionFacts(input({}, { events: [loop('warning', 'npm test'), loop('severe', 'npm test'), loop('warning', 'ls')] })).loops).toBe(2);
  });

  it('sums reported cost and says null when no turn reported one', () => {
    expect(sessionFacts(input({}, { events: [turnEnded('s1', null), turnEnded('s1', null)] })).costUsd).toBeNull();
    expect(sessionFacts(input({}, { events: [turnEnded('s1', 0.25), turnEnded('s1', null), turnEnded('s1', 0.5)] })).costUsd).toBeCloseTo(0.5);
    // The agent's figure is a running total that starts again with the agent.
    const again = ev('s1', { type: 'agent.features', subagents: false, conversation: 'same' });
    expect(sessionFacts(input({}, { events: [turnEnded('s1', 1), turnEnded('s1', 2), again, turnEnded('s1', 3)] })).costUsd).toBeCloseTo(5);
    expect(sessionFacts(input({ agentId: 'opencode' }, { events: [turnEnded('s1', 1), turnEnded('s1', 2), again, turnEnded('s1', 3)] })).costUsd).toBeCloseTo(3);
  });

  it('sums the durations of finished turns', () => {
    const f = sessionFacts(
      input({}, {
        turns: [
          { startedAt: '2026-11-01T10:00:00.000Z', endedAt: '2026-11-01T10:02:00.000Z' },
          { startedAt: '2026-11-01T10:05:00.000Z', endedAt: '2026-11-01T10:06:30.000Z' },
          { startedAt: '2026-11-01T10:07:00.000Z', endedAt: null },
        ],
      }),
    );
    expect(f.turns).toBe(3);
    expect(f.workingMs).toBe(210_000);
  });

  it('takes areas from landed files when the session landed', () => {
    const f = sessionFacts(
      input({ state: 'landed' }, {
        events: [toolCall('s1', 'edit', ['/home/me/.ade/wt/s1/docs/a.md']), ev('s1', { type: 'session.landed', mode: 'apply', files: ['packages/git/src/a.ts', 'README.md'] })],
      }),
    );
    expect(f.areas).toEqual(['Top level', 'packages/git']);
  });

  it('otherwise takes areas from edit, delete and move locations, never reads', () => {
    const f = sessionFacts(
      input({}, {
        events: [
          toolCall('s1', 'edit', ['/home/me/.ade/wt/s1/apps/desktop/src/x.ts']),
          toolCall('s1', 'delete', ['/home/me/repo/docs/old.md']),
          toolCall('s1', 'read', ['/home/me/.ade/wt/s1/scripts/run.mjs']),
          toolCall('s1', 'edit', ['/somewhere/else/entirely.ts']),
          toolCall('s1', 'move', ['src/a.ts']),
        ],
      }),
    );
    expect(f.areas).toEqual(['apps/desktop', 'docs', 'src']);
  });

  it('makes Windows paths repository-relative without regard to drive-letter case', () => {
    const f = sessionFacts(
      input({ worktreePath: 'C:\\Users\\me\\AppData\\Roaming\\ADE\\wt\\s1' }, { workspaceRoot: 'C:\\code\\repo', events: [toolCall('s1', 'edit', ['c:\\Users\\me\\AppData\\Roaming\\ADE\\wt\\s1\\packages\\git\\src\\a.ts'])] }),
    );
    expect(f.areas).toEqual(['packages/git']);
  });

  it('uses the workspace root for a session run in place', () => {
    const f = sessionFacts(input({ worktreePath: null }, { events: [toolCall('s1', 'edit', ['/home/me/repo/lib/a.ts'])] }));
    expect(f.areas).toEqual(['lib']);
  });
});

describe('aggregation', () => {
  it('rates landed out of ended; open sessions count in neither', () => {
    const card = buildScorecard(
      [facts({ id: 'a', outcome: 'landed' }), facts({ id: 'b', outcome: 'discarded' }), facts({ id: 'c', outcome: 'open' }), facts({ id: 'd', outcome: 'landed' })],
      { days: 30 },
    );
    expect(card.rows[0]).toMatchObject({ agentId: 'codex', sessions: 4, landed: { n: 2, of: 3 } });
  });

  it('says "few" under five ended sessions', () => {
    const four = Array.from({ length: 4 }, (_, i) => facts({ id: `a${i}`, outcome: 'landed' }));
    expect(buildScorecard([...four, facts({ id: 'open' })], { days: null }).rows[0]!.few).toBe(true);
    expect(buildScorecard([...four, facts({ id: 'e', outcome: 'discarded' })], { days: null }).rows[0]!.few).toBe(false);
  });

  it('takes medians, means and per-turn rates', () => {
    const row = buildScorecard(
      [
        facts({ id: 'a', outcome: 'landed', turns: 2, corrections: 1, asked: 2, workingMs: 1000, costUsd: 0.2 }),
        facts({ id: 'b', outcome: 'landed', turns: 4, corrections: 0, asked: 1, workingMs: 3000 }),
        facts({ id: 'c', outcome: 'discarded', turns: 6, corrections: 2, asked: 3, workingMs: 8000, costUsd: 0.4, undone: 2, claims: 3, unsupported: 1, loops: 1 }),
      ],
      { days: 30 },
    ).rows[0]!;
    expect(row.turnsMedian).toBe(3);
    expect(row.corrections).toBe(1);
    expect(row.askedPerTurn).toBe(0.5);
    expect(row.workingMsMedian).toBe(3000);
    expect(row.costUsdMean).toBeCloseTo(0.3);
    expect(row.costSessions).toBe(2);
    expect(row).toMatchObject({ undone: 2, unsupported: { n: 1, of: 3 }, loops: 1 });
  });

  it('reports no cost when every usage was missing', () => {
    expect(buildScorecard([facts({ id: 'a' }), facts({ id: 'b' })], { days: 30 }).rows[0]).toMatchObject({ costUsdMean: null, costSessions: 0 });
  });

  it('orders agents the same way every time, never by score, and keeps an agent id ADE does not know', () => {
    const card = buildScorecard(
      [facts({ id: 'a', agentId: 'someone-new' }), facts({ id: 'b', agentId: 'opencode', outcome: 'landed' }), facts({ id: 'c', agentId: 'codex', outcome: 'discarded' })],
      { days: null },
    );
    expect(card.rows.map((r) => r.agentId)).toEqual(['codex', 'opencode', 'someone-new']);
    expect(['claude-code', 'codex'].sort(agentOrder)).toEqual(['codex', 'claude-code']);
  });

  it('builds the matrix of agents against areas from the sessions behind each cell', () => {
    const card = buildScorecard(
      [
        facts({ id: 'a', outcome: 'landed', areas: ['packages/git'] }),
        facts({ id: 'b', outcome: 'discarded', areas: ['packages/git', 'docs'] }),
        facts({ id: 'c', agentId: 'claude-code', outcome: 'open', areas: ['packages/git'] }),
      ],
      { days: 30 },
    );
    expect(card.areas).toEqual(['packages/git', 'docs']);
    expect(card.cells).toEqual([
      { agentId: 'codex', area: 'packages/git', landed: { n: 1, of: 2 }, sessionIds: ['a', 'b'] },
      { agentId: 'codex', area: 'docs', landed: { n: 0, of: 1 }, sessionIds: ['b'] },
      { agentId: 'claude-code', area: 'packages/git', landed: { n: 0, of: 0 }, sessionIds: ['c'] },
    ]);
  });

  it('keeps the eight busiest areas and folds the rest into Other', () => {
    const list = Array.from({ length: 10 }, (_, i) => facts({ id: `s${i}`, areas: [`area${i}`, ...(i < 8 ? ['busy'] : [])] }));
    const { areas, bucket } = bucketAreas(list);
    expect(areas).toHaveLength(9);
    expect(areas[0]).toBe('busy');
    expect(areas.at(-1)).toBe('Other');
    const card = buildScorecard(list, { days: null });
    expect(card.areas).toEqual(areas);
    expect(card.sessions.find((s) => s.id === 's9')!.areas).toEqual(['Other']);
    expect(bucket('area0')).toBe('area0');
  });

  it('compare runs: a winner, none landed, two landed, and one still open', () => {
    const list = [
      facts({ id: 'a1', compareGroup: 'A', agentId: 'codex', outcome: 'landed' }),
      facts({ id: 'a2', compareGroup: 'A', agentId: 'claude-code', outcome: 'discarded' }),
      facts({ id: 'b1', compareGroup: 'B', agentId: 'codex', outcome: 'discarded' }),
      facts({ id: 'b2', compareGroup: 'B', agentId: 'opencode', outcome: 'discarded' }),
      facts({ id: 'c1', compareGroup: 'C', agentId: 'codex', outcome: 'landed' }),
      facts({ id: 'c2', compareGroup: 'C', agentId: 'opencode', outcome: 'landed' }),
      facts({ id: 'd1', compareGroup: 'D', agentId: 'codex', outcome: 'discarded' }),
      facts({ id: 'd2', compareGroup: 'D', agentId: 'opencode', outcome: 'open' }),
      // A group with one session in the period is not a run.
      facts({ id: 'e1', compareGroup: 'E' }),
    ];
    const runs = Object.fromEntries(compareRuns(list).map((r) => [r.group, r]));
    expect(Object.keys(runs).sort()).toEqual(['A', 'B', 'C', 'D']);
    expect(runs.A).toMatchObject({ landedBy: ['codex'], open: false, sessionIds: ['a1', 'a2'] });
    expect(runs.B).toMatchObject({ landedBy: [], open: false });
    expect(runs.C).toMatchObject({ landedBy: ['codex', 'opencode'], open: false });
    expect(runs.D).toMatchObject({ landedBy: [], open: true });
  });

  it('lists the sessions that needed the most steering, at most five', () => {
    const list = [
      facts({ id: 'calm' }),
      facts({ id: 'a', corrections: 1 }),
      facts({ id: 'b', corrections: 3, undone: 2 }),
      facts({ id: 'c', undone: 1 }),
      facts({ id: 'd', corrections: 2 }),
      facts({ id: 'e', corrections: 4 }),
      facts({ id: 'f', corrections: 1, undone: 1 }),
    ];
    expect(steeringList(list)).toEqual(['b', 'e', 'f', 'd', 'c']);
  });

  it('is empty without sessions', () => {
    expect(buildScorecard([], { days: 90, truncated: false })).toEqual({ days: 90, truncated: false, rows: [], areas: [], cells: [], compare: [], steering: [], sessions: [] });
  });

  it('takes the median of an even count as the middle two', () => {
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeNull();
  });
});

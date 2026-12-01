import type { Session } from '@ade/contracts';
import { buildLane, emptyActivity, emptyView, lastHeardText, PHASE_WORDS, type Activity, type Lane, type PhaseSegment } from '@ade/session-core';
import { describe, expect, it } from 'vitest';
import {
  axisTicks,
  clockAt,
  DEFAULT_FLEET_WINDOW,
  fleetTableKey,
  fleetWindowKey,
  holdGroups,
  parseFleetTable,
  parseFleetWindow,
  partText,
  sameLane,
  serialiseFleetTable,
  stateWords,
  stopAt,
  trackStops,
  windowMs,
} from '../src/renderer/src/lib/fleet.ts';

const MIN = 60_000;
const T0 = new Date(2026, 11, 1, 14, 0, 0).getTime(); // local 14:00:00

describe('window choice and table toggle', () => {
  it('round-trips through storage per workspace, defaulting to 5 minutes and the board', () => {
    const store = new Map<string, string>();
    for (const w of ['5m', '15m', '1h'] as const) {
      store.set(fleetWindowKey('ws-a'), w);
      expect(parseFleetWindow(store.get(fleetWindowKey('ws-a')))).toBe(w);
    }
    expect(fleetWindowKey('ws-a')).not.toBe(fleetWindowKey('ws-b'));
    expect(parseFleetWindow(store.get(fleetWindowKey('ws-b')))).toBe(DEFAULT_FLEET_WINDOW);
    expect(parseFleetWindow('2h')).toBe('5m');
    expect(windowMs('15m')).toBe(15 * MIN);
    expect(parseFleetTable(serialiseFleetTable(true))).toBe(true);
    expect(serialiseFleetTable(false)).toBeNull();
    expect(parseFleetTable(null)).toBe(false);
    expect(fleetTableKey('ws-a')).toBe('ade.observe.table.ws-a');
  });
});

describe('last heard from', () => {
  const at = (ms: number, quietMs: number | null = null) => lastHeardText({ lastHeardAt: T0 - ms, quietMs }, T0);
  it('reads just now, 12 s ago, 2 min ago, then Quiet for at the WA-09 threshold', () => {
    expect(at(0)).toBe('just now');
    expect(at(12_000)).toBe('12 s ago');
    expect(at(2 * MIN)).toBe('2 min ago');
    expect(at(3 * MIN, 3 * MIN)).toBe('Quiet for 3 min');
  });
});

describe('axis', () => {
  it('labels round minutes with seconds for 5 minutes, four to six labels per window', () => {
    const now = T0 + 30_000;
    const five = axisTicks(now, 5 * MIN);
    expect(five.map((t) => t.label)).toEqual(['13:56:00', '13:57:00', '13:58:00', '13:59:00', '14:00:00']);
    for (const w of [5, 15, 60]) {
      const n = axisTicks(now, w * MIN).length;
      expect(n).toBeGreaterThanOrEqual(4);
      expect(n).toBeLessThanOrEqual(6);
    }
    expect(axisTicks(now, 60 * MIN)[0]!.label).toBe('13:10');
    expect(axisTicks(now, 60 * MIN).every((t) => t.x > 0 && t.x <= 0.94)).toBe(true);
  });
});

describe('part and mark words', () => {
  it('names the phase, the times and the span; an open part reads "to now"', () => {
    const from = T0 + 2 * MIN + 10_000;
    expect(partText({ phase: 'command', from, to: from + 81_000 }, T0 + 10 * MIN)).toBe(`Running a command · ${clockAt(from)} to ${clockAt(from + 81_000)} · 1 min 21 s`);
    expect(partText({ phase: 'tool', from, to: T0 + 10 * MIN }, T0 + 10 * MIN)).toMatch(/^Using a tool · \d\d:\d\d:\d\d to now · 7 min 50 s$/);
  });

  it('walks parts and marks in time order and finds the one under the pointer', () => {
    const lane = {
      parts: [
        { phase: 'thinking' as const, from: T0, to: T0 + 60_000 },
        { phase: 'command' as const, from: T0 + 60_000, to: T0 + 120_000 },
      ],
      marks: [{ at: T0 + 60_000, kind: 'failed' as const, text: 'Command failed: pnpm test exited 1' }],
    };
    expect(trackStops(lane).map((s) => s.kind)).toEqual(['part', 'mark', 'part']);
    expect(stopAt(lane, 0.25, T0, 4 * MIN, 0.01)).toEqual({ kind: 'mark', index: 0, at: T0 + 60_000 });
    expect(stopAt(lane, 0.1, T0, 4 * MIN, 0.01)).toEqual({ kind: 'part', index: 0, at: T0 });
    expect(stopAt(lane, 0.9, T0, 4 * MIN, 0.01)).toBeNull();
  });
});

describe('group hold', () => {
  it('lets a lane change group at most once every 2 s', () => {
    let held = holdGroups({}, [{ sessionId: 'a', group: 'working' }], 0);
    held = holdGroups(held, [{ sessionId: 'a', group: 'waiting' }], 1000);
    expect(held.a!.group).toBe('working');
    held = holdGroups(held, [{ sessionId: 'a', group: 'waiting' }], 2000);
    expect(held.a!.group).toBe('waiting');
    held = holdGroups(held, [{ sessionId: 'a', group: 'working' }], 3000);
    expect(held.a!.group).toBe('waiting');
    expect(holdGroups(held, [], 9000)).toEqual({});
  });

  it('states in words for the table', () => {
    const label = (s: string) => s.toUpperCase();
    expect(stateWords({ group: 'waiting', attention: null, state: 'waiting-on-user' }, label)).toBe('Waiting for you');
    expect(stateWords({ group: 'attention', attention: 'quiet', state: 'working' }, label)).toBe('Quiet');
    expect(stateWords({ group: 'working', attention: null, state: 'starting' }, label)).toBe('Starting');
    expect(stateWords({ group: 'done', attention: null, state: 'ready' }, label)).toBe('READY');
  });
});

const session = (id: string): Session =>
  ({ id, workspaceId: 'w', agentId: 'claude-code', title: id, state: 'working', baseCommit: null, branch: null, worktreePath: null, permissionProfile: 'ask', sandboxState: 'none', containment: 'none', inPlace: false, compareGroup: null, agentSessionId: null, workItemRef: null, createdAt: new Date(T0).toISOString(), endedAt: null }) as unknown as Session;

function busyActivity(segments: number, end: number): Activity {
  const phases = ['thinking', 'tool', 'command', 'writing'] as const;
  const step = Math.floor((60 * MIN) / segments);
  const segs: PhaseSegment[] = Array.from({ length: segments }, (_, i) => ({ phase: phases[i % 4]!, start: end - 60 * MIN + i * step, end: i === segments - 1 ? null : end - 60 * MIN + (i + 1) * step }));
  return { ...emptyActivity(), startedAt: segs[0]!.start, lastEventAt: end, phase: 'writing', phaseSince: segs.at(-1)!.start, now: 'Writing a reply', segments: segs, marks: Array.from({ length: 600 }, (_, i) => ({ at: end - i * 5000, kind: i % 7 ? 'tool' : 'failed', text: `m${i}` })) };
}

describe('lanes', () => {
  it('sameLane spots a moved part and ignores identical rebuilds', () => {
    const now = T0 + 60 * MIN;
    const a = buildLane({ session: session('s'), activity: busyActivity(40, now), view: emptyView(), inbox: [], now, windowMs: 5 * MIN });
    const b = buildLane({ session: session('s'), activity: busyActivity(40, now), view: emptyView(), inbox: [], now, windowMs: 5 * MIN });
    expect(sameLane(a, b)).toBe(true);
    const c: Lane = { ...b, parts: b.parts.map((p, i) => (i === b.parts.length - 1 ? { ...p, to: p.to + 1000 } : p)) };
    expect(sameLane(a, c)).toBe(false);
  });

  it('the renderer phase colours carry the same words as the fold', async () => {
    const { PHASE_STYLE } = (await import('../src/renderer/src/components/observe/visuals' + '.tsx')) as { PHASE_STYLE: Record<string, { label: string }> };
    for (const [phase, words] of Object.entries(PHASE_WORDS)) expect(PHASE_STYLE[phase]?.label).toBe(words);
  });

  it.skipIf(!process.env.ADE_BENCH)('bench: buildLane for 24 sessions with 1,500 segments each stays under 5 ms', () => {
    const now = T0 + 60 * MIN;
    const inputs = Array.from({ length: 24 }, (_, i) => ({ session: session(`s${i}`), activity: busyActivity(1500, now) }));
    for (let w = 0; w < 5; w++) for (const x of inputs) buildLane({ ...x, view: emptyView(), inbox: [], now, windowMs: 60 * MIN });
    const t = performance.now();
    for (const x of inputs) buildLane({ ...x, view: emptyView(), inbox: [], now, windowMs: 60 * MIN });
    const ms = performance.now() - t;
    console.log(`buildLane x24 (1,500 segments, 600 marks, last hour): ${ms.toFixed(2)} ms`);
    expect(ms).toBeLessThan(5);
  });
});

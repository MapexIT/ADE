import type { NewSessionEvent, Session, SessionEvent } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import {
  agoWords,
  buildLane,
  fleetSummary,
  lastHeardText,
  laneParts,
  laneSessions,
  sharedFiles,
  sortLanes,
  spanExact,
  spanWords,
  touchWords,
  windowWords,
  worktreeRelative,
  type Lane,
  type LaneInput,
} from '../src/fleet.ts';
import { activityFrom, emptyActivity, type Activity, type PhaseSegment } from '../src/observe.ts';
import { emptyView, projectSession } from '../src/projection.ts';

const T0 = Date.parse('2026-12-01T14:00:00.000Z');
const MIN = 60_000;
const at = (secs: number) => T0 + secs * 1000;

const session = (over: Partial<Session> = {}): Session => ({
  id: 's1',
  workspaceId: 'w1',
  agentId: 'claude-code',
  title: 'Fix login redirect',
  state: 'working',
  baseCommit: null,
  branch: null,
  worktreePath: null,
  permissionProfile: 'ask',
  sandboxState: 'none',
  containment: 'none',
  inPlace: false,
  compareGroup: null,
  benchRunId: null,
  agentSessionId: null,
  workItemRef: null,
  createdAt: new Date(T0).toISOString(),
  endedAt: null,
  ...over,
} as Session);

let seq = 0;
const ev = (secs: number, e: { type: NewSessionEvent['type'] } & Record<string, unknown>): SessionEvent =>
  ({ ...e, sessionId: 's1', seq: seq++, ts: new Date(at(secs)).toISOString() }) as SessionEvent;

const seg = (phase: PhaseSegment['phase'], start: number, end: number | null): PhaseSegment => ({ phase, start, end });

const lane = (over: Partial<LaneInput> = {}): Lane =>
  buildLane({ session: session(), activity: emptyActivity(), view: emptyView(), inbox: [], now: at(600), windowMs: 5 * MIN, ...over });

describe('laneParts', () => {
  it('clips segments at both edges of the window', () => {
    const parts = laneParts([seg('thinking', at(0), at(100)), seg('tool', at(100), at(200)), seg('command', at(200), at(400))], at(50), at(300));
    expect(parts).toEqual([
      { phase: 'thinking', from: at(50), to: at(100) },
      { phase: 'tool', from: at(100), to: at(200) },
      { phase: 'command', from: at(200), to: at(300) },
    ]);
  });

  it('closes an open last segment at now', () => {
    expect(laneParts([seg('writing', at(10), null)], at(0), at(60))).toEqual([{ phase: 'writing', from: at(10), to: at(60) }]);
  });

  it('leaves idle and stopped time blank and drops segments outside the window', () => {
    const parts = laneParts([seg('tool', at(0), at(5)), seg('idle', at(5), at(50)), seg('writing', at(50), at(60)), seg('stopped', at(60), null)], at(10), at(100));
    expect(parts).toEqual([{ phase: 'writing', from: at(50), to: at(60) }]);
  });

  it('is empty for an empty or inverted window and for no segments', () => {
    expect(laneParts([seg('tool', at(0), at(5))], at(10), at(10))).toEqual([]);
    expect(laneParts([], at(0), at(10))).toEqual([]);
  });

  it('joins neighbours of the same phase', () => {
    expect(laneParts([seg('tool', at(0), at(5)), seg('tool', at(5), at(9))], at(0), at(10))).toEqual([{ phase: 'tool', from: at(0), to: at(9) }]);
  });

  it('merges down to maxParts, absorbing the shortest into its longer touching neighbour', () => {
    const segments: PhaseSegment[] = [seg('thinking', at(0), at(10)), seg('tool', at(10), at(11)), seg('command', at(11), at(30)), seg('writing', at(30), at(32))];
    const parts = laneParts(segments, at(0), at(40), 3);
    expect(parts).toEqual([
      { phase: 'thinking', from: at(0), to: at(10) },
      { phase: 'command', from: at(10), to: at(30) },
      { phase: 'writing', from: at(30), to: at(32) },
    ]);
  });

  it('keeps at most maxParts for a long busy hour and covers the same span', () => {
    const phases = ['thinking', 'tool', 'command', 'writing'] as const;
    const segments = Array.from({ length: 1500 }, (_, i) => seg(phases[i % 4]!, at(i * 2), at(i * 2 + 2)));
    const parts = laneParts(segments, at(0), at(3000), 120);
    expect(parts.length).toBeLessThanOrEqual(120);
    expect(parts[0]!.from).toBe(at(0));
    expect(parts.at(-1)!.to).toBe(at(3000));
    for (let i = 1; i < parts.length; i++) expect(parts[i]!.from).toBeGreaterThanOrEqual(parts[i - 1]!.to);
  });

  it('never paints a long idle gap when merging a lonely part', () => {
    const segments = [seg('tool', at(0), at(60)), seg('idle', at(60), at(1800)), seg('writing', at(1800), at(1801)), seg('tool', at(1801), at(1900))];
    const parts = laneParts(segments, at(0), at(2000), 2);
    expect(parts).toHaveLength(2);
    expect(parts[0]).toEqual({ phase: 'tool', from: at(0), to: at(60) });
    expect(parts[1]!.from).toBe(at(1800));
  });
});

describe('words', () => {
  it('spans and ago', () => {
    expect(spanWords(400)).toBe('under 1 s');
    expect(spanWords(12_000)).toBe('12 s');
    expect(spanWords(3 * MIN + 5000)).toBe('3 min');
    expect(spanWords(65 * MIN)).toBe('1 h 5 min');
    expect(spanExact(81_000)).toBe('1 min 21 s');
    expect(agoWords(0)).toBe('just now');
    expect(agoWords(12_000)).toBe('12 s ago');
    expect(agoWords(2 * MIN + 10_000)).toBe('2 min ago');
    expect(agoWords(65 * MIN)).toBe('1 h ago');
    expect(windowWords(5 * MIN)).toBe('5 minutes');
    expect(windowWords(15 * MIN)).toBe('15 minutes');
    expect(windowWords(60 * MIN)).toBe('hour');
    expect(touchWords({ reads: 1, edits: 3 })).toBe('edited 3 times and read once');
    expect(touchWords({ reads: 2, edits: 0 })).toBe('read twice');
  });

  it('last heard from: just now, 12 s ago, 2 min ago, then quiet at the WA-09 threshold', () => {
    const now = at(1000);
    expect(lastHeardText({ lastHeardAt: now, quietMs: null }, now)).toBe('just now');
    expect(lastHeardText({ lastHeardAt: now - 12_000, quietMs: null }, now)).toBe('12 s ago');
    expect(lastHeardText({ lastHeardAt: now - 2 * MIN, quietMs: null }, now)).toBe('2 min ago');
    expect(lastHeardText({ lastHeardAt: now - 4 * MIN, quietMs: 4 * MIN }, now)).toBe('Quiet for 4 min');
    expect(lastHeardText({ lastHeardAt: null, quietMs: null }, now)).toBe('Not reported');
  });
});

describe('buildLane status lines', () => {
  const working = (over: Partial<Activity> = {}): Activity => ({
    ...emptyActivity(),
    startedAt: at(0),
    lastEventAt: at(590),
    phase: 'command',
    phaseSince: at(558),
    now: 'Running pnpm test',
    ...over,
  });

  it('pending approval: waiting for you with the request title and the wait in words', () => {
    const events = [
      ev(0, { type: 'turn.started', turnId: 't1', index: 0 }),
      ev(420, { type: 'permission.requested', requestId: 'r1', toolCallId: null, title: 'Run npm test', kind: 'execute', detail: null, options: [] }),
    ];
    const l = lane({ session: session({ state: 'waiting-on-user' }), activity: activityFrom(events), view: projectSession(events) });
    expect(l.status).toBe('Waiting for you: Run npm test · 3 min');
    expect(l.group).toBe('waiting');
    expect(l.since).toBe(at(420));
    expect(l.waitingRequestTitle).toBe('Run npm test');
    expect(l.phase).toBe('waiting');
  });

  it('a Needs-you question counts as waiting; its time comes from the activity, since the host re-stamps items', () => {
    const l = lane({
      session: session({ state: 'working' }),
      activity: working(),
      inbox: [{ sessionId: 's1', kind: 'question', title: 'Which branch?', createdAt: new Date(at(480)).toISOString() }],
    });
    expect(l.status).toBe('Waiting for you: Which branch? · 10 s');
  });

  it('usage limit, with and without a resume armed', () => {
    const reached = { seq: 1, ts: new Date(at(0)).toISOString(), turnId: null, agentId: 'claude-code', kind: 'usage', resetAt: null, localAssumed: false, quote: 'limit', confidence: 'message' } as const;
    const view = { ...emptyView(), quota: { reached, armed: null, missed: false, attempts: 0 } } as LaneInput['view'];
    expect(lane({ session: session({ state: 'ready' }), view }).status).toBe('Stopped on a usage limit');
    const armed = { ...emptyView(), quota: { reached, armed: { reachedSeq: 1, at: new Date(at(3720)).toISOString(), message: 'go', retriesLeft: 1 }, missed: false, attempts: 0 } } as LaneInput['view'];
    const l = lane({ session: session({ state: 'ready' }), view: armed, timeText: () => '15:02' });
    expect(l.status).toBe('Stopped on a usage limit · resumes at 15:02');
    expect(l.group).toBe('attention');
    expect(l.attention).toBe('limit');
  });

  it('loop warning', () => {
    const loop = { pattern: 'failing-command', subject: 'pnpm test', count: 3, level: 'warning', detail: '', since: at(480) } as Activity['loop'];
    const l = lane({ activity: working({ loop }) });
    expect(l.status).toBe('May be looping: The same command has failed 3 times: pnpm test · 2 min');
    expect(l.attention).toBe('loop');
  });

  it('quiet once the WA-09 threshold passes, naming what it was doing', () => {
    const l = lane({ activity: working({ phase: 'thinking', lastEventAt: at(600 - 4 * 60 - 5), now: 'Thinking' }) });
    expect(l.status).toBe('Quiet for 4 min · was Thinking');
    expect(l.group).toBe('attention');
    expect(l.quietMs).toBe(4 * MIN + 5000);
  });

  it('reasoning run', () => {
    expect(lane({ activity: working(), reasoning: 'Call 3 of 9 · Evaluating: Thought 1' }).status).toBe('Reasoning: Call 3 of 9 · Evaluating: Thought 1');
  });

  it('working: what it does now and a clock since the phase began', () => {
    const l = lane({ activity: working() });
    expect(l.status).toBe('Running pnpm test · 0:42');
    expect(l.group).toBe('working');
  });

  it('queued and starting', () => {
    expect(lane({ session: session({ state: 'queued' }), activity: undefined }).status).toBe('Queued: waiting for a free slot');
    const s = lane({ session: session({ state: 'starting' }), activity: undefined, now: at(7) });
    expect(s.status).toBe('Starting the agent · 0:07');
    expect(s.group).toBe('working');
  });

  it('ready after a finished, cancelled or failed turn', () => {
    const done = (stopReason: string) =>
      lane({ session: session({ state: 'ready' }), activity: { ...working({ phase: 'idle', turns: 3 }), outcome: { stopReason, at: at(480), durationMs: 1 } } }).status;
    expect(done('end_turn')).toBe('Finished turn 3 · 2 min ago');
    expect(done('cancelled')).toBe('Turn 3 cancelled · 2 min ago');
    expect(done('error')).toBe('Turn 3 stopped with an error · 2 min ago');
  });

  it('interrupted, landed and discarded', () => {
    const endedAt = new Date(at(540)).toISOString();
    expect(lane({ session: session({ state: 'interrupted', endedAt }) }).status).toBe('Interrupted · 1 min ago');
    expect(lane({ session: session({ state: 'landed', endedAt }) }).status).toBe('Landed · 1 min ago');
    expect(lane({ session: session({ state: 'discarded', endedAt }) }).status).toBe('Discarded · 1 min ago');
  });

  it('meta: turn, plan and context, or "not reported"', () => {
    expect(lane({ activity: working() }).meta).toBe('No turns yet · Plan not reported · Context not reported');
    const view = { ...emptyView(), turnCount: 2, context: { ...emptyView().context, reported: true, used: 41_000, size: 100_000 } };
    expect(lane({ activity: working({ turns: 2, plan: { done: 3, total: 5 } }), view }).meta).toBe('Turn 2 · Plan 3/5 · Context 41%');
  });

  it('marks in the window, the newest kept, older ones counted; tool calls and commands only counted', () => {
    const marks = [
      { at: at(100), kind: 'failed' as const, text: 'old' },
      ...Array.from({ length: 45 }, (_, i) => ({ at: at(400 + i), kind: 'approval' as const, text: `a${i}` })),
      { at: at(500), kind: 'tool' as const, text: 'Read' },
      { at: at(501), kind: 'command' as const, text: '$ ls' },
    ];
    const l = lane({ activity: working({ marks }) });
    expect(l.marks).toHaveLength(40);
    expect(l.marks.at(-1)!.text).toBe('a44');
    expect(l.earlierMarks).toBe(5);
    expect(l.actionTimes).toEqual([at(500), at(501)]);
  });
});

describe('sortLanes', () => {
  const l = (id: string, group: Lane['group'], since: number | null, lastHeardAt: number | null) => ({ id, group, since, lastHeardAt });
  it('orders waiting (longest first), attention, working (newest first), queued, done (newest first)', () => {
    const sorted = sortLanes(
      [
      l('done-old', 'done', null, 1),
      l('work-old', 'working', null, 10),
      l('queued-a', 'queued', null, null),
      l('wait-new', 'waiting', 50, 50),
      l('quiet', 'attention', 5, 5),
      l('work-new', 'working', null, 20),
      l('wait-old', 'waiting', 20, 20),
      l('done-new', 'done', null, 9),
      l('queued-b', 'queued', null, null),
      ],
      1,
    );
    expect(sorted.map((x) => x.id)).toEqual(['wait-old', 'wait-new', 'quiet', 'work-new', 'work-old', 'queued-a', 'queued-b', 'done-new', 'done-old']);
  });
  it('compares recency in 10 s steps by default, so busy agents keep the order they came in', () => {
    const busy = [l('a', 'working', null, 100_000), l('b', 'working', null, 104_000), l('c', 'working', null, 80_000)];
    expect(sortLanes(busy).map((x) => x.id)).toEqual(['a', 'b', 'c']);
    expect(sortLanes(busy, 1).map((x) => x.id)).toEqual(['b', 'a', 'c']);
  });
  it('is stable for equal lanes', () => {
    const input = ['a', 'b', 'c', 'd'].map((id) => l(id, 'working', null, 7));
    expect(sortLanes(input).map((x) => x.id)).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('fleetSummary', () => {
  const s = (group: Lane['group'], attention: Lane['attention'] = null, actionTimes: number[] = []) => ({ group, attention, actionTimes });
  it('sums lanes by group and counts tool calls and commands in the window', () => {
    const lanes = [s('working', null, [at(590), at(100)]), s('working'), s('waiting', null, [at(599)]), s('attention', 'quiet'), s('done')];
    expect(fleetSummary(lanes, 5 * MIN, at(600))).toBe('5 agents: 2 working, 1 waiting for you, 1 quiet, 1 idle · 2 tool calls and commands in the last 5 minutes');
  });
  it('uses singulars', () => {
    expect(fleetSummary([s('working', null, [at(1)])], 60 * MIN, at(2))).toBe('1 agent: 1 working · 1 tool call or command in the last hour');
    expect(fleetSummary([s('queued')], 15 * MIN, at(2))).toBe('1 agent: 1 queued · no tool calls or commands in the last 15 minutes');
    expect(fleetSummary([], 5 * MIN, 0)).toBe('No agents');
  });
});

describe('sharedFiles', () => {
  const act = (files: Activity['files']) => ({ files });
  it('lists files two or more active sessions touched, relative to each worktree', () => {
    const out = sharedFiles([
      { session: { id: 'a', state: 'working', worktreePath: 'C:\\w\\a' }, activity: act({ 'C:\\w\\a\\README.md': { reads: 1, edits: 0 }, 'C:\\w\\a\\only.ts': { reads: 0, edits: 2 } }) },
      { session: { id: 'b', state: 'waiting-on-user', worktreePath: '/home/u/w/b' }, activity: act({ '/home/u/w/b/README.md': { reads: 0, edits: 3 } }) },
      { session: { id: 'c', state: 'working', worktreePath: null }, activity: act({ 'README.md': { reads: 2, edits: 0 }, 'src/x.ts': { reads: 1, edits: 0 } }) },
      { session: { id: 'd', state: 'working', worktreePath: null }, activity: act({ 'src/x.ts': { reads: 1, edits: 0 } }) },
    ]);
    expect(out.map((f) => [f.path, f.sessions.length])).toEqual([
      ['README.md', 3],
      ['src/x.ts', 2],
    ]);
    expect(out[0]!.sessions.find((x) => x.id === 'b')).toEqual({ id: 'b', reads: 0, edits: 3 });
  });
  it('ignores files one session touched and sessions that are not active', () => {
    expect(
      sharedFiles([
        { session: { id: 'a', state: 'working', worktreePath: null }, activity: act({ 'a.ts': { reads: 1, edits: 0 } }) },
        { session: { id: 'b', state: 'ready', worktreePath: null }, activity: act({ 'a.ts': { reads: 1, edits: 0 } }) },
        { session: { id: 'c', state: 'landed', worktreePath: null }, activity: act({ 'a.ts': { reads: 1, edits: 0 } }) },
      ]),
    ).toEqual([]);
  });
  it('relativises paths case-insensitively and keeps outside paths', () => {
    expect(worktreeRelative('c:/W/a/src/app.ts', 'C:\\w\\a\\')).toBe('src/app.ts');
    expect(worktreeRelative('/etc/hosts', '/home/u/w')).toBe('/etc/hosts');
    expect(worktreeRelative('./a.ts', null)).toBe('a.ts');
  });
});

describe('laneSessions', () => {
  const s = (id: string, state: Session['state'], createdSecs: number) => ({ id, state, createdAt: new Date(at(createdSecs)).toISOString() });
  it('keeps live sessions and those heard from inside the window, capped, live first', () => {
    const last: Record<string, number> = { old: at(0), recent: at(500), live: at(10) };
    const list = [s('old', 'ready', 0), s('recent', 'ready', 0), s('live', 'working', 0), s('queued', 'queued', 590)];
    const { shown, total } = laneSessions(list, (id) => last[id], at(600), 5 * MIN);
    expect(shown.map((x) => x.id)).toEqual(['queued', 'live', 'recent']);
    expect(total).toBe(3);
    expect(laneSessions(list, (id) => last[id], at(600), 5 * MIN, 2).shown).toHaveLength(2);
  });
});

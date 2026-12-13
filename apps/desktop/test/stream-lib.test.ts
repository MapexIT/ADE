import { STREAM_LIMITS, type SessionEvent, type StreamEntry } from '@ade/contracts';
import { defaultStreamFilter } from '@ade/session-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clockOf,
  COMMIT_MS,
  commitStream,
  countLine,
  liveFilter,
  loadStream,
  newLines,
  parseStreamFilter,
  resetStream,
  resetStreamForTests,
  serialiseStreamFilter,
  setPaused,
  streamFilterKey,
  streamIntake,
  unseenCount,
  useStream,
} from '../src/renderer/src/lib/stream.ts';

/** WA-16: the renderer's stream store: buffered commits, backfill merge, ring, pause and workspace switch. */

const T0 = Date.parse('2026-12-01T10:00:00.000Z');
const seqs: Record<string, number> = {};
const started = (sessionId: string, n: number, at = n): SessionEvent => ({
  sessionId,
  seq: (seqs[sessionId] = (seqs[sessionId] ?? -1) + 1),
  ts: new Date(T0 + at * 1000).toISOString(),
  type: 'command.started',
  terminalId: `t${n}`,
  command: `step ${n}`,
  cwd: '.',
});
const line = (sessionId: string, seq: number, at = seq): StreamEntry => ({
  sessionId,
  seq,
  at: new Date(T0 + at * 1000).toISOString(),
  kind: 'command',
  text: `Started step ${seq}`,
  path: null,
  failed: false,
  needsYou: false,
  itemKey: `cmd:t${seq}`,
});

beforeEach(() => {
  vi.useFakeTimers();
  for (const k of Object.keys(seqs)) delete seqs[k];
  resetStreamForTests();
});
afterEach(() => vi.useRealTimers());

describe('live lines (WA-16)', () => {
  it('commits buffered lines at most once per 250 ms, in one update', () => {
    const sets = vi.fn();
    const off = useStream.subscribe(sets);
    for (let i = 0; i < 20; i++) streamIntake(started('a', i));
    expect(useStream.getState().entries).toHaveLength(0);
    vi.advanceTimersByTime(COMMIT_MS - 1);
    expect(sets).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(sets).toHaveBeenCalledTimes(1);
    expect(useStream.getState().entries.map((e) => e.text)).toEqual(Array.from({ length: 20 }, (_, i) => `Started step ${i}`));
    off();
  });

  it('ignores transient events before folding them', () => {
    streamIntake({ sessionId: 'a', seq: 0, ts: new Date(T0).toISOString(), type: 'agent.message.chunk', messageId: 'm', text: 'x' });
    streamIntake({ sessionId: 'a', seq: 0, ts: new Date(T0).toISOString(), type: 'command.output', terminalId: 't', chunk: 'x' });
    vi.advanceTimersByTime(COMMIT_MS);
    expect(useStream.getState().entries).toHaveLength(0);
  });

  it('keeps time order when a line arrives late', () => {
    streamIntake(started('b', 0, 5));
    streamIntake(started('a', 0, 2));
    commitStream();
    expect(useStream.getState().entries.map((e) => e.sessionId)).toEqual(['a', 'b']);
  });

  it('keeps the newest 2,000 lines and says older ones were dropped', () => {
    for (let i = 0; i < STREAM_LIMITS.kept + 10; i++) streamIntake(started('a', i));
    commitStream();
    const s = useStream.getState();
    expect(s.entries).toHaveLength(STREAM_LIMITS.kept);
    expect(s.entries[0]!.text).toBe('Started step 10');
    expect(s.trimmed).toBe(true);
  });
});

describe('backfill (WA-16)', () => {
  it('replaces what is held, keeps newer live lines and drops live lines the backfill already has', async () => {
    // Live lines arrive before the backfill answers: seq 0 to 4 of session a.
    for (let i = 0; i < 5; i++) streamIntake(started('a', i));
    commitStream();
    let answer!: (v: { entries: StreamEntry[] }) => void;
    const loading = loadStream('w1', () => new Promise((r) => (answer = r)));
    expect(useStream.getState().status).toBe('loading');
    // One more live line while loading; the backfill covers a up to seq 3 and session b.
    streamIntake(started('a', 5));
    answer({ entries: [line('b', 0, 0), line('a', 0), line('a', 1), line('a', 2), line('a', 3)] });
    await loading;
    commitStream();
    const s = useStream.getState();
    expect(s.status).toBe('ready');
    expect(s.entries.map((e) => `${e.sessionId}${e.seq}`)).toEqual(['a0', 'b0', 'a1', 'a2', 'a3', 'a4', 'a5']);
    expect(new Set(s.entries.map((e) => e.id)).size).toBe(s.entries.length);
    // A late live event at or below the backfilled seq is a duplicate and is dropped.
    streamIntake({ ...started('a', 99), seq: 2 });
    commitStream();
    expect(useStream.getState().entries).toHaveLength(7);
  });

  it('drops lines of sessions the backfill does not name (deleted history, another workspace)', async () => {
    streamIntake(started('gone', 0));
    commitStream();
    await loadStream('w1', async () => ({ entries: [line('a', 0)] }));
    expect(useStream.getState().entries.map((e) => e.sessionId)).toEqual(['a']);
  });

  it('a workspace switch clears and reloads', async () => {
    await loadStream('w1', async () => ({ entries: [line('a', 0)] }));
    useStream.setState({ paused: true });
    let answer!: (v: { entries: StreamEntry[] }) => void;
    const loading = loadStream('w2', () => new Promise((r) => (answer = r)));
    expect(useStream.getState()).toMatchObject({ workspaceId: 'w2', entries: [], paused: false, status: 'loading' });
    answer({ entries: [line('z', 0)] });
    await loading;
    expect(useStream.getState().entries.map((e) => e.sessionId)).toEqual(['z']);
  });

  it('an answer for a workspace no longer open is ignored', async () => {
    let answer!: (v: { entries: StreamEntry[] }) => void;
    const first = loadStream('w1', () => new Promise((r) => (answer = r)));
    resetStream('w2');
    answer({ entries: [line('a', 0)] });
    await first;
    expect(useStream.getState().entries).toHaveLength(0);
  });

  it('says when loading failed', async () => {
    await loadStream('w1', async () => {
      throw new Error('host gone');
    });
    expect(useStream.getState()).toMatchObject({ status: 'error', error: 'host gone' });
  });
});

describe('pause (WA-16)', () => {
  it('counts unseen lines that pass the filter, and resuming clears it', () => {
    for (let i = 0; i < 3; i++) streamIntake(started('a', i));
    commitStream();
    setPaused(true);
    const after = useStream.getState().pausedAfter;
    expect(after).toBe(useStream.getState().entries.at(-1)!.id);
    for (let i = 3; i < 7; i++) streamIntake(started(i % 2 ? 'a' : 'b', i));
    commitStream();
    const all = () => true;
    const s = useStream.getState();
    expect(unseenCount(s.entries, s.pausedAfter, defaultStreamFilter(), all)).toBe(4);
    expect(unseenCount(s.entries, s.pausedAfter, { ...defaultStreamFilter(), sessions: ['b'] }, all)).toBe(2);
    expect(unseenCount(s.entries, s.pausedAfter, defaultStreamFilter(), (id) => id === 'a')).toBe(2);
    expect(unseenCount(s.entries, s.pausedAfter, { ...defaultStreamFilter(), chip: 'edits' }, all)).toBe(0);
    setPaused(false);
    expect(useStream.getState()).toMatchObject({ paused: false, pausedAfter: 0 });
  });
});

describe('wording and storage (WA-16)', () => {
  it('filters round-trip per workspace, without the text', () => {
    expect(streamFilterKey('w1')).toBe('ade.observe.streamFilter.w1');
    const f = { chip: 'failures' as const, sessions: ['a', 'b'], reads: true };
    expect(parseStreamFilter(serialiseStreamFilter(f))).toEqual(f);
    expect(serialiseStreamFilter({ ...f, text: 'secret' } as never)).not.toContain('secret');
    for (const raw of [null, '', 'nope', '{"chip":"bogus","sessions":"x","reads":"yes"}']) expect(parseStreamFilter(raw)).toEqual({ chip: 'all', sessions: [], reads: false });
  });

  it('a stored pick of a session that no longer exists does not empty the stream', () => {
    const f = { ...defaultStreamFilter(), sessions: ['gone'] };
    const known = (id: string) => id === 'live';
    // Before the fix the list kept filtering by "gone" while the menu said "Sessions: all".
    expect(liveFilter(f, known).sessions).toEqual([]);
    expect(liveFilter({ ...f, sessions: ['gone', 'live'] }, known).sessions).toEqual(['live']);
    const same = { ...f, sessions: ['live'] };
    expect(liveFilter(same, known)).toBe(same);
  });

  it('counts, clocks and the new-lines button', () => {
    expect(countLine(42, 380)).toBe('42 of 380 lines');
    expect(countLine(380, 380)).toBe('380 lines');
    expect(countLine(1, 1)).toBe('1 line');
    expect(newLines(12)).toBe('12 new lines');
    expect(newLines(1)).toBe('1 new line');
    expect(clockOf('nonsense')).toBe('--:--:--');
    expect(clockOf(new Date(2026, 11, 1, 9, 5, 7).toISOString())).toBe('09:05:07');
  });
});

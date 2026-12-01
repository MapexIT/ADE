import type { DistributiveOmit, NewSessionEvent, SessionEvent } from '@ade/contracts';
import { applyStepAll, emptySteps, stepsFrom, type Step } from '@ade/session-core';
import { describe, expect, it } from 'vitest';
import {
  clockText,
  diffStat,
  durationWords,
  matchesFilter,
  replayIdle,
  replayReducer,
  shownCount,
  stepDurationWords,
  tailLines,
  turnEndLine,
  turnHeading,
  usageWords,
  type ReplayAction,
  type ReplayState,
} from '../src/renderer/src/lib/steps.ts';

const step = (over: Partial<Step>): Step => ({
  id: '0:1',
  turnIndex: 0,
  n: 1,
  kind: 'read',
  title: 'Read',
  target: null,
  startedAt: 0,
  endedAt: 1000,
  startKnown: true,
  waitedMs: 0,
  waitingSince: null,
  state: 'done',
  result: null,
  itemKey: null,
  toolCallId: null,
  terminalId: null,
  parentToolCallId: null,
  agentType: null,
  childSteps: 0,
  ...over,
});

describe('Now strip words (WA-14)', () => {
  it('clocks and durations', () => {
    expect(clockText(7_400)).toBe('0:07');
    expect(clockText(64_000)).toBe('1:04');
    expect(clockText(3_723_000)).toBe('1:02:03');
    expect(durationWords(300)).toBe('under 1 s');
    expect(durationWords(2_000)).toBe('2 s');
    expect(durationWords(64_000)).toBe('1 min 4 s');
    expect(durationWords(240_000)).toBe('4 min');
    expect(stepDurationWords(step({ startKnown: false }), 0)).toBe('duration not recorded');
  });

  it('usage wording for the four cases', () => {
    expect(usageWords({ used: 124_000, size: 200_000, costUsd: 0.42 })).toBe('Context 62% · $0.42');
    expect(usageWords({ used: 124_000, size: 200_000, costUsd: null })).toBe('Context 62%');
    expect(usageWords({ used: null, size: null, costUsd: 0.42 })).toBe('$0.42');
    expect(usageWords({ used: null, size: null, costUsd: null })).toBe('Usage not reported');
    expect(usageWords(null)).toBe('Usage not reported');
  });

  it('turn lines', () => {
    const t = { index: 2, turnId: 't', startedAt: 0, endedAt: 252_000, stopReason: 'end_turn', steps: 27, cut: false };
    expect(turnEndLine(t)).toBe('Turn 3 finished · 27 steps · 4 min 12 s');
    expect(turnEndLine({ ...t, stopReason: 'cancelled' })).toBe('Turn 3 cancelled · 27 steps · 4 min 12 s');
    expect(turnEndLine({ ...t, stopReason: 'error' })).toBe('Turn 3 stopped with an error · 27 steps · 4 min 12 s');
    expect(turnHeading(t, 0)).toBe('Turn 3 · 27 steps · 4 min 12 s · Finished');
    expect(turnHeading({ ...t, endedAt: null, steps: 14 }, 125_000)).toBe('Turn 3 · 14 steps so far · 2 min 5 s');
  });
});

describe('the live tail (WA-14)', () => {
  it('keeps the last three non-empty lines of long text', () => {
    const text = Array.from({ length: 500 }, (_, i) => `line ${i}`).join('\n') + '\n\n';
    expect(tailLines(text)).toEqual(['line 497', 'line 498', 'line 499']);
  });

  it('removes colour codes and keeps what a carriage return redrew', () => {
    const text = '\x1b[32m✓ auth (4)\x1b[0m\r\n\x1b[31m✗ api > returns 401\x1b[0m\nprogress 10%\rprogress 50%\rprogress 90%\n';
    expect(tailLines(text)).toEqual(['✓ auth (4)', '✗ api > returns 401', 'progress 90%']);
  });
});

describe('filters (WA-14)', () => {
  it('narrow by kind, failure and waits', () => {
    const steps = [
      step({ kind: 'edit' }),
      step({ kind: 'delete' }),
      step({ kind: 'command', state: 'failed' }),
      step({ kind: 'read', waitedMs: 2000 }),
      step({ kind: 'approval' }),
      step({ kind: 'writing' }),
    ];
    const count = (f: Parameters<typeof matchesFilter>[1]) => steps.filter((s) => matchesFilter(s, f)).length;
    expect(count('all')).toBe(6);
    expect(count('edits')).toBe(2);
    expect(count('commands')).toBe(1);
    expect(count('failed')).toBe(1);
    expect(count('waited')).toBe(2);
    expect(shownCount(12, 27)).toBe('12 of 27 steps');
    expect(shownCount(27, 27)).toBe('27 steps');
    expect(shownCount(1, 1)).toBe('1 step');
  });
});

describe('replay controller (WA-14)', () => {
  const run = (actions: ReplayAction[], total: number) => {
    const seen: (number | null)[] = [];
    let s: ReplayState = replayIdle();
    for (const a of actions) {
      s = replayReducer(s, a, total);
      seen.push(s.cursor);
    }
    return { s, seen };
  };

  it('plays every step in order and stops on the last', () => {
    const { s, seen } = run([{ type: 'play' }, { type: 'tick' }, { type: 'tick' }, { type: 'tick' }, { type: 'tick' }], 4);
    expect(seen).toEqual([0, 1, 2, 3, 3]);
    expect(s.playing).toBe(false);
  });

  it('stops when asked and resumes from the step shown', () => {
    const { s, seen } = run([{ type: 'play' }, { type: 'tick' }, { type: 'stop' }, { type: 'tick' }, { type: 'play' }], 5);
    expect(seen).toEqual([0, 1, 1, 1, 1]);
    expect(s.playing).toBe(true);
  });

  it('previous, next, seek and latest', () => {
    const { seen } = run([{ type: 'previous' }, { type: 'previous' }, { type: 'next' }, { type: 'seek', index: 99 }, { type: 'latest' }, { type: 'next' }], 5);
    expect(seen).toEqual([4, 3, 4, 4, null, 0]);
  });
});

describe('edit line counts (WA-14)', () => {
  it('counts added and removed lines, and says large change past the limit', () => {
    expect(diffStat('a', [{ type: 'diff', path: 'x', oldText: 'a\nb\nc', newText: 'a\nB\nc\nd' }])).toBe('+2 −1');
    expect(diffStat('b', [{ type: 'diff', path: 'x', oldText: null, newText: 'one\ntwo' }])).toBe('+2 −0');
    expect(diffStat('c', [{ type: 'text', text: 'no diff' }])).toBeNull();
    expect(diffStat('d', [{ type: 'diff', path: 'x', oldText: null, newText: 'x\n'.repeat(2500) }])).toBe('large change');
  });
});

describe('fold budget (WA-14)', () => {
  const T0 = Date.parse('2026-12-01T10:00:00.000Z');
  it.skipIf(!process.env.ADE_BENCH)('folds 8 sessions at 20 merged events a second for 60 s in under 150 ms', () => {
    const batches: SessionEvent[][][] = [];
    for (let s = 0; s < 8; s++) {
      let seq = 0;
      const ev = (ms: number, e: DistributiveOmit<NewSessionEvent, 'sessionId'>) => ({ ...e, sessionId: `s${s}`, seq: seq++, ts: new Date(T0 + ms).toISOString() }) as SessionEvent;
      const frames: SessionEvent[][] = [[ev(0, { type: 'turn.started', turnId: 't', index: 0 })]];
      for (let i = 0; i < 1200; i++) {
        const ms = i * 50;
        const m = Math.floor(i / 20);
        frames.push(
          i % 20 === 19
            ? [ev(ms, { type: 'agent.message', messageId: `m${m}`, text: 'x' }), ev(ms, { type: 'tool.call', toolCallId: `c${i}`, title: 'Read', kind: 'read', status: 'completed', content: [], locations: [] })]
            : [ev(ms, { type: 'agent.message.chunk', messageId: `m${m}`, text: 'word ' })],
        );
      }
      batches.push(frames);
    }
    const started = performance.now();
    for (const frames of batches) frames.reduce((f, batch) => applyStepAll(f, batch), emptySteps());
    expect(performance.now() - started).toBeLessThan(150);
    expect(stepsFrom(batches[0]!.flat()).steps.length).toBeGreaterThan(100);
  });
});

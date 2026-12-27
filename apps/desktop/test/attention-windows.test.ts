import { ATTENTION_WINDOW_CHOICES, AttentionWindowMinutes, parseSetting, ATTENTION_WINDOW_SETTING, readAttentionWindow } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import { countGroups, heldGroup, holds, nextBoundary, NOTIFY_KINDS, summarise, type NotifyKind } from '../src/host/attention-windows.ts';

const at = (h: number, m: number, s = 0, day = 19) => new Date(2026, 11, day, h, m, s).getTime();

describe('AP-17 classification', () => {
  it('classifies every notification kind explicitly', () => {
    const blocking: NotifyKind[] = [
      'permission',
      'question',
      'plan-review',
      'workflow-gate',
      'workflow-paused',
      'setup-failed',
      'start-failed',
      'session-failed',
      'turn-failed',
      'usage-limit',
      'loop-stopped',
      'loop-suspected',
      'context-nearly-full',
      'fence-breach',
      'file-overlap',
      'loop-paused',
    ];
    const held: Record<string, string> = {
      'turn-finished': 'session',
      'turn-receipt': 'notice',
      'workflow-started': 'notice',
      'plan-wave-ready': 'notice',
      'crosstalk-note': 'notice',
      'sentinel-started': 'sentinel',
      'review-request': 'review-request',
      'pull-request': 'pull-request',
      'loop-done': 'session',
    };
    for (const k of blocking) expect(heldGroup(k), k).toBeNull();
    for (const [k, g] of Object.entries(held)) expect(heldGroup(k), k).toBe(g);
    // Nothing is left out: every kind is in one of the two lists above.
    expect(Object.keys(NOTIFY_KINDS).sort()).toEqual([...blocking, ...Object.keys(held)].sort());
  });

  it('treats an unknown or missing kind as blocking', () => {
    expect(heldGroup(undefined)).toBeNull();
    expect(heldGroup('')).toBeNull();
    expect(heldGroup('something-new')).toBeNull();
    expect(heldGroup('toString')).toBeNull();
    expect(heldGroup('__proto__')).toBeNull();
  });

  it('holds only non-blocking kinds, and only while on', () => {
    expect(holds('turn-finished', 30)).toBe(true);
    expect(holds('turn-finished', 0)).toBe(false);
    expect(holds('permission', 30)).toBe(false);
    expect(holds(undefined, 30)).toBe(false);
  });
});

describe('AP-17 window boundaries', () => {
  it('aligns to the clock', () => {
    expect(nextBoundary(at(14, 7), 30)).toBe(at(14, 30));
    expect(nextBoundary(at(14, 31), 30)).toBe(at(15, 0));
    expect(nextBoundary(at(14, 7), 15)).toBe(at(14, 15));
    expect(nextBoundary(at(14, 59, 59), 15)).toBe(at(15, 0));
    expect(nextBoundary(at(14, 7), 60)).toBe(at(15, 0));
    expect(nextBoundary(at(13, 7), 120)).toBe(at(14, 0));
    expect(nextBoundary(at(14, 0), 120)).toBe(at(16, 0));
  });

  it('is strictly after now, also exactly on a boundary', () => {
    expect(nextBoundary(at(14, 30), 30)).toBe(at(15, 0));
    expect(nextBoundary(at(14, 30) + 1, 30)).toBe(at(15, 0));
    expect(nextBoundary(at(14, 30) - 1, 30)).toBe(at(14, 30));
  });

  it('rolls over midnight', () => {
    expect(nextBoundary(at(23, 45), 30)).toBe(at(0, 0, 0, 20));
    expect(nextBoundary(at(23, 1), 120)).toBe(at(0, 0, 0, 20));
  });
});

describe('AP-17 summary', () => {
  it('says it in one line, sessions first', () => {
    const s = summarise(['pull-request', 'turn-finished', 'turn-finished', 'crosstalk-note', 'pull-request', 'turn-finished']);
    expect(s.title).toBe('6 updates');
    expect(s.body).toBe('3 sessions finished, 2 pull requests changed, 1 notice');
    expect(s.line).toBe('6 updates: 3 sessions finished, 2 pull requests changed, 1 notice');
  });

  it('uses the singular', () => {
    expect(summarise(['review-request']).line).toBe('1 update: 1 review request');
    expect(summarise(['sentinel-started', 'sentinel-started']).line).toBe('2 updates: 2 Sentinel updates');
    expect(summarise([]).line).toBe('0 updates');
  });

  it('counts an item of a kind it no longer knows as a notice', () => {
    expect(countGroups(['gone'])).toEqual({ notice: 1 });
  });
});

describe('AP-17 setting', () => {
  it('accepts off and the four periods only', () => {
    for (const m of ATTENTION_WINDOW_CHOICES) expect(AttentionWindowMinutes.safeParse(m).success).toBe(true);
    for (const bad of [1, 45, -15, 15.5, '30', null]) expect(parseSetting(ATTENTION_WINDOW_SETTING, bad).ok).toBe(false);
    expect(readAttentionWindow(30)).toBe(30);
    expect(readAttentionWindow('x')).toBe(0);
    expect(readAttentionWindow(undefined)).toBe(0);
  });
});

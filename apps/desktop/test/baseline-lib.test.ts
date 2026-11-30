import { describe, expect, it } from 'vitest';
import { progressLine, reuseLine } from '../src/renderer/src/lib/baseline-words.ts';

describe('RV-20 baseline words', () => {
  it('says what a base run is doing', () => {
    expect(progressLine({ state: 'setup', name: 'lint' }, false)).toBe('Preparing a copy of the base (setup)...');
    expect(progressLine({ state: 'running', name: 'lint' }, false)).toBe('Running lint on the base...');
    expect(progressLine({ state: 'queued', name: 'lint' }, true)).toBe('Waiting for another base run');
    expect(progressLine({ state: 'queued', name: 'lint' }, false)).toBe('Waiting to run lint on the base');
    expect(progressLine({ state: 'idle', name: 'lint' }, false)).toBe('');
  });

  it('says when a result was made and whether it is reused', () => {
    const base = { status: 'ran' as const, exitCode: 1, runId: 'r', checkedAt: '2026-11-30T10:00:00.000Z', fromSessionId: 's2', detail: null };
    expect(reuseLine(base, '2026-11-30T12:05:00.000Z')).toBe('Checked 2 h 5 min ago for another session');
    expect(reuseLine({ ...base, fromSessionId: null }, '2026-11-30T10:00:30.000Z')).toBe('Checked 30 s ago');
  });
});

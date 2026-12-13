import { describe, expect, it } from 'vitest';
import { waitingWords } from '../src/renderer/src/lib/waiting.ts';

describe('UI-R6 waiting time', () => {
  const since = '2026-12-13T10:00:00.000Z';
  const at = (ms: number) => Date.parse(since) + ms;
  it('says how long a request has waited, in minutes and hours', () => {
    expect(waitingWords(since, at(30_000))).toBe('Waiting under a minute');
    expect(waitingWords(since, at(3 * 60_000 + 5_000))).toBe('Waiting 3 min');
    expect(waitingWords(since, at(60 * 60_000))).toBe('Waiting 1 h');
    expect(waitingWords(since, at(72 * 60_000))).toBe('Waiting 1 h 12 min');
  });
  it('never goes negative or breaks on a bad time', () => {
    expect(waitingWords(since, at(-5_000))).toBe('Waiting under a minute');
    expect(waitingWords('not a time', at(0))).toBe('Waiting under a minute');
  });
});

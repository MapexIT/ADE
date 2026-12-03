import { describe, expect, it } from 'vitest';
import { FIT_MAX, fitLevel } from '../src/renderer/src/lib/topbar-fit.ts';

describe('top bar fit', () => {
  it('picks the smallest level that fits and tries the levels in order', () => {
    const tried: number[] = [];
    expect(fitLevel((l) => (tried.push(l), l >= 2))).toBe(2);
    expect(tried).toEqual([0, 1, 2]);
  });

  it('stays at 0 when everything fits', () => {
    expect(fitLevel(() => true)).toBe(0);
  });

  it('ends at the most compact level when nothing fits, without measuring it', () => {
    const tried: number[] = [];
    expect(fitLevel((l) => (tried.push(l), false))).toBe(FIT_MAX);
    expect(tried).toEqual([0, 1, 2, 3, 4]);
  });
});

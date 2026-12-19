import { describe, expect, it } from 'vitest';
import { meterFill, rateWords, READING_IDLE_MS, readingActive, reviewNextLabel } from '../src/renderer/src/lib/reading-clock.ts';

describe('PL-21 reading clock', () => {
  const now = 1_000_000;
  it('counts only with the window focused, shown and the user active lately', () => {
    expect(readingActive({ focused: true, visible: true, lastInput: now - 1000, now })).toBe(true);
    expect(readingActive({ focused: true, visible: true, lastInput: now - READING_IDLE_MS, now })).toBe(true);
    expect(readingActive({ focused: true, visible: true, lastInput: now - READING_IDLE_MS - 1, now })).toBe(false);
    expect(readingActive({ focused: false, visible: true, lastInput: now, now })).toBe(false);
    expect(readingActive({ focused: true, visible: false, lastInput: now, now })).toBe(false);
  });
});

describe('PL-21 meter', () => {
  it('fills to the share of the budget, full when over', () => {
    expect(meterFill(0, 60)).toBe(0);
    expect(meterFill(30, 60)).toBe(0.5);
    expect(meterFill(90, 60)).toBe(1);
    expect(meterFill(10, 0)).toBe(0);
  });
  it('says how the estimate is made', () => {
    expect(rateWords({ linesPerMinute: 8, samples: 0, learnt: false })).toBe('Estimated at 8 lines a minute until ADE has seen you review');
    expect(rateWords({ linesPerMinute: 17.53, samples: 1, learnt: true })).toBe('Estimated at your reading rate, 17.5 lines a minute (learnt from 1 review stretch on this computer)');
    expect(rateWords({ linesPerMinute: 12, samples: 3, learnt: true })).toContain('3 review stretches');
  });
  it('names the next session and why', () => {
    expect(reviewNextLabel('Fix login', 'Oldest finished of the sessions waiting for review')).toBe('Next: Fix login · Oldest finished of the sessions waiting for review');
  });
});

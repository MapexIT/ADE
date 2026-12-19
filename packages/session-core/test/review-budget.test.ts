import type { ReviewWaiting } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import {
  budgetState,
  budgetWords,
  DEFAULT_READING_RATE,
  fileWeight,
  holdsNewSessions,
  isLockfile,
  learnRate,
  MAX_RATE,
  MAX_SAMPLE_SECONDS,
  measureSession,
  MIN_RATE,
  minutesFor,
  minutesWords,
  MOVE_SKIM_LINES,
  reviewNext,
  SKIM_FILE_CAP,
  wholeMinutes,
  type ChangedFileLines,
} from '../src/review-budget.ts';

const file = (path: string, add: number, del: number, over: Partial<ChangedFileLines> = {}): ChangedFileLines => ({
  path,
  status: 'modified',
  additions: add,
  deletions: del,
  additionsIgnoringSpace: add,
  deletionsIgnoringSpace: del,
  ...over,
});

describe('isLockfile', () => {
  it.each(['pnpm-lock.yaml', 'apps/web/package-lock.json', 'Cargo.lock', 'sub\\yarn.lock', 'go.sum', 'GEMFILE.LOCK', 'deps.lock', 'gradle.lockfile'])('%s is a lockfile', (p) => {
    expect(isLockfile(p)).toBe(true);
  });
  it.each(['src/lock.ts', 'package.json', 'locked/readme.md', 'lockfile.md'])('%s is not', (p) => {
    expect(isLockfile(p)).toBe(false);
  });
});

describe('fileWeight', () => {
  it('reads every changed line of an ordinary file', () => {
    expect(fileWeight(file('a.ts', 30, 10))).toEqual({ lines: 40, skimLines: 0 });
  });
  it('skims whitespace-only lines', () => {
    expect(fileWeight(file('a.ts', 30, 30, { additionsIgnoringSpace: 5, deletionsIgnoringSpace: 5 }))).toEqual({ lines: 10, skimLines: 50 });
  });
  it('skims a lockfile, capped', () => {
    expect(fileWeight(file('pnpm-lock.yaml', 100, 20))).toEqual({ lines: 0, skimLines: 120 });
    expect(fileWeight(file('pnpm-lock.yaml', 5000, 3000))).toEqual({ lines: 0, skimLines: SKIM_FILE_CAP });
  });
  it('skims a pure move and a binary file at a fixed cost', () => {
    expect(fileWeight(file('b.ts', 0, 0, { status: 'renamed' }))).toEqual({ lines: 0, skimLines: MOVE_SKIM_LINES });
    expect(fileWeight(file('logo.png', 0, 0, { status: 'binary' }))).toEqual({ lines: 0, skimLines: MOVE_SKIM_LINES });
  });
  it('reads what a rename changed', () => {
    expect(fileWeight(file('b.ts', 4, 2, { status: 'renamed' }))).toEqual({ lines: 6, skimLines: 0 });
  });
  it('never counts more meaningful lines than changed ones', () => {
    expect(fileWeight(file('a.ts', 3, 0, { additionsIgnoringSpace: 9, deletionsIgnoringSpace: 9 }))).toEqual({ lines: 3, skimLines: 0 });
  });
});

describe('measureSession', () => {
  it('leaves out reviewed files and counts them for learning', () => {
    const m = measureSession([file('a.ts', 10, 0), file('b.ts', 20, 0), file('yarn.lock', 100, 0)], new Set(['b.ts']));
    expect(m.waiting).toEqual({ lines: 10, skimLines: 100, files: 2 });
    expect(m.reviewedWeighted).toBe(20);
  });
  it('skips files with nothing to read', () => {
    expect(measureSession([file('a.ts', 0, 0)], new Set()).waiting.files).toBe(0);
  });
  it('is the same for the same input', () => {
    const files = [file('a.ts', 7, 3), file('z.lock', 9, 0)];
    expect(measureSession(files, new Set())).toEqual(measureSession([...files], new Set()));
  });
});

describe('minutes', () => {
  it('reads at the rate, skim lines twenty times faster', () => {
    expect(minutesFor({ lines: 80, skimLines: 0 }, DEFAULT_READING_RATE)).toBe(10);
    expect(minutesFor({ lines: 0, skimLines: 160 }, DEFAULT_READING_RATE)).toBe(1);
  });
  it('rounds up to whole minutes', () => {
    expect(wholeMinutes(0)).toBe(0);
    expect(wholeMinutes(0.1)).toBe(1);
    expect(wholeMinutes(3)).toBe(3);
    expect(wholeMinutes(3.0000000001)).toBe(3);
    expect(wholeMinutes(3.2)).toBe(4);
  });
  it('says minutes in words', () => {
    expect(minutesWords(0)).toBe('None');
    expect(minutesWords(0.5)).toBe('Under a minute');
    expect(minutesWords(25)).toBe('About 25 min');
    expect(minutesWords(60)).toBe('About 1 h');
    expect(minutesWords(95)).toBe('About 1 h 35 min');
  });
});

describe('learnRate', () => {
  it('ignores stretches too short or with too few lines', () => {
    expect(learnRate(DEFAULT_READING_RATE, 30, 200)).toBe(DEFAULT_READING_RATE);
    expect(learnRate(DEFAULT_READING_RATE, 600, 10)).toBe(DEFAULT_READING_RATE);
  });
  it('takes the first stretch as it is', () => {
    expect(learnRate(DEFAULT_READING_RATE, 300, 100)).toEqual({ linesPerMinute: 20, samples: 1 });
  });
  it('moves a quarter of the way after that', () => {
    expect(learnRate({ linesPerMinute: 20, samples: 1 }, 600, 100)).toEqual({ linesPerMinute: 17.5, samples: 2 });
  });
  it('stays within bounds', () => {
    expect(learnRate(DEFAULT_READING_RATE, 60, 100_000).linesPerMinute).toBe(MAX_RATE);
    expect(learnRate(DEFAULT_READING_RATE, 3000, 20).linesPerMinute).toBe(MIN_RATE);
  });
  it('does not count reading time past the cap', () => {
    expect(learnRate(DEFAULT_READING_RATE, MAX_SAMPLE_SECONDS * 4, 450).linesPerMinute).toBe(10);
  });
});

describe('budget state', () => {
  it('is off, within or over', () => {
    expect(budgetState({ mode: 'off', minutes: 60 }, 500)).toBe('off');
    expect(budgetState({ mode: 'warn', minutes: 60 }, 60)).toBe('within');
    expect(budgetState({ mode: 'warn', minutes: 60 }, 61)).toBe('over');
  });
  it('holds only in Hold mode and over budget', () => {
    expect(holdsNewSessions({ mode: 'hold', minutes: 60 }, 'over')).toBe(true);
    expect(holdsNewSessions({ mode: 'hold', minutes: 60 }, 'within')).toBe(false);
    expect(holdsNewSessions({ mode: 'warn', minutes: 60 }, 'over')).toBe(false);
  });
  it('says the state in words', () => {
    expect(budgetWords('off', { mode: 'off', minutes: 60 }, 0)).toBe('No review waiting · no budget set');
    expect(budgetWords('off', { mode: 'off', minutes: 60 }, 12)).toBe('12 min of review waiting · no budget set');
    expect(budgetWords('within', { mode: 'warn', minutes: 60 }, 25)).toBe('Within budget · 25 of 60 min');
    expect(budgetWords('over', { mode: 'warn', minutes: 60 }, 75)).toBe('Over budget · 75 of 60 min');
    expect(budgetWords('over', { mode: 'hold', minutes: 60 }, 75)).toBe('Over budget · 75 of 60 min · new sessions wait');
  });
});

describe('reviewNext', () => {
  const w = (sessionId: string, minutes: number, finishedAt: string | null): ReviewWaiting => ({ sessionId, minutes, finishedAt, lines: 0, skimLines: 0, files: 1 });
  it('is null with nothing waiting', () => {
    expect(reviewNext([])).toBeNull();
    expect(reviewNext([w('a', 0, null)])).toBeNull();
  });
  it('names the only session', () => {
    expect(reviewNext([w('a', 3, null)])).toEqual({ sessionId: 'a', reason: 'largest-share', words: 'The only finished session waiting for review' });
  });
  it('takes the session holding half or more of the waiting review', () => {
    expect(reviewNext([w('a', 10, '2026-01-01T00:00:00Z'), w('b', 30, '2026-01-02T00:00:00Z')])).toEqual({ sessionId: 'b', reason: 'largest-share', words: 'Largest share of the waiting review (75%)' });
  });
  it('otherwise takes the oldest finished', () => {
    const next = reviewNext([w('a', 10, '2026-01-03T00:00:00Z'), w('b', 12, '2026-01-02T00:00:00Z'), w('c', 11, '2026-01-01T00:00:00Z')]);
    expect(next).toEqual({ sessionId: 'c', reason: 'oldest-finished', words: 'Oldest finished of the sessions waiting for review' });
  });
  it('puts unknown finish times last and breaks ties by id', () => {
    expect(reviewNext([w('b', 10, null), w('a', 10, null), w('c', 10, '2026-01-01T00:00:00Z')])?.sessionId).toBe('c');
    expect(reviewNext([w('b', 10, null), w('a', 10, null), w('c', 10, null)])?.sessionId).toBe('a');
  });
});

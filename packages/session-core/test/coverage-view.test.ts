import { describe, expect, it } from 'vitest';
import type { CoverageResult } from '@ade/contracts';
import {
  askForTestsText,
  citedCodeNote,
  coverageLandWarning,
  latestCoverage,
  oldTestsSentence,
  restoredSentence,
  summarySentence,
  turnSentence,
  type CoverageEvent,
} from '../src/coverage-view.ts';

let seq = 0;
function event(over: Partial<CoverageEvent>): CoverageEvent {
  return {
    sessionId: 's',
    seq: seq++,
    ts: '2026-12-11T10:00:00.000Z',
    type: 'coverage.measured',
    mode: 'coverage',
    commit: 'c1',
    tree: 't1',
    configId: 'cfg',
    name: 'test',
    report: 'coverage/lcov.info',
    format: 'lcov',
    status: 'measured',
    reason: null,
    exitCode: 0,
    durationMs: 1200,
    files: [],
    notInReport: [],
    turns: [],
    restored: [],
    removed: [],
    ...over,
  };
}

const sixUntested = event({
  files: [
    { path: 'src/math.js', measured: [[1, 12]], untested: [[7, 12]] },
    { path: 'src/b.js', measured: [[1, 2]], untested: [] },
  ],
  turns: [{ kind: 'agent', turnIndex: 0, untested: 6 }],
});

describe('latestCoverage', () => {
  it('derives totals and says out of date when the tree moved', () => {
    const { coverage } = latestCoverage([sixUntested], 't1');
    expect(coverage).toMatchObject({ added: 14, tested: 8, outOfDate: false });
    expect(coverage!.files[0]).toMatchObject({ path: 'src/math.js', measured: 12, untestedCount: 6 });
    expect(latestCoverage([sixUntested], 't2').coverage!.outOfDate).toBe(true);
  });

  it('compares the old-tests run with the coverage run of the same tree', () => {
    const cov = event({ files: [{ path: 'src/math.js', measured: [[1, 12]], untested: [] }] });
    const old = event({ mode: 'old-tests', files: [{ path: 'src/math.js', measured: [[1, 12]], untested: [[7, 12]] }], removed: ['test/new.test.js'] });
    const later = event({ tree: 't2', files: [] });
    const { oldTests } = latestCoverage([cov, old, later], 't2');
    expect(oldTests).toMatchObject({ comparable: true, total: 6, outOfDate: true, removed: ['test/new.test.js'] });
    expect(oldTests!.onlyNew).toEqual([{ path: 'src/math.js', lines: [[7, 12]], count: 6 }]);
    expect(oldTestsSentence(oldTests!)).toBe('Run only by tests this session wrote: 6 lines in 1 file');
    expect(restoredSentence(oldTests!)).toBe('The old-tests run left out 1 test file this session added.');
  });

  it('cannot compare without a coverage run of the same tree', () => {
    const old = event({ mode: 'old-tests', tree: 't9' });
    const { oldTests } = latestCoverage([sixUntested, old], 't9');
    expect(oldTests!.comparable).toBe(false);
    expect(oldTestsSentence(oldTests!)).toBe('Run coverage on the same checkpoint to compare with the old tests');
  });
});

describe('sentences', () => {
  const r = latestCoverage([sixUntested], 't1').coverage!;

  it('says the summary, never a percentage, and each state in words', () => {
    expect(summarySentence(r)).toBe('Added lines run by tests: 8 of 14 · 6 never ran in 1 file');
    expect(summarySentence({ ...r, tested: 14 })).toBe('Added lines run by tests: 14 of 14 · every added line ran');
    expect(summarySentence({ ...r, status: 'not-found' })).toBe('No coverage report found at coverage/lcov.info');
    expect(summarySentence({ ...r, status: 'not-found' }, true)).toBe('No coverage report found at coverage/lcov.info (or the other usual places)');
    expect(summarySentence({ ...r, status: 'could-not-run', reason: 'setup failed (exit 1)' })).toBe('Could not run: setup failed (exit 1)');
    expect(summarySentence({ ...r, added: 0, tested: 0 })).toBe('No added line is code the report counts');
  });

  it('says the split by turn', () => {
    expect(turnSentence({ kind: 'agent', turnIndex: 4, untested: 22 })).toBe('Turn 5 added 22 that never ran');
    expect(turnSentence({ kind: 'user', turnIndex: null, untested: 2 })).toBe('You added 2 that never ran');
    expect(turnSentence({ kind: 'unknown', turnIndex: null, untested: 1 })).toBe('Turn unknown: 1 never ran');
  });

  it('drafts Ask for tests with files and line ranges', () => {
    expect(askForTestsText({ coverage: r, oldTests: null })).toBe(
      'These lines you added never ran when the tests ran with coverage (test, coverage/lcov.info). Please add tests that run them:\n- src/math.js: lines 7-12',
    );
    expect(askForTestsText({ coverage: { ...r, files: [] }, oldTests: null })).toBe('');
  });

  it('gives the land confirmation one sentence, or none', () => {
    expect(coverageLandWarning({ coverage: r, oldTests: null })).toBe('6 added lines never ran in the coverage run.');
    expect(coverageLandWarning({ coverage: { ...r, outOfDate: true }, oldTests: null })).toBe('6 added lines never ran in the coverage run (measured on an earlier checkpoint).');
    expect(coverageLandWarning({ coverage: { ...r, tested: 14 }, oldTests: null })).toBeNull();
    expect(coverageLandWarning({ coverage: { ...r, status: 'not-found' }, oldTests: null })).toBeNull();
    expect(coverageLandWarning(null)).toBeNull();
  });
});

describe('cited code note (RV-24)', () => {
  const r: CoverageResult = latestCoverage([sixUntested], 't1').coverage!;
  it('notes cited lines that never ran', () => {
    expect(citedCodeNote({ kind: 'code', file: 'src/math.js', from: 7, to: 12 }, r)).toBe('All 6 of these lines never ran in the coverage run.');
    expect(citedCodeNote({ kind: 'code', file: './src/math.js', from: 5, to: 8 }, r)).toBe('2 of these lines never ran in the coverage run.');
    expect(citedCodeNote({ kind: 'code', file: 'src/math.js', from: 9, to: 9 }, r)).toBe('This line never ran in the coverage run.');
    expect(citedCodeNote({ kind: 'code', file: 'src/math.js', from: 1, to: 3 }, r)).toBeNull();
    expect(citedCodeNote({ kind: 'test', file: 'a.test.js', name: 'x' }, r)).toBeNull();
    expect(citedCodeNote({ kind: 'code', file: 'src/math.js', from: 7, to: 7 }, null)).toBeNull();
  });
});

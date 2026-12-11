import { describe, expect, it } from 'vitest';
import { countText, duration, formatReport, MARKER, readPlaywrightJson, readVitestJson, trimMessage } from '../pr-report/format.mjs';

const RUN = { sha: 'abcdef1234567', branch: 'feat/x', os: 'Windows 10.0.26300 (x64)', node: 'v24.1.0', at: '2026-12-11 14:03 UTC' };

describe('local test report', () => {
  it('says durations and counts in words', () => {
    expect(duration(41_200)).toBe('41 s');
    expect(duration(125_000)).toBe('2 min 5 s');
    expect(countText({ passed: 3120, failed: 0, skipped: 0 })).toBe('3,120 passed');
    expect(countText({ passed: 10, failed: 2, skipped: 1 })).toBe('10 passed, 2 failed, 1 skipped');
  });

  it('formats a passing run as a table with the commit and machine', () => {
    const body = formatReport(
      [
        { label: 'Typecheck', ok: true, ms: 40_000 },
        { label: 'Unit and integration (Vitest)', ok: true, ms: 300_000, counts: { passed: 12, failed: 0, skipped: 0 } },
      ],
      RUN,
    );
    expect(body.startsWith(MARKER)).toBe(true);
    expect(body).toContain('## Local test results: all passed');
    expect(body).toContain('Commit `abcdef1` on `feat/x` · Windows 10.0.26300 (x64) · Node v24.1.0');
    expect(body).toContain('| Typecheck | Passed | 40 s |');
    expect(body).toContain('| Unit and integration (Vitest) | Passed: 12 passed | 5 min 0 s |');
    expect(body).not.toContain('<details>');
  });

  it('lists failures in a fold, with fences made safe', () => {
    const body = formatReport(
      [{ label: 'Vitest', ok: false, ms: 1000, counts: { passed: 1, failed: 1, skipped: 0 }, failures: [{ file: 'a.test.ts', name: 'does x', message: '\u001b[31mboom\u001b[0m ```x```' }] }],
      RUN,
    );
    expect(body).toContain('## Local test results: failures');
    expect(body).toContain('<details><summary>Vitest: 1 failing</summary>');
    expect(body).toContain("boom '''x'''");
    expect(trimMessage('x'.repeat(700)).length).toBe(601);
  });

  it('reads Vitest and Playwright JSON reports', () => {
    const v = readVitestJson(
      {
        numPassedTests: 3,
        numFailedTests: 1,
        numPendingTests: 1,
        numTodoTests: 0,
        testResults: [
          { name: 'C:\\repo\\apps\\desktop\\test\\a.test.ts', status: 'failed', assertionResults: [{ status: 'failed', fullName: 'a works', failureMessages: ['nope'] }] },
          { name: 'C:\\repo\\apps\\desktop\\test\\b.test.ts', status: 'failed', message: 'Cannot find module', assertionResults: [] },
        ],
      },
      'C:\\repo',
    );
    expect(v.counts).toEqual({ passed: 3, failed: 1, skipped: 1 });
    expect(v.failures).toEqual([
      { file: 'apps/desktop/test/a.test.ts', name: 'a works', message: 'nope' },
      { file: 'apps/desktop/test/b.test.ts', name: '(file failed to run)', message: 'Cannot find module' },
    ]);
    const p = readPlaywrightJson({
      stats: { expected: 4, unexpected: 1, flaky: 1, skipped: 0 },
      suites: [{ file: 'x.spec.ts', specs: [], suites: [{ specs: [{ title: 'ST-04 menu', file: 'x.spec.ts', tests: [{ status: 'unexpected', results: [{ error: { message: 'timeout' } }] }] }] }] }],
    });
    expect(p.counts).toEqual({ passed: 5, failed: 1, skipped: 0 });
    expect(p.failures).toEqual([{ file: 'x.spec.ts', name: 'ST-04 menu', message: 'timeout' }]);
  });
});

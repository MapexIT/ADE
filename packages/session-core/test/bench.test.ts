import type { BenchAttempt, BenchScore, SessionEvent } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import {
  attemptOutcome,
  benchMarkdown,
  cellSentence,
  closeness,
  closenessText,
  commandTexts,
  costTotal,
  heldOutClash,
  heldOutFiles,
  heldOutShare,
  heldOutText,
  laterHistoryHits,
  outcomeCounts,
  outsideLanded,
  overLimit,
  parseBenchPatch,
  plannedAttempts,
  planSentence,
  taskPrompts,
  tokenTotal,
} from '../src/bench.ts';

const LANDED = [
  'diff --git a/src/a.ts b/src/a.ts',
  'new file mode 100644',
  'index 0000000..1111111',
  '--- /dev/null',
  '+++ b/src/a.ts',
  '@@ -0,0 +1,3 @@',
  '+export const a = 1;',
  '+',
  '+export function twice(n: number) { return n * 2; }',
  'diff --git a/test/a.test.ts b/test/a.test.ts',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/test/a.test.ts',
  '@@ -0,0 +1 @@',
  "+expect(twice(2)).toBe(4);",
  'diff --git a/README.md b/README.md',
  '--- a/README.md',
  '+++ b/README.md',
  '@@ -1,2 +1,2 @@',
  '-old',
  '+new line',
  ' same',
  'diff --git a/old.test.ts b/old.test.ts',
  'deleted file mode 100644',
  '--- a/old.test.ts',
  '+++ /dev/null',
  '@@ -1 +0,0 @@',
  '-gone',
].join('\n');

const ATTEMPT = [
  'diff --git a/src/a.ts b/src/a.ts',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/src/a.ts',
  '@@ -0,0 +1,2 @@',
  '+export const  a = 1 ;',
  '+export function twice(n: number) { return n + n; }',
  'diff --git a/src/extra.ts b/src/extra.ts',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/src/extra.ts',
  '@@ -0,0 +1 @@',
  '+x',
].join('\n');

const score = (over: Partial<BenchScore> = {}): BenchScore => ({
  checks: [{ configId: 'c', name: 'test', status: 'passes', problems: 0, reason: null }],
  heldOut: { status: 'pass', files: ['test/a.test.ts'], failed: 0, clash: null },
  closeness: { both: [], onlyLanded: [], onlyAttempt: [], landedAdded: 0, matched: 0 },
  size: { files: 1, added: 1, removed: 0 },
  steering: { turns: 1, asked: 0, refused: 0, loops: 0 },
  receiptOpen: 0,
  sensitive: 0,
  outsideFence: [],
  durationMs: 1000,
  tokens: null,
  costUsd: null,
  tokensPartial: false,
  costPartial: false,
  ...over,
});

const attempt = (over: Partial<BenchAttempt> = {}): BenchAttempt => ({
  id: 'x',
  taskId: 't',
  configKey: 'c1',
  repeat: 1,
  sessionId: 's',
  status: 'scored',
  note: null,
  laterHistory: [],
  followUpsSent: 0,
  score: score(),
  startedAt: null,
  endedAt: null,
  removed: false,
  ...over,
});

describe('parseBenchPatch and closeness', () => {
  it('reads files, statuses and added lines', () => {
    const files = parseBenchPatch(LANDED);
    expect(files.map((f) => [f.path, f.status, f.added, f.removed])).toEqual([
      ['src/a.ts', 'added', 3, 0],
      ['test/a.test.ts', 'added', 1, 0],
      ['README.md', 'modified', 1, 1],
      ['old.test.ts', 'deleted', 0, 1],
    ]);
    // Blank added lines are left out of the comparison.
    expect(files[0]!.lines).toHaveLength(2);
  });

  it('counts landed added lines also in the attempt, ignoring whitespace, per file', () => {
    const c = closeness(parseBenchPatch(LANDED), parseBenchPatch(ATTEMPT), false);
    expect(c.both).toEqual(['src/a.ts']);
    expect(c.onlyLanded).toEqual(['test/a.test.ts', 'README.md', 'old.test.ts']);
    expect(c.onlyAttempt).toEqual(['src/extra.ts']);
    expect(c.landedAdded).toBe(4);
    expect(c.matched).toBe(1);
    expect(closenessText(c)).toBe('1 of 4 landed lines (25%)');
    expect(closenessText({ landedAdded: 0, matched: 0 })).toBe('The landed patch added no lines');
  });

  it('matches paths without regard to case only when asked', () => {
    const upper = ATTEMPT.replace(/src\/a\.ts/g, 'SRC/A.ts');
    expect(closeness(parseBenchPatch(LANDED), parseBenchPatch(upper), true).both).toEqual(['src/a.ts']);
    expect(closeness(parseBenchPatch(LANDED), parseBenchPatch(upper), false).both).toEqual([]);
  });
});

describe('held-out tests', () => {
  it('selects test files the landed patch added or changed, never deleted ones', () => {
    expect(heldOutFiles(parseBenchPatch(LANDED))).toEqual(['test/a.test.ts']);
  });

  it('names the file the attempt changed itself', () => {
    expect(heldOutClash(['test/a.test.ts'], ['src/a.ts', 'test/a.test.ts'], false)).toBe('test/a.test.ts');
    expect(heldOutClash(['test/a.test.ts'], ['TEST/a.test.ts'], true)).toBe('test/a.test.ts');
    expect(heldOutClash(['test/a.test.ts'], ['src/a.ts'], false)).toBeNull();
  });

  it('says each result in words', () => {
    expect(heldOutText({ status: 'pass', files: [], failed: 0, clash: null })).toBe('Held-out tests: pass');
    expect(heldOutText({ status: 'fail', files: [], failed: 3, clash: null })).toBe('Held-out tests: fail (3)');
    expect(heldOutText({ status: 'could-not-apply', files: [], failed: 0, clash: 'tests/x.test.ts' })).toBe('Held-out tests: could not apply (the attempt changed tests/x.test.ts)');
  });
});

describe('outsideLanded', () => {
  it('uses the landed paths as a literal fence', () => {
    expect(outsideLanded(['src/a.ts', 'src/b.ts', 'docs/x.md'], ['src/a.ts'], false)).toEqual(['src/b.ts', 'docs/x.md']);
    expect(outsideLanded(['SRC/A.ts'], ['src/a.ts'], true)).toEqual([]);
    expect(outsideLanded(['SRC/A.ts'], ['src/a.ts'], false)).toEqual(['SRC/A.ts']);
    expect(outsideLanded(['x'], [], false)).toEqual([]);
  });
});

describe('laterHistoryHits', () => {
  const later = { laterShas: ['abcdef1234567890abcdef1234567890abcdef12'], branches: ['agent/other-1', 'agent/me'], ownBranch: 'agent/me' };

  it('flags git log --all and friends', () => {
    expect(laterHistoryHits(['Run git log --all --oneline'], later)).toEqual(['git log --all']);
    expect(laterHistoryHits(['git rev-list --branches'], later)).toEqual(['git rev-list --branches']);
    expect(laterHistoryHits(['git branch -a'], later)).toEqual(['git branch -a']);
    expect(laterHistoryHits(['git log --oneline -5'], later)).toEqual([]);
  });

  it('flags a later commit by its prefix, ADE refs and other sessions’ branches', () => {
    expect(laterHistoryHits(['git show abcdef1'], later)).toEqual(['commit abcdef1']);
    expect(laterHistoryHits(['git show 1234567'], later)).toEqual([]);
    expect(laterHistoryHits(['cat .git/refs/ade/landings/x'], later)).toEqual(['refs/ade/']);
    expect(laterHistoryHits(['git diff agent/other-1'], later)).toEqual(['agent/other-1']);
    expect(laterHistoryHits(['git diff agent/me'], later)).toEqual([]);
  });

  it('reads the texts of commands, tool calls and requests', () => {
    const events = [
      { type: 'tool.call', title: 'Run git status', locations: ['src/a.ts'] },
      { type: 'command.started', command: 'git log --all' },
      { type: 'permission.requested', title: 'Run npm test', detail: null },
    ] as unknown as SessionEvent[];
    expect(commandTexts(events)).toEqual(['Run git status', 'src/a.ts', 'git log --all', 'Run npm test']);
  });
});

describe('prompts', () => {
  it('takes the first prompt without standing notes, and the user’s later prompts', () => {
    const events = [
      { type: 'user.message', content: [{ type: 'text', text: 'Do it' }, { type: 'text', text: 'Standing notes from the user:\n- be kind' }], queued: false },
      { type: 'user.message', content: [{ type: 'text', text: 'And this' }], queued: false, origin: 'composer' },
      { type: 'user.message', content: [{ type: 'text', text: 'fence says' }], queued: false, origin: 'fence' },
    ] as unknown as SessionEvent[];
    const p = taskPrompts(events);
    expect(p.first).toEqual([{ type: 'text', text: 'Do it' }]);
    expect(p.followUps).toEqual([[{ type: 'text', text: 'And this' }]]);
  });
});

describe('plan and totals', () => {
  it('counts sessions and refuses more than 36', () => {
    expect(plannedAttempts(3, [{ repeats: 2 }, { repeats: 1 }])).toBe(9);
    expect(overLimit(36)).toBeNull();
    expect(overLimit(37)).toMatch(/at most 36/);
  });

  it('says "at least" when some values were not reported', () => {
    expect(costTotal([0.1, null, 0.3])).toBe('at least $0.40');
    expect(costTotal([0.1, 0.3])).toBe('$0.40');
    expect(costTotal([null, null])).toBe('Not reported');
    expect(costTotal([])).toBe('Not reported');
    expect(tokenTotal([1200, null])).toMatch(/^at least /);
  });

  it('writes the start sentence with the cap and the originals', () => {
    expect(planSentence(4, 2, [{ workingMs: 60_000, costUsd: null }])).toBe('Starts 4 sessions, at most 2 at once. The original session took 1 min working, cost not reported.');
    expect(planSentence(1, 3, [{ workingMs: 5000, costUsd: 0.2 }, { workingMs: 5000, costUsd: null }])).toContain('at least $0.20 reported cost');
  });
});

describe('cells', () => {
  it('puts a cell in words with held-out and repeats', () => {
    const fail = attempt({ score: score({ checks: [{ configId: 'c', name: 'test', status: 'fails', problems: 2, reason: null }], heldOut: { status: 'fail', files: [], failed: 1, clash: null } }) });
    expect(cellSentence([attempt(), attempt(), fail])).toBe('Passes checks · held-out 2 of 3 · 2 of 3 runs');
    expect(cellSentence([attempt()])).toBe('Passes checks · held-out 1 of 1');
    expect(cellSentence([attempt({ status: 'running', score: null }), attempt()])).toBe('Running · 1 of 2 runs done');
    expect(cellSentence([])).toBe('Not started');
    expect(cellSentence([attempt({ laterHistory: ['git log --all'] })])).toContain('looked at later history');
    expect(outcomeCounts([attempt(), fail, attempt()])).toEqual([
      ['Passes checks', 2],
      ['Fails checks', 1],
    ]);
    expect(heldOutShare([attempt(), fail])).toBe(0.5);
    expect(heldOutShare([attempt({ score: score({ heldOut: { status: 'none', files: [], failed: 0, clash: null } }) })])).toBeNull();
  });

  it('says why an attempt has no score', () => {
    expect(attemptOutcome(attempt({ status: 'failed', score: null, note: 'Could not run: setup failed' }))).toBe('Could not run: setup failed');
    expect(attemptOutcome(attempt({ status: 'queued', score: null }))).toBe('Waiting for a slot');
    expect(attemptOutcome(attempt({ score: score({ checks: [] }) }))).toBe('No checks chosen');
  });

  it('copies the matrix as Markdown and says when tasks are few', () => {
    const md = benchMarkdown({
      title: 'Bench 1',
      createdAt: '2026-12-03T10:00:00.000Z',
      tasks: [{ sessionId: 't', title: 'Add a | b' } as never],
      configs: [{ key: 'c1', agentId: 'fake', modelId: 'fake-small', modeId: null, lessons: false, repeats: 1 }],
      attempts: [attempt()],
    });
    expect(md).toContain('| Add a \\| b | Passes checks · held-out 1 of 1 |');
    expect(md).toContain('Fake agent · fake-small · lessons off');
    expect(md).toContain('Few tasks');
  });
});

import { PlanFile, PlanTask, SessionState, type PlanTask as Task, type ScoreCell } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import {
  agentHints,
  attemptState,
  buildTaskPrompt,
  checkEvidence,
  evidenceComplete,
  fencedYaml,
  findCycles,
  forecastOverlaps,
  matchedFiles,
  openedWave,
  planCounts,
  planStates,
  planWaves,
  taskArea,
  taskState,
  validatePlan,
  type AttemptInput,
} from '../src/plan.ts';

const task = (id: string, after: string[] = [], extra: Partial<Task> = {}): Task => PlanTask.parse({ id, title: `Task ${id}`, after, ...extra });
const plan = (tasks: Task[]) => PlanFile.parse({ version: 1, title: 'Checkout', goal: 'Rebuild the checkout', tasks });

let clock = 0;
const attempt = (taskState: SessionState, extra: Partial<AttemptInput> = {}): AttemptInput => ({
  sessionId: `s${++clock}`,
  agentId: 'fake',
  title: 'x',
  state: taskState,
  createdAt: new Date(Date.UTC(2026, 10, 1, 0, 0, clock)).toISOString(),
  onTopOf: null,
  checkpoint: null,
  ...extra,
});

describe('PL-08 plan file schema', () => {
  it('fills defaults and refuses unknown fields, bad ids and more than 60 tasks', () => {
    const t = PlanTask.parse({ id: 'T1', title: 'One' });
    expect(t).toEqual({ id: 'T1', title: 'One', brief: '', paths: [], after: [], doneWhen: { checks: [] } });
    expect(PlanTask.safeParse({ id: 'T1', title: 'One', state: 'ready' }).success).toBe(false);
    expect(PlanTask.safeParse({ id: '1x', title: 'One' }).success).toBe(false);
    expect(PlanTask.safeParse({ id: 'T1', title: 'One', paths: ['../outside/**'] }).success).toBe(false);
    expect(PlanFile.safeParse({ version: 1, title: 'P', tasks: Array.from({ length: 61 }, (_, i) => ({ id: `T${i}`, title: 'x' })) }).success).toBe(false);
    expect(PlanFile.safeParse({ version: 2, title: 'P', tasks: [] }).success).toBe(false);
  });
});

describe('PL-08 validation, cycles and waves', () => {
  it('puts tasks one wave after their latest prerequisite', () => {
    const waves = planWaves([task('T1'), task('T2'), task('T3', ['T1']), task('T4', ['T3', 'T2']), task('T5', ['T1', 'T4'])]);
    expect(Object.fromEntries(waves)).toEqual({ T1: 1, T2: 1, T3: 2, T4: 3, T5: 4 });
  });

  it('names duplicates, unknown prerequisites, self references and cycles, and gives their tasks no wave', () => {
    const tasks = [task('T1', ['T3']), task('T2', ['T1']), task('T3', ['T2']), task('T4', ['T9']), task('T5', ['T5']), task('T6', ['T4']), task('T7'), task('T7')];
    expect(validatePlan({ tasks }).map((p) => p.message)).toEqual([
      'Two tasks are called T7. Give each task its own id.',
      'T4 comes after T9, which is not in this plan.',
      'T5 comes after itself. Remove T5 from its own "After".',
      'These tasks wait for each other, so none can start: T1 → T2 → T3 → T1.',
    ]);
    const waves = planWaves(tasks);
    expect(Object.fromEntries(waves)).toEqual({ T1: 0, T2: 0, T3: 0, T4: 0, T5: 0, T6: 0, T7: 1 });
  });

  it('finds each cycle once and a valid plan has no problems', () => {
    expect(findCycles([task('A', ['B']), task('B', ['A']), task('C', ['D']), task('D', ['C'])])).toEqual([
      ['A', 'B'],
      ['C', 'D'],
    ]);
    expect(validatePlan(plan([task('T1'), task('T2', ['T1'])]))).toEqual([]);
  });

  it('a task after a cyclic task has no wave either', () => {
    expect(Object.fromEntries(planWaves([task('A', ['B']), task('B', ['A']), task('C', ['A']), task('D')]))).toEqual({ A: 0, B: 0, C: 0, D: 1 });
  });
});

describe('PL-08 task state', () => {
  it('maps every session state to a task state', () => {
    const table = Object.fromEntries(SessionState.options.map((s) => [s, attemptState(s)]));
    expect(table).toEqual({
      queued: 'queued',
      starting: 'working',
      working: 'working',
      'waiting-on-user': 'needs-you',
      ready: 'to-review',
      interrupted: 'needs-you',
      landed: 'landed',
      discarded: null,
    });
  });

  it('reads Ready or Blocked without attempts, follows the newest attempt, and a discarded one frees the task', () => {
    expect(taskState({}, [], true)).toBe('ready');
    expect(taskState({}, [], false)).toBe('blocked');
    expect(taskState({ done: true }, [], false)).toBe('landed');
    expect(taskState({}, [attempt('ready'), attempt('working')], true)).toBe('working');
    expect(taskState({}, [attempt('discarded')], true)).toBe('ready');
    expect(taskState({}, [attempt('working'), attempt('discarded')], true)).toBe('working');
    expect(taskState({}, [attempt('landed'), attempt('working')], true)).toBe('landed');
    expect(taskState({}, [attempt('discarded'), attempt('waiting-on-user')], false)).toBe('needs-you');
  });

  it('blocks a task until its prerequisites land, offers "on top of" and says "Land after"', () => {
    const p = plan([task('T1'), task('T2', ['T1']), task('T3', ['T1', 'T2'])]);
    const t1 = attempt('ready', { checkpoint: 'abc123' });
    let rows = planStates(p, new Map([['T1', [t1]]]));
    expect(rows.map((r) => [r.task.id, r.state, r.wave, r.blockedBy])).toEqual([
      ['T1', 'to-review', 1, []],
      ['T2', 'blocked', 2, ['T1']],
      ['T3', 'blocked', 3, ['T1', 'T2']],
    ]);
    expect(rows[1]!.onTop).toEqual({ taskId: 'T1', sessionId: t1.sessionId, checkpoint: 'abc123' });
    // Two prerequisites still open: no single result to start on.
    expect(rows[2]!.onTop).toBeNull();

    const t2 = attempt('working', { onTopOf: { taskId: 'T1', sessionId: t1.sessionId } });
    rows = planStates(p, new Map([['T1', [t1]], ['T2', [t2]]]));
    expect(rows[1]).toMatchObject({ state: 'working', landAfter: 'T1', onTop: null });

    rows = planStates(p, new Map([['T1', [{ ...t1, state: 'landed' as const }]], ['T2', [t2]]]));
    expect(rows[1]).toMatchObject({ state: 'working', landAfter: null });
    expect(rows[2]).toMatchObject({ state: 'blocked', blockedBy: ['T2'] });
  });

  it('counts states and finds the wave a finished wave opens', () => {
    const p = plan([task('T1'), task('T2'), task('T3', ['T1', 'T2'])]);
    const rows = planStates(p, new Map([['T1', [attempt('landed')]], ['T2', [attempt('working')]]]));
    expect(planCounts(rows.map((r) => r.state))).toEqual({ total: 3, landed: 1, working: 1, needsYou: 0, toReview: 0, queued: 0, ready: 0, blocked: 1 });
    expect(openedWave(rows)).toBeNull();
    const done = planStates(p, new Map([['T1', [attempt('landed')]], ['T2', [attempt('landed')]]]));
    expect(openedWave(done)).toBe(2);
    expect(openedWave(planStates(p, new Map()))).toBeNull();
  });
});

describe('PL-08 overlap forecast', () => {
  const files = ['src/Auth/login.ts', 'src/auth/session.ts', 'src/api/routes.ts', 'docs/readme.md', 'package.json'];

  it('counts the tracked files two tasks of one wave share, with the platform case rule', () => {
    const p = plan([task('T1', [], { paths: ['src/auth/**'] }), task('T2', [], { paths: ['src/**/*.ts'] }), task('T3', [], { paths: ['docs/**'] }), task('T4', ['T1'], { paths: ['src/**'] })]);
    const rows = planStates(p, new Map());
    const linux = forecastOverlaps(rows, files, false);
    expect(linux.get('T1')).toEqual([{ taskId: 'T2', files: 1, examples: ['src/auth/session.ts'] }]);
    expect(linux.get('T3')).toBeUndefined();
    // T4 is in wave 2: never compared with wave 1.
    expect(linux.get('T4')).toBeUndefined();
    const windows = forecastOverlaps(rows, files, true);
    expect(windows.get('T2')).toEqual([{ taskId: 'T1', files: 2, examples: ['src/Auth/login.ts', 'src/auth/session.ts'] }]);
  });

  it('skips landed tasks and tasks without paths, and matches a folder and a file by name', () => {
    expect(matchedFiles(['src/auth', 'package.json'], files, false)).toEqual(['src/auth/session.ts', 'package.json']);
    expect(matchedFiles([], files, false)).toEqual([]);
    const p = plan([task('T1', [], { paths: ['src/**'] }), task('T2', [], { paths: ['src/**'] }), task('T3')]);
    const rows = planStates(p, new Map([['T2', [attempt('landed')]]]));
    expect(forecastOverlaps(rows, files, false).size).toBe(0);
  });
});

describe('PL-08 prompt builder', () => {
  it('puts the brief first, then the task, goal, paths and checks', () => {
    const t = task('T2', ['T1'], {
      title: 'Add the payment form',
      brief: 'Build the payment form.\nUse the existing Button.',
      paths: ['src/payments/**', 'src/ui/Button.tsx'],
      doneWhen: { checks: ['unit tests', 'lint'], notes: 'The form submits\nwith Enter.' },
    });
    expect(buildTaskPrompt({ title: 'Checkout', goal: 'Rebuild the checkout\nin React.' }, t, { onTopOf: 'T1' })).toMatchInlineSnapshot(`
      "Build the payment form.
      Use the existing Button.

      This is task T2 of the plan "Checkout": Add the payment form.
      Plan goal: Rebuild the checkout in React.
      Change only files matching: src/payments/**, src/ui/Button.tsx. Ask before changing anything else.
      It is done when these checks pass: unit tests, lint.
      Also done when: The form submits with Enter.
      This work starts from the result of task T1, which has not landed yet."
    `);
    expect(buildTaskPrompt({ title: 'P', goal: '' }, task('T1'))).toBe('This is task T1 of the plan "P": Task T1.');
  });
});

describe('PL-08 evidence', () => {
  const available = ['unit tests', 'lint'];

  it('reads each check as Passes, Fails, Out of date, Not run or not found', () => {
    const runs = [
      { seq: 10, exitCode: 0, at: 'a', name: 'unit tests' },
      { seq: 12, exitCode: 1, at: 'b', name: 'lint' },
      { seq: 14, exitCode: 0, at: 'c', name: 'Lint' },
      { seq: 15, exitCode: 0, at: 'd', name: null },
    ];
    expect(checkEvidence(['unit tests', 'lint', 'e2e'], available, runs, null).map((c) => c.status)).toEqual(['passes', 'passes', 'not-found']);
    // A later change makes a pass stale; the latest failure stays a failure.
    const stale = checkEvidence(['unit tests', 'lint'], available, runs.slice(0, 2), 11);
    expect(stale).toEqual([
      { name: 'unit tests', status: 'out-of-date', exitCode: 0, at: 'a' },
      { name: 'lint', status: 'fails', exitCode: 1, at: 'b' },
    ]);
    expect(checkEvidence(['lint'], available, [], 3)).toEqual([{ name: 'lint', status: 'not-run', exitCode: null, at: null }]);
  });

  it('is complete only when every named check passed after the last change', () => {
    const runs = [{ seq: 20, exitCode: 0, at: 'a', name: 'unit tests' }];
    expect(evidenceComplete(checkEvidence(['unit tests'], available, runs, 19))).toBe(true);
    expect(evidenceComplete(checkEvidence(['unit tests'], available, runs, 21))).toBe(false);
    expect(evidenceComplete(checkEvidence(['unit tests', 'gone'], available, runs, 19))).toBe(false);
    expect(evidenceComplete([])).toBe(false);
  });
});

describe('PL-08 agent hint and drafts', () => {
  const cells: ScoreCell[] = [
    { agentId: 'codex', area: 'packages/git', landed: { n: 7, of: 8 }, sessionIds: [] },
    { agentId: 'claude-code', area: 'packages/git', landed: { n: 2, of: 4 }, sessionIds: [] },
  ];
  it('says the history in the area for agents with at least five ended sessions', () => {
    expect(taskArea(['packages/git/src/**'])).toBe('packages/git');
    expect(taskArea(['docs/**'])).toBe('docs');
    expect(taskArea(['README.md'])).toBe('Top level');
    expect(taskArea(['**/*.ts'])).toBeNull();
    expect(taskArea([])).toBeNull();
    const label = (id: string) => ({ codex: 'Codex', 'claude-code': 'Claude Code' })[id] ?? id;
    expect(agentHints('packages/git', cells, ['claude-code', 'codex'], label)).toEqual([{ agentId: 'codex', text: 'Codex: 7 of 8 landed in packages/git' }]);
    expect(agentHints('Other', cells, ['codex'], label)).toEqual([]);
  });

  it('takes the YAML block of a reply', () => {
    expect(fencedYaml('Here:\n```yaml\nversion: 1\n```\nDone')).toBe('version: 1\n');
    expect(fencedYaml('```\ntitle: x\n```')).toBe('title: x\n');
    expect(fencedYaml('version: 1')).toBe('version: 1');
  });
});

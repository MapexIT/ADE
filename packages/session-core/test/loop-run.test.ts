import type { LoopNote, LoopRecipe, LoopRound, LoopRun, LoopStep, LoopStepResult } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import {
  addNotes,
  agentFor,
  baselineReason,
  blindLimits,
  checkFilesAmong,
  countBacklog,
  failureSignature,
  isBetter,
  judgeRound,
  lessonCandidates,
  limitReached,
  limitsReached,
  loopPrompt,
  loopSentence,
  loopSpent,
  readLearned,
  readMetric,
  readVerdict,
  recipeProblems,
  recipeWarnings,
  sameNote,
  type AgentLoopStep,
} from '../src/loop-run.ts';

const claude = { agentId: 'claude-code', modelId: null } as const;
const codex = { agentId: 'codex', modelId: null } as const;
const work = (over: Partial<AgentLoopStep> = {}) => ({ kind: 'work', id: 'work', name: 'Worker', agents: [claude], turns: 'round', memory: 'fresh', instructions: '', ...over }) as LoopStep;
const review = (over: Partial<AgentLoopStep> = {}) => ({ kind: 'review', id: 'review', name: 'Reviewer', agents: [codex], turns: 'round', memory: 'fresh', instructions: '', ...over }) as LoopStep;
const test: LoopStep = { kind: 'check', id: 'test', name: 'Tests', command: ['npm', 'test'], cwd: '.', minutes: 10, metric: null };
const speed = (over = {}): LoopStep => ({ kind: 'check', id: 'speed', name: 'Speed', command: ['bench'], cwd: '.', minutes: 10, metric: { pattern: '', better: 'lower', target: null, minChange: 0, ...over } });
const backlog: LoopStep = { kind: 'backlog', id: 'list', name: 'Backlog', path: 'TODO.md' };

const recipe = (over: Partial<LoopRecipe> = {}): LoopRecipe => ({ name: 'L', goal: 'Make it work', steps: [work(), test], keep: 'always', protect: ['**/*.test.*'], everyMinutes: 0, stop: { rounds: 10, minutes: 120, costUsd: null, tokens: null, stuck: 3 }, permissionProfile: 'auto-edit', fullAccess: false, lessons: true, ...over });
const result = (stepId: string, status: LoopStepResult['status'], over: Partial<LoopStepResult> = {}): LoopStepResult => ({ stepId, name: stepId, kind: 'check', agent: null, sessionId: null, status, summary: '', output: '', value: null, startedAt: '2026-01-01T00:00:00Z', endedAt: null, tokens: null, costUsd: null, ...over });
const round = (n: number, outcome: LoopRound['outcome'], over: Partial<LoopRound> = {}): LoopRound => ({ n, outcome, startedAt: '2026-01-01T00:00:00Z', endedAt: '2026-01-01T00:01:00Z', why: `why ${n}`, steps: [], files: 1, added: 1, removed: 0, commit: `c${n}`, tree: `t${n}`, restored: [], checkFiles: [], progress: false, steer: null, ...over });
const run = (over: Partial<LoopRun> = {}): LoopRun => ({ id: 'r', workspaceId: 'w', recipe: recipe(), status: 'running', reason: null, createdAt: '2026-01-01T00:00:00Z', endedAt: null, baseCommit: 'b', headCommit: 'b', protectCommit: 'b', keptSessionId: null, baseline: null, best: null, rounds: [], stuckRounds: 0, handovers: 0, notes: [], steer: null, pauseAfter: false, activeMs: 0, runningSince: null, nextAt: null, conversations: {}, ...over });
const facts = (steps: LoopStepResult[], over = {}) => ({ steps, files: 2, tree: 'x', restored: [], ...over });

describe('PL-22: recipes', () => {
  it('accepts a good one and names every problem of a bad one', () => {
    expect(recipeProblems(recipe())).toEqual([]);
    expect(recipeProblems(recipe({ steps: [test] })).join()).toMatch(/agent that does the work/);
    expect(recipeProblems(recipe({ steps: [test, work()] })).join()).toMatch(/before any work/);
    expect(recipeProblems(recipe({ steps: [work(), test, test] })).join()).toMatch(/same id/);
    expect(recipeProblems(recipe({ keep: 'better' })).join()).toMatch(/measures a number/);
    expect(recipeProblems(recipe({ steps: [work(), speed({ pattern: '(' })] })).join()).toMatch(/regular expression/);
    for (const command of [['npm', 'run', 'lint', '&&', 'npm', 'test'], ['CI=1', 'npm', 'test'], ['a', '|', 'b'], ['a', '>', 'x']]) expect(recipeProblems(recipe({ steps: [work(), { ...test, command } as LoopStep] })).join()).toMatch(/only a shell/);
    expect(recipeProblems(recipe({ steps: [work(), { ...test, command: ['node', '-e', 'a && b'] } as LoopStep] }))).toEqual([]);
    for (const path of ['../x.md', '/etc/x', 'C:\\x', 'a/../../b']) expect(recipeProblems(recipe({ steps: [work(), { ...backlog, path } as LoopStep] })).join()).toMatch(/inside the repository/);
  });

  it('warns when nothing or only an opinion decides, and when a reviewer is the worker', () => {
    expect(recipeWarnings(recipe())).toEqual([]);
    expect(recipeWarnings(recipe({ steps: [work()] })).join()).toMatch(/runs until a limit/);
    expect(recipeWarnings(recipe({ steps: [work(), test, speed()] })).join()).toMatch(/runs until a limit/);
    expect(recipeWarnings(recipe({ steps: [work(), review()] })).join()).toMatch(/agree too easily/);
    expect(recipeWarnings(recipe({ steps: [work(), review({ agents: [claude] }), test] })).join()).toMatch(/blind spots/);
    expect(recipeWarnings(recipe({ protect: [] })).join()).toMatch(/No files are protected/);
  });

  it('takes turns every round, or only when a round made no progress', () => {
    const s = work({ agents: [claude, codex] }) as AgentLoopStep;
    expect([1, 2, 3].map((n) => agentFor(s, n, 0).agentId)).toEqual(['claude-code', 'codex', 'claude-code']);
    const stuck = { ...s, turns: 'stuck' as const };
    expect([0, 0, 1, 2].map((h, i) => agentFor(stuck, i + 1, h).agentId)).toEqual(['claude-code', 'claude-code', 'codex', 'claude-code']);
  });
});

describe('PL-22: reading answers', () => {
  it('takes only a line of its own as the verdict, and the last one', () => {
    expect(readVerdict('Fine.\nVERDICT: PASS')).toEqual({ pass: true, said: true });
    expect(readVerdict('**VERDICT: FAIL**\n')).toEqual({ pass: false, said: true });
    expect(readVerdict('**Verdict:** pass')).toEqual({ pass: true, said: true });
    expect(readVerdict('VERDICT: PASS\nno wait\nVERDICT: FAIL')).toEqual({ pass: false, said: true });
    for (const t of ['', 'Looks good!', 'I would say VERDICT: PASS if it worked', 'End with VERDICT: PASS or VERDICT: FAIL']) expect(readVerdict(t)).toEqual({ pass: false, said: false });
  });

  it('reads a number: the last one, or the first group of the last match', () => {
    expect(readMetric('ran 12 tests\n\u001b[32mtook 3.5 ms\u001b[0m', '')).toBe(3.5);
    expect(readMetric('size: 1,234 kB', '')).toBe(1234);
    expect(readMetric('All files | 81.5 | 70\nAll files | 82.5 | 71', 'All files \\| ([\\d.]+)')).toBe(82.5);
    expect(readMetric('none', '')).toBeNull();
    expect(readMetric('a 1', 'b (\\d+)')).toBeNull();
  });

  it('compares numbers in the direction asked for', () => {
    const m = { pattern: '', better: 'lower', target: null, minChange: 0.5 } as const;
    expect([isBetter(9, 10, m), isBetter(9.8, 10, m), isBetter(10, 10, { ...m, minChange: 0 }), isBetter(11, 10, m), isBetter(1, null, m)]).toEqual([true, false, false, false, true]);
  });

  it('counts boxes outside code', () => {
    expect(countBacklog('- [x] a\n- [ ] b\n  * [X] c\n1. [ ] d\n```\n- [ ] no\n```\n- [link](x)')).toEqual({ open: 2, done: 2 });
  });

  it('sees the same failure through times and paths, and a different one', () => {
    const f = (output: string) => failureSignature([result('test', 'failed', { output })]);
    expect(f('FAIL /tmp/a1/x.ts expected 1 (12 ms)')).toBe(f('FAIL C:\\tmp\\b2\\x.ts expected 1 (340 ms)'));
    expect(f('expected 1')).not.toBe(f('expected 2'));
    expect(failureSignature([result('test', 'passed')])).toBeNull();
  });

  it('knows files that decide how checks run', () => {
    expect(checkFilesAmong(['a/package.json', 'src/a.ts', 'vitest.config.ts', 'tsconfig.base.json', 'my-package.json'])).toEqual(['a/package.json', 'vitest.config.ts', 'tsconfig.base.json']);
  });
});

describe('PL-22: judging a round', () => {
  it('passes only when every deciding step passed', () => {
    const r = run({ recipe: recipe({ steps: [work(), test, review()] }) });
    expect(judgeRound(r, facts([result('test', 'passed'), result('review', 'passed', { kind: 'review' })]))).toMatchObject({ outcome: 'passed', end: { kind: 'met' } });
    expect(judgeRound(r, facts([result('test', 'passed'), result('review', 'failed', { kind: 'review' })]))).toMatchObject({ outcome: 'not-yet', end: null });
    expect(judgeRound(r, facts([result('test', 'failed'), result('review', 'skipped', { kind: 'review' })]))).toMatchObject({ outcome: 'not-yet' });
    expect(judgeRound(r, facts([result('test', 'passed')])).outcome).toBe('not-yet');
  });

  it('does not count a review of files that a later worker changed', () => {
    const steps = [work(), review(), work({ id: 'fix' }), test];
    const r = run({ recipe: recipe({ steps }) });
    expect(judgeRound(r, facts([result('review', 'failed', { kind: 'review' }), result('test', 'passed')])).outcome).toBe('passed');
    expect(judgeRound(r, facts([result('review', 'passed', { kind: 'review' }), result('test', 'failed')])).outcome).toBe('not-yet');
    expect(judgeRound(run({ recipe: recipe({ steps: steps.slice(0, 3) }) }), facts([result('review', 'passed', { kind: 'review' })])).outcome).toBe('not-yet');
    expect(recipeWarnings(recipe({ steps })).join()).toMatch(/does not decide/);
  });

  it('asks before the first round when the checks cannot show the goal, and never passes a round that did nothing', () => {
    const green = [result('test', 'passed')];
    expect(baselineReason(recipe(), green)).toMatchObject({ kind: 'check' });
    expect(baselineReason(recipe(), [result('test', 'failed')])).toBeNull();
    expect(baselineReason(recipe({ steps: [work(), test, review()] }), green)).toBeNull();
    expect(baselineReason(recipe({ steps: [work(), test, speed()] }), [...green, result('speed', 'passed', { value: 3 })])).toBeNull();
    expect(baselineReason(recipe({ steps: [work(), speed()] }), [result('speed', 'failed')])?.text).toMatch(/gave no number/);
    expect(judgeRound(run({ baseline: green }), facts(green, { files: 0 })).outcome).toBe('not-yet');
    expect(judgeRound(run({ baseline: green }), facts(green)).outcome).toBe('passed');
  });

  it('forgets rounds the user went back over', () => {
    const r = run({ rounds: [round(1, 'not-yet', { steps: [result('test', 'failed', { output: 'kept failure' })] }), round(2, 'not-yet', { dropped: true, tree: 'x', steps: [result('test', 'failed', { output: 'left failure' })] })] });
    const p = loopPrompt(r, work() as AgentLoopStep, 3, { again: false, steer: null, files: [] });
    expect(p).toContain('kept failure');
    expect(p).not.toContain('left failure');
    expect(judgeRound(r, facts([result('test', 'failed', { output: 'three' })])).end).toBeNull();
  });

  it('never calls a loop without a deciding step done', () => {
    expect(judgeRound(run({ recipe: recipe({ steps: [work()] }) }), facts([]))).toMatchObject({ outcome: 'not-yet', end: null });
    const open = recipe({ steps: [work(), test, speed()] });
    expect(judgeRound(run({ recipe: open }), facts([result('test', 'passed'), result('speed', 'passed', { value: 3 })]))).toMatchObject({ outcome: 'not-yet', end: null, best: 3, progress: true });
  });

  it('keeps a better number and takes back a worse one, or a better one that broke a check', () => {
    const r = run({ best: 10, recipe: recipe({ keep: 'better', steps: [work(), test, speed()] }) });
    const at = (value: number | null, t: 'passed' | 'failed' = 'passed') => judgeRound(r, facts([result('test', t), result('speed', 'passed', { value })]));
    expect(at(8)).toMatchObject({ outcome: 'not-yet', best: 8, progress: true });
    expect(at(12)).toMatchObject({ outcome: 'reverted', best: 10, progress: false });
    expect(at(8, 'failed')).toMatchObject({ outcome: 'reverted', best: 10 });
    expect(at(null)).toMatchObject({ outcome: 'reverted' });
  });

  it('is done once the number reaches its target', () => {
    const r = run({ best: 10, recipe: recipe({ keep: 'better', steps: [work(), speed({ target: 5 })] }) });
    expect(judgeRound(r, facts([result('speed', 'passed', { value: 5 })])).end?.kind).toBe('met');
    expect(judgeRound(r, facts([result('speed', 'failed', { value: 7 })]))).toMatchObject({ outcome: 'not-yet', best: 7, end: null });
    // Reaching it counts even when the step is smaller than the smallest gain, and holding it while the review is fixed.
    expect(judgeRound(run({ best: 5.5, recipe: recipe({ keep: 'better', steps: [work(), speed({ target: 5, minChange: 1 })] }) }), facts([result('speed', 'passed', { value: 5 })])).outcome).toBe('passed');
    const two = run({ best: 5, recipe: recipe({ keep: 'better', steps: [work(), speed({ target: 5 }), test, review()] }), rounds: [round(1, 'not-yet', { steps: [result('test', 'failed'), result('review', 'failed', { kind: 'review' })] })] });
    const held = (t: 'passed' | 'failed', v: 'passed' | 'failed') => judgeRound(two, facts([result('speed', 'passed', { value: 5 }), result('test', t), result('review', v, { kind: 'review' })])).outcome;
    expect([held('passed', 'passed'), held('passed', 'failed'), held('failed', 'failed')]).toEqual(['passed', 'not-yet', 'reverted']);
  });

  it('pauses when nothing moves: no change, or the same failure again', () => {
    const failed = [result('test', 'failed', { output: 'expected 1' })];
    const r = run({ stuckRounds: 2, rounds: [round(1, 'not-yet', { steps: failed })] });
    expect(judgeRound(r, facts(failed))).toMatchObject({ progress: false, end: { kind: 'stuck' } });
    expect(judgeRound(r, facts([result('test', 'failed', { output: 'expected 2' })]))).toMatchObject({ progress: true, end: null });
    expect(judgeRound(r, facts([result('test', 'failed', { output: 'expected 2' })], { files: 0 })).end?.kind).toBe('stuck');
    // The first round is compared with the checks before it.
    expect(judgeRound(run({ baseline: failed }), facts(failed)).progress).toBe(false);
  });

  it('sees the files of an earlier round again', () => {
    const r = run({ rounds: [round(1, 'not-yet'), round(2, 'not-yet')] });
    expect(judgeRound(r, facts([result('test', 'failed', { output: 'new' })], { tree: 't1' })).end).toMatchObject({ kind: 'repeating' });
  });
});

describe('PL-22: limits', () => {
  const spent = round(1, 'not-yet', { steps: [result('work', 'done', { kind: 'work', agent: claude, tokens: 500, costUsd: 2 }), result('review', 'failed', { kind: 'review', agent: codex })] });
  it('stops at each limit, rounds only between rounds', () => {
    const stop = (over: object) => ({ rounds: 5, minutes: 10, costUsd: null, tokens: null, stuck: 3, ...over });
    const at = (over: object, more: Partial<LoopRun> = {}, between = true) => limitReached(run({ rounds: [spent], recipe: recipe({ stop: stop(over) }), ...more }), 0, between)?.kind ?? null;
    expect(at({})).toBeNull();
    expect(at({ rounds: 1 })).toBe('rounds');
    expect(at({ rounds: 1 }, {}, false)).toBeNull();
    expect(limitsReached(run({ rounds: [spent], recipe: recipe({ stop: stop({ rounds: 1, tokens: 5 }) }) }), 0, true).map((l) => l.kind)).toEqual(['rounds', 'tokens']);
    expect(at({}, { activeMs: 600_000 })).toBe('minutes');
    expect(at({ costUsd: 2 })).toBe('cost');
    expect(at({ tokens: 500 }, {}, false)).toBe('tokens');
    // A round cut off is done again and does not count.
    expect(at({ rounds: 1 }, { rounds: [round(1, 'interrupted')] })).toBeNull();
  });

  it('counts reported spend only, and says so', () => {
    expect(loopSpent({ rounds: [spent] })).toEqual({ tokens: 500, costUsd: 2, partial: true });
    expect(loopSpent({ rounds: [] })).toEqual({ tokens: null, costUsd: null, partial: false });
    const blind = run({ rounds: [round(1, 'not-yet', { steps: [result('work', 'done', { kind: 'work', agent: codex })] })], recipe: recipe({ stop: { rounds: 5, minutes: 9, costUsd: 1, tokens: null, stuck: 3 } }) });
    expect(blindLimits(blind)).toEqual(['cost']);
  });
});

describe('PL-23: what a loop learned', () => {
  let i = 0;
  const from = (n: number) => ({ round: n, agentId: 'claude-code' as const, sessionId: 's', id: () => `n${++i}` });
  it('reads at most two lines, redacted, and ignores the placeholder', () => {
    expect(readLearned('LEARNED: Run the generator before the tests.\n- **LEARNED:** The port is fixed at 4100.\nLEARNED: A third one that is too many.')).toEqual(['Run the generator before the tests.', 'The port is fixed at 4100.']);
    expect(readLearned('LEARNED: <sentence here>\nLEARNED: ok\nI LEARNED: nothing')).toEqual([]);
    expect(readLearned('LEARNED: The key is ghp_abcdefghijklmnopqrstuvwxyz0123456789 for tests.')[0]).not.toContain('ghp_abcdef');
  });

  it('counts the same thing again on the note there is, and caps agent notes', () => {
    expect(sameNote('Run the generator before the tests.', 'Always run the generator before the tests')).toBe(true);
    expect(sameNote('Run the generator before the tests.', 'The port is fixed at 4100.')).toBe(false);
    let notes: LoopNote[] = addNotes([], ['Run the generator before the tests.'], from(1));
    notes = addNotes(notes, ['Always run the generator before the tests'], from(3));
    expect(notes).toHaveLength(1);
    // Round 3 was told the note, so saying it again is an echo.
    expect(notes[0]!.rounds).toEqual([1]);
    expect(addNotes([{ ...notes[0]!, carried: false }], ['Always run the generator before the tests'], from(3))[0]!.rounds).toEqual([1, 3]);
    const mine: LoopNote = { ...notes[0]!, id: 'mine', by: 'user', text: 'My own words' };
    let many: LoopNote[] = [mine];
    for (let n = 0; n < 20; n++) many = addNotes(many, [`Distinct${n} fact${n} number${n}`], from(n));
    expect(many).toHaveLength(12);
    expect(many[0]!.id).toBe('mine');
  });

  it('offers a note only with evidence, best first, never one that is a lesson', () => {
    const note = (id: string, text: string, rounds: number[], over: Partial<LoopNote> = {}): LoopNote => ({ id, text, by: 'agent', agentId: 'claude-code', sessionId: 's', rounds, carried: true, lessonId: null, ...over });
    const rounds = [round(1, 'not-yet'), round(2, 'not-yet'), round(3, 'passed')];
    const notes = [note('once', 'Seen a single time', [1]), note('twice', 'Generator must run first', [1, 2]), note('turned', 'Migrations need the test database', [3]), note('lesson', 'Already adopted thing', [1, 2, 3], { lessonId: 'l' }), note('known', 'Use pnpm for every install', [1, 2]), note('user', 'My words here', [1, 2], { by: 'user' })];
    const got = lessonCandidates({ notes, rounds }, ['Use pnpm for every install.']);
    expect(got.map((c) => c.note.id)).toEqual(['turned', 'twice']);
    expect(got[0]!.evidence).toBe('Round 3 passed after round 2 had not.');
    expect(got[1]!.evidence).toBe('Came up in rounds 1, 2.');
    expect(lessonCandidates({ notes: [note('told', 'Said in round two', [2])], rounds }, [])[0]!.evidence).toBe('Round 3, the first one told this, passed after round 2 had not.');
  });
});

describe('PL-22: what agents are told', () => {
  const r = run({
    recipe: recipe({ steps: [work(), test, review(), backlog] }),
    notes: [{ id: 'a', text: 'Carried note', by: 'agent', agentId: 'claude-code', sessionId: 's', rounds: [1], carried: true, lessonId: null }, { id: 'b', text: 'Muted note', by: 'agent', agentId: 'claude-code', sessionId: 's', rounds: [1], carried: false, lessonId: null }],
    rounds: [round(1, 'not-yet', { restored: ['a.test.ts'], steps: [result('test', 'failed', { output: 'boom at line 3', summary: 'Ended with exit code 1.' })] })],
  });
  it('gives the worker the goal, the failure, the notes and the rules', () => {
    const p = loopPrompt(r, work() as AgentLoopStep, 2, { again: false, steer: 'Look at the parser', files: [] });
    for (const t of ['round 2 of at most 10', 'Make it work', 'boom at line 3', 'Carried note', 'Look at the parser', 'a.test.ts', '`npm test`', 'TODO.md', 'Do not commit', 'LEARNED:']) expect(p).toContain(t);
    expect(p).not.toContain('Muted note');
    expect(p).not.toContain('VERDICT');
  });
  it('tells a later worker what the review before it in the same round said', () => {
    const earlier = [result('review', 'failed', { kind: 'review', name: 'Reviewer', summary: 'src/a.ts loses the last row' })];
    expect(loopPrompt(r, work({ id: 'fix' }) as AgentLoopStep, 2, { again: false, steer: null, files: [], earlier })).toContain('loses the last row');
  });
  it('asks the reviewer for a verdict and shows what changed', () => {
    const p = loopPrompt(r, review() as AgentLoopStep, 2, { again: false, steer: null, files: ['src/a.ts'] });
    expect(p).toContain('- src/a.ts');
    expect(p).toContain('VERDICT: PASS');
    expect(readVerdict(p).said).toBe(false);
  });
  it('says where a loop is', () => {
    expect(loopSentence(run({ rounds: [round(1, 'running', { steps: [result('work', 'running', { name: 'Worker', kind: 'work', agent: claude })] })] }), 0)).toBe('Round 1 of at most 10: Worker (Claude Code) is at work.');
    expect(loopSentence(run({ status: 'paused', rounds: [round(1, 'not-yet')], reason: { kind: 'stuck', text: 'No progress.' } }), 0)).toBe('Paused after 1 round. No progress.');
  });
});

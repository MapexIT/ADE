import { LoopRecipe, type LoopChoices, type LoopRun } from '@ade/contracts';
import { recipeProblems } from '@ade/session-core';
import { describe, expect, it, vi } from 'vitest';
import { buildRecipe, clisOf, commandLine, commandWords, newStep, pickAgents, planWords, RECIPES } from '../src/renderer/src/lib/loop-recipes.ts';

vi.mock('../src/renderer/src/lib/bridge.ts', () => ({ host: { call: vi.fn(), on: vi.fn() } }));
const { applyLoop, sortRuns } = await import('../src/renderer/src/lib/loop-runs.ts');

const agent = (agentId: 'codex' | 'claude-code' | 'opencode', reason: string | null = null) => ({ agentId, label: agentId, reason, version: null, models: [], fullAccess: false });
const choices: Pick<LoopChoices, 'agents' | 'checks'> = {
  agents: [agent('codex', 'not installed'), agent('claude-code'), agent('opencode')],
  checks: [{ id: '1', name: 'Test', command: ['npm', 'test'], cwd: '.', chosen: true }, { id: '2', name: 'Lint', command: ['npm', 'run', 'lint'], cwd: '.', chosen: false }],
};

describe('PL-22: recipes of the New loop dialog', () => {
  it('starts from valid recipes: only the goal, and the command of a number, are left to say', () => {
    // The user's own loop is first and starts empty.
    expect(RECIPES[0]!.id).toBe('custom');
    expect(buildRecipe('custom', choices).steps).toEqual([]);
    // Two of a kind can be told apart on the ring.
    const agent = buildRecipe('checks', choices).steps.flatMap((s) => (s.kind === 'work' ? s.agents : []))[0]!;
    const two = [newStep('check', [], agent)];
    expect(newStep('check', two, agent).name).toBe('Check 2');
    for (const { id } of RECIPES.slice(1)) {
      const r = { ...buildRecipe(id, choices), goal: 'x' };
      if (id === 'number') r.steps = r.steps.map((s) => (s.kind === 'check' && !s.command.length ? { ...s, command: ['size'] } : s));
      expect(recipeProblems(r), id).toEqual([]);
      expect(LoopRecipe.safeParse(r).success, id).toBe(true);
    }
  });

  it('gives the reviewer another CLI than the writer, and never one that is not installed', () => {
    expect(pickAgents(choices.agents).map((a) => a.agentId)).toEqual(['claude-code', 'opencode']);
    expect(clisOf(buildRecipe('reviewed', choices))).toEqual(['claude-code', 'opencode']);
    expect(pickAgents([agent('codex')]).map((a) => a.agentId)).toEqual(['codex', 'codex']);
  });

  it('uses the checks of the repository, and protects tests where a check decides', () => {
    const r = buildRecipe('checks', choices);
    expect(r.steps.filter((s) => s.kind === 'check')).toMatchObject([{ name: 'Test', command: ['npm', 'test'] }]);
    expect(r.protect).toContain('**/*.test.*');
    expect(buildRecipe('checks', { ...choices, checks: [] }).steps).toHaveLength(2);
  });

  it('gives every step its own id', () => {
    const a = newStep('work', [], { agentId: 'codex', modelId: null });
    expect(newStep('work', [a], { agentId: 'codex', modelId: null }).id).not.toBe(a.id);
  });

  it('reads a command line into arguments and back, without a shell', () => {
    for (const argv of [['npm', 'test'], ['node', '-e', 'a "b" c'], ['x', ''], ['C:\\My Tools\\t.exe', '--a=b c']]) expect(commandWords(commandLine(argv))).toEqual(argv);
    expect(commandWords("  npm   run 'a b' ")).toEqual(['npm', 'run', 'a b']);
    expect(commandWords('')).toEqual([]);
  });

  it('says what it may spend', () => {
    expect(planWords({ ...buildRecipe('reviewed', choices) })).toBe('At most 3 rounds, each with 2 agent turns and 1 check: up to 6 agent turns on your plans, in 120 minutes at most.');
  });

  it('keeps loops that have not ended first', () => {
    const run = (id: string, status: LoopRun['status'], createdAt: string) => ({ id, status, createdAt }) as LoopRun;
    const list = sortRuns([run('a', 'done', '3'), run('b', 'paused', '1'), run('c', 'done', '4')]);
    expect(list.map((r) => r.id)).toEqual(['b', 'c', 'a']);
    expect(applyLoop(list, 'b', run('b', 'done', '1')).map((r) => r.id)).toEqual(['c', 'a', 'b']);
    expect(applyLoop(list, 'c', null).map((r) => r.id)).toEqual(['b', 'a']);
  });
});

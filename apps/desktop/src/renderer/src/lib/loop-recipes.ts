import type { AgentId, LoopAgent, LoopAgentChoice, LoopChoices, LoopRecipe, LoopStep } from '@ade/contracts';
import { TEST_FILES } from '@ade/session-core';

/** PL-22: the recipes the New loop dialog starts from, and how its fields read. Pure and unit tested. */

export type RecipeId = 'checks' | 'backlog' | 'reviewed' | 'number' | 'interval' | 'custom';

export const RECIPES: readonly { id: RecipeId; title: string; line: string; goal: string }[] = [
  { id: 'custom', title: 'Your own loop', line: 'Start from an empty ring and put agents and checks on it in any order.', goal: 'What should the loop reach?' },
  { id: 'checks', title: 'Fix until checks pass', line: 'An agent works, ADE runs your checks, and what failed goes into the next round.', goal: 'Which checks should pass, and what must not change on the way?' },
  { id: 'reviewed', title: 'Writer and reviewer', line: 'One CLI writes, another reads it with fresh eyes, until the reviewer passes it.', goal: 'What should be built, and what does good look like?' },
  { id: 'backlog', title: 'Work through a backlog', line: 'One item of a Markdown list per round, each with a clean memory, until every box is ticked.', goal: 'What is the list for, and what counts as finished for one item?' },
  { id: 'number', title: 'Improve a number', line: 'Size, speed, coverage: a round that does not make it better is taken back.', goal: 'Which number should get better, and what must keep working?' },
  { id: 'interval', title: 'Repeat on an interval', line: 'The same task every so many minutes, for as many rounds as you allow.', goal: 'What should be done each time?' },
];

/** The first CLIs that can be chosen, a different one for a second role where there is one. */
export function pickAgents(agents: readonly LoopAgentChoice[]): [LoopAgent, LoopAgent] {
  const usable = agents.filter((a) => !a.reason);
  const first = usable[0] ?? agents[0];
  const second = usable.find((a) => a.agentId !== first?.agentId) ?? first;
  const of = (a: LoopAgentChoice | undefined): LoopAgent => ({ agentId: a?.agentId ?? 'claude-code', modelId: null });
  return [of(first), of(second)];
}

/** A step id nothing else in the recipe has. */
export function freeId(steps: readonly LoopStep[], kind: string): string {
  let n = 1;
  while (steps.some((s) => s.id === `${kind}-${n}`)) n++;
  return `${kind}-${n}`;
}

/** A name nothing else in the recipe has, so two checks can be told apart on the ring. */
function freeName(steps: readonly LoopStep[], name: string): string {
  let n = 1;
  while (steps.some((s) => s.name === (n === 1 ? name : `${name} ${n}`))) n++;
  return n === 1 ? name : `${name} ${n}`;
}

export function newStep(kind: LoopStep['kind'], steps: readonly LoopStep[], agent: LoopAgent): LoopStep {
  const id = freeId(steps, kind);
  switch (kind) {
    case 'work':
      return { kind, id, name: freeName(steps, 'Worker'), agents: [agent], turns: 'round', memory: 'fresh', instructions: '' };
    case 'review':
      return { kind, id, name: freeName(steps, 'Reviewer'), agents: [agent], turns: 'round', memory: 'fresh', instructions: '' };
    case 'check':
      return { kind, id, name: freeName(steps, 'Check'), command: [], cwd: '.', minutes: 15, metric: null };
    case 'backlog':
      return { kind, id, name: freeName(steps, 'Backlog'), path: 'TODO.md' };
  }
}

export function buildRecipe(id: RecipeId, choices: Pick<LoopChoices, 'agents' | 'checks'>): LoopRecipe {
  const [first, second] = pickAgents(choices.agents);
  const steps: LoopStep[] = [];
  const add = (kind: LoopStep['kind'], agent = first, over: object = {}) => steps.push({ ...newStep(kind, steps, agent), ...over } as LoopStep);
  const checks = () => {
    const chosen = choices.checks.filter((c) => c.chosen);
    for (const c of chosen.length ? chosen : choices.checks.slice(0, 1)) add('check', first, { name: c.name.slice(0, 60), command: c.command, cwd: c.cwd || '.' });
  };
  // The user's own loop starts empty: nothing to undo first.
  if (id !== 'custom') add('work');
  if (id === 'checks') {
    checks();
    if (steps.length === 1) add('check');
  } else if (id === 'reviewed') {
    checks();
    add('review', second);
  } else if (id === 'backlog') {
    checks();
    add('backlog');
  } else if (id === 'number') {
    checks();
    add('check', first, { name: 'Number', metric: { pattern: '', better: 'lower', target: null, minChange: 0 } });
  }
  return {
    name: RECIPES.find((r) => r.id === id)!.title.replace('Your own loop', 'My loop'),
    goal: '',
    steps,
    keep: id === 'number' ? 'better' : 'always',
    protect: id === 'checks' || id === 'number' ? [...TEST_FILES] : [],
    everyMinutes: id === 'interval' ? 60 : 0,
    // A reviewer always finds something more: three rounds, then the user looks.
    stop: { rounds: id === 'reviewed' ? 3 : id === 'backlog' ? 20 : 10, minutes: id === 'interval' ? 720 : 120, costUsd: null, tokens: null, stuck: 3 },
    permissionProfile: 'auto-edit',
    fullAccess: false,
    lessons: true,
  };
}

/** A command as one line, quoted where an argument needs it, and back. No shell reads it. */
export function commandLine(argv: readonly string[]): string {
  return argv.map((a) => (a && !/[\s"']/.test(a) ? a : `"${a.replaceAll('"', '\\"')}"`)).join(' ');
}
export function commandWords(line: string): string[] {
  const out: string[] = [];
  let word = '';
  let open: string | null = null;
  let any = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (open) {
      if (c === '\\' && line[i + 1] === '"' && open === '"') word += line[++i];
      else if (c === open) open = null;
      else word += c;
    } else if (c === '"' || c === "'") {
      open = c;
      any = true;
    } else if (/\s/.test(c)) {
      if (word || any) out.push(word);
      word = '';
      any = false;
    } else word += c;
  }
  if (word || any) out.push(word);
  return out;
}

export const agentKey = (a: LoopAgent) => `${a.agentId}|${a.modelId ?? ''}`;

/** How many different CLIs a recipe uses. */
export const clisOf = (r: Pick<LoopRecipe, 'steps'>): AgentId[] => [...new Set(r.steps.flatMap((s) => (s.kind === 'work' || s.kind === 'review' ? s.agents.map((a) => a.agentId) : [])))];

/** What the loop will do, in one sentence, before it starts. */
export function planWords(r: LoopRecipe): string {
  const turns = r.steps.filter((s) => s.kind === 'work' || s.kind === 'review').length;
  const checks = r.steps.length - turns;
  const every = r.everyMinutes ? `, one every ${r.everyMinutes} minutes` : '';
  return `At most ${r.stop.rounds} ${r.stop.rounds === 1 ? 'round' : 'rounds'}${every}, each with ${turns} agent ${turns === 1 ? 'turn' : 'turns'}${checks ? ` and ${checks} ${checks === 1 ? 'check' : 'checks'}` : ''}: up to ${turns * r.stop.rounds} agent ${turns * r.stop.rounds === 1 ? 'turn' : 'turns'} on your plans, in ${r.stop.minutes} minutes at most.`;
}

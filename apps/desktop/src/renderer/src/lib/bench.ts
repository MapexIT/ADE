import { AGENT_LABELS, BENCH_DEFAULT_MINUTES, type BenchAgentChoice, type BenchAttempt, type BenchCloseness, type BenchConfig, type BenchOptions, type BenchRun, type BenchScore } from '@ade/contracts';
import { closenessText, costTotal, durationText, heldOutText, NOT_REPORTED, tokenTotal } from '@ade/session-core';
import { create } from 'zustand';
import { host } from './bridge.ts';
import { DEFAULT_AGENT } from './default-agent.ts';

/**
 * HI-16 Bench: the runs of each workspace, kept fresh from `bench.changed`, and the page's wording. The helpers are
 * pure and unit tested.
 */

interface BenchStore {
  runs: Record<string, BenchRun[]>;
  load(workspaceId: string): Promise<void>;
}

export const useBench = create<BenchStore>((set) => ({
  runs: {},
  async load(workspaceId) {
    const runs = await host.call('bench.list', { workspaceId });
    set((s) => ({ runs: { ...s.runs, [workspaceId]: runs } }));
  },
}));

/** Applies a changed run (or its deletion) to the list of its workspace, newest first. */
export function applyRun(list: readonly BenchRun[], runId: string, run: BenchRun | null): BenchRun[] {
  if (!run) return list.filter((r) => r.id !== runId);
  const i = list.findIndex((r) => r.id === runId);
  if (i === -1) return [run, ...list].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  return list.map((r) => (r.id === runId ? run : r));
}

export function followBench(): () => void {
  return host.on('bench.changed', ({ workspaceId, runId, run }) => {
    const s = useBench.getState();
    useBench.setState({ runs: { ...s.runs, [workspaceId]: applyRun(s.runs[workspaceId] ?? [], runId, run) } });
  });
}

// ------------------------------------------------------------------ defaults

export const defaultOptions = (checkIds: string[]): BenchOptions => ({
  where: 'worktree',
  permissionProfile: 'ask',
  refuseUnanswered: false,
  followUps: false,
  minutes: BENCH_DEFAULT_MINUTES,
  costLimitUsd: null,
  keepWorktrees: false,
  checkIds,
});

/** A new configuration row: the first installed agent with its own defaults. */
export function newConfig(agents: readonly BenchAgentChoice[], taken: readonly BenchConfig[]): BenchConfig {
  const agent = agents.find((a) => !a.reason) ?? agents[0];
  let n = taken.length + 1;
  while (taken.some((c) => c.key === `c${n}`)) n++;
  return { key: `c${n}`, agentId: agent?.agentId ?? DEFAULT_AGENT, modelId: null, modeId: null, lessons: true, repeats: 1 };
}

// ------------------------------------------------------------------ wording

export const PROFILE_WORDS: Record<BenchOptions['permissionProfile'], string> = {
  ask: 'Ask',
  'auto-edit': 'Auto edit',
  autonomous: 'Autonomous',
  'read-only': 'Read only',
};

export const WHERE_WORDS: Record<BenchOptions['where'], { label: string; sentence: string }> = {
  worktree: {
    label: 'Worktree',
    sentence: 'Each attempt gets its own worktree at the task’s base commit. The repository’s later commits can still be seen; an attempt that names them is marked “Looked at later history”.',
  },
  isolated: {
    label: 'Isolated copy',
    sentence: 'Each attempt works in a temporary repository outside this folder that holds the base commit’s files as one commit, so later history cannot be seen.',
  },
};

export const agentLabel = (id: string) => AGENT_LABELS[id as keyof typeof AGENT_LABELS] ?? id;

/** Why a model or mode choice reads "not supported": the agent never advertised any. */
export function choiceWords(list: readonly { id: string }[], kind: 'models' | 'modes'): string | null {
  return list.length ? null : `Not supported: the agent has not advertised any ${kind} to ADE yet (start one session with it first).`;
}

export function tokensWords(s: Pick<BenchScore, 'tokens' | 'tokensPartial'>): string {
  if (s.tokens === null) return NOT_REPORTED;
  return tokenTotal(s.tokensPartial ? [s.tokens, null] : [s.tokens]);
}

export function costWords(s: Pick<BenchScore, 'costUsd' | 'costPartial'>): string {
  if (s.costUsd === null) return NOT_REPORTED;
  return costTotal(s.costPartial ? [s.costUsd, null] : [s.costUsd]);
}

/** The evidence panel's lines for one attempt, each a label and words. */
export function evidenceLines(a: Pick<BenchAttempt, 'score' | 'laterHistory' | 'note'>): { label: string; value: string }[] {
  const s = a.score;
  if (!s) return [{ label: 'Result', value: a.note ?? 'No score yet' }];
  const checks = s.checks.length
    ? s.checks.map((c) => `${c.name}: ${c.status === 'passes' ? 'passes' : c.status === 'fails' ? `fails (${c.problems} ${c.problems === 1 ? 'problem' : 'problems'})` : `could not run (${c.reason ?? 'unknown'})`}`).join('; ')
    : 'No checks chosen';
  const closeLine = (c: BenchCloseness) =>
    `${c.both.length} in both, ${c.onlyLanded.length} only in landed, ${c.onlyAttempt.length} only in this attempt; ${closenessText(c)}`;
  const lines = [
    { label: 'Checks', value: checks },
    { label: 'Held-out tests', value: heldOutText(s.heldOut).replace(/^Held-out tests: /, '') },
    { label: 'Closeness to what landed', value: closeLine(s.closeness) },
    { label: 'Size', value: `${s.size.files} ${s.size.files === 1 ? 'file' : 'files'}, +${s.size.added} −${s.size.removed}` },
    {
      label: 'Steering',
      value: `${s.steering.turns} ${s.steering.turns === 1 ? 'turn' : 'turns'}, ${s.steering.asked} needed you, ${s.steering.refused} refused, ${s.steering.loops} loop ${s.steering.loops === 1 ? 'warning' : 'warnings'}`,
    },
    { label: 'Receipt items open', value: String(s.receiptOpen) },
    { label: 'Sensitive findings', value: String(s.sensitive) },
    { label: 'Outside the landed paths', value: s.outsideFence.length ? s.outsideFence.slice(0, 5).join(', ') + (s.outsideFence.length > 5 ? ` and ${s.outsideFence.length - 5} more` : '') : 'None' },
    { label: 'Time working', value: durationText(s.durationMs) },
    { label: 'Tokens', value: tokensWords(s) },
    { label: 'Cost', value: costWords(s) },
  ];
  if (a.laterHistory.length) lines.push({ label: 'Looked at later history', value: a.laterHistory.join(', ') });
  if (a.note) lines.push({ label: 'Note', value: a.note });
  return lines;
}

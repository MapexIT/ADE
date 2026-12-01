import type { BulkItem, BulkRun, SessionState, WorkflowRunView } from '@ade/contracts';
import { STATE_LABELS } from '@ade/session-core';

/**
 * CO-15: where each item of a bulk start is, in words, derived from the item and the live state of its session or
 * workflow run (nothing extra is sent). Pure.
 */
export type BulkPhase = 'pending' | 'queued' | 'running' | 'needs-you' | 'finished' | 'failed' | 'cancelled';

export interface ItemProgress {
  phase: BulkPhase;
  words: string;
  /** A start that failed can be started again. */
  canRetry: boolean;
  /** Still waiting for a slot, so Cancel can discard it before it starts. */
  canCancel: boolean;
  /** The sessions this item made (its own, or its workflow run's steps). */
  sessionIds: string[];
}

export interface Lookup {
  sessionState(id: string): SessionState | null;
  run(id: string): WorkflowRunView | null;
  /** WF-19's line for a run ("Step 2 of 4: Build"). */
  runLine(run: WorkflowRunView): string;
}

const SESSION_PHASE: Record<SessionState, BulkPhase> = {
  queued: 'queued',
  starting: 'running',
  working: 'running',
  'waiting-on-user': 'needs-you',
  ready: 'finished',
  interrupted: 'needs-you',
  landed: 'finished',
  discarded: 'finished',
};

export function itemProgress(item: BulkItem, kind: BulkRun['kind'], look: Lookup): ItemProgress {
  const none = { canRetry: false, canCancel: false, sessionIds: [] as string[] };
  if (item.status === 'pending') return { ...none, phase: 'pending', words: 'Not started yet' };
  if (item.status === 'failed') return { ...none, phase: 'failed', words: `Failed to start: ${item.error ?? 'no reason given'}`, canRetry: true, sessionIds: item.sessionId ? [item.sessionId] : [] };
  if (item.status === 'cancelled') return { ...none, phase: 'cancelled', words: 'Cancelled before it started', sessionIds: item.sessionId ? [item.sessionId] : [] };
  if (kind === 'agent') {
    const state = item.sessionId ? look.sessionState(item.sessionId) : null;
    if (!state) return { ...none, phase: 'running', words: 'Starting', sessionIds: item.sessionId ? [item.sessionId] : [] };
    const phase = SESSION_PHASE[state];
    const words = state === 'queued' ? 'Queued: waits for a free slot' : state === 'starting' || state === 'working' ? `Running · ${STATE_LABELS[state]}` : STATE_LABELS[state];
    return { ...none, phase, words, canCancel: state === 'queued', sessionIds: [item.sessionId!] };
  }
  const run = item.runId ? look.run(item.runId) : null;
  if (!run) return { ...none, phase: 'running', words: 'Starting the run' };
  const sessionIds = run.nodes.flatMap((n) => (n.sessionId ? [n.sessionId] : []));
  const line = look.runLine(run);
  switch (run.status) {
    case 'running': {
      const queued = run.nodes.some((n) => n.status === 'running' && n.sessionId && look.sessionState(n.sessionId) === 'queued');
      return queued
        ? { phase: 'queued', words: `Queued: waits for a free slot · ${line}`, canRetry: false, canCancel: true, sessionIds }
        : { phase: 'running', words: `Running · ${line}`, canRetry: false, canCancel: false, sessionIds };
    }
    case 'waiting-gate':
      return { phase: 'needs-you', words: `Waiting for you · ${line}`, canRetry: false, canCancel: false, sessionIds };
    case 'paused':
      return { phase: 'needs-you', words: `Paused${run.pauseReason ? `: ${run.pauseReason}` : ''}`, canRetry: false, canCancel: false, sessionIds };
    case 'succeeded':
      return { phase: 'finished', words: 'Run finished', canRetry: false, canCancel: false, sessionIds };
    case 'failed':
      return { phase: 'failed', words: `Run failed · ${line}`, canRetry: false, canCancel: false, sessionIds };
    case 'cancelled':
      return { phase: 'cancelled', words: 'Run cancelled', canRetry: false, canCancel: false, sessionIds };
  }
}

export type BulkCounts = Record<BulkPhase, number>;

export function bulkCounts(progress: readonly ItemProgress[]): BulkCounts {
  const counts: BulkCounts = { pending: 0, queued: 0, running: 0, 'needs-you': 0, finished: 0, failed: 0, cancelled: 0 };
  for (const p of progress) counts[p.phase]++;
  return counts;
}

/**
 * "Bulk start · 12 sessions · 3 running, 9 queued, 0 failed": running, queued and failed always; the other states
 * only when some item is in them.
 */
export function bulkHeadline(run: Pick<BulkRun, 'kind' | 'items'>, counts: BulkCounts): string {
  const n = run.items.length;
  const what = run.kind === 'agent' ? (n === 1 ? '1 session' : `${n} sessions`) : n === 1 ? '1 workflow run' : `${n} workflow runs`;
  const parts = [`${counts.running} running`, `${counts.queued} queued`, `${counts.failed} failed`];
  if (counts['needs-you']) parts.push(`${counts['needs-you']} waiting on you`);
  if (counts.finished) parts.push(`${counts.finished} finished`);
  if (counts.cancelled) parts.push(`${counts.cancelled} cancelled`);
  if (counts.pending) parts.push(`${counts.pending} not started yet`);
  return `Bulk start · ${what} · ${parts.join(', ')}`;
}

/** The sentence above the Start button: how many start, and what the PL-02 cap does to them. */
export function capLine(kind: BulkRun['kind'], count: number, cap: number, live: number): string {
  const free = Math.max(0, cap - live);
  const busy = live ? ` ${live === 1 ? '1 session is' : `${live} sessions are`} already running, so ${free === 0 ? 'none start' : `${free} can start`} straight away.` : '';
  if (kind === 'agent') {
    return `Starts ${count} ${count === 1 ? 'session' : 'sessions'}. Up to ${cap} run at once (concurrency cap); the rest wait as Queued.${busy}`;
  }
  return `Starts ${count} workflow ${count === 1 ? 'run' : 'runs'} now. Each agent step is a session: up to ${cap} run at once (concurrency cap); the rest wait as Queued.${busy}`;
}

import type { PrBoard, PrCheck, PrRow, PrState } from '@ade/contracts';
import { create } from 'zustand';
import { host } from './bridge.ts';
import { clock } from './format.ts';

/** RV-19: the Pull requests page's board per workspace, and the page's wording. The helpers are pure and unit tested. */

/** The page checks GitHub this often while it is visible and the window has focus. */
export const POLL_MS = 3 * 60_000;
/** Merged and closed pull requests stay under "Finished" this long. */
export const FINISHED_DAYS = 14;

interface PullRequestStore {
  boards: Record<string, PrBoard>;
  /** Workspaces with a refresh on its way. */
  checking: Record<string, boolean>;
  load(workspaceId: string, refresh: boolean): Promise<void>;
}

export const usePullRequests = create<PullRequestStore>((set) => ({
  boards: {},
  checking: {},
  async load(workspaceId, refresh) {
    if (refresh) set((s) => ({ checking: { ...s.checking, [workspaceId]: true } }));
    try {
      const board = await host.call('pullRequests.board', { workspaceId, refresh });
      set((s) => ({ boards: { ...s.boards, [workspaceId]: board } }));
    } finally {
      if (refresh) set((s) => ({ checking: { ...s.checking, [workspaceId]: false } }));
    }
  },
}));

/** Reloads a workspace's board (without asking GitHub) whenever the host says it changed. Returns the unsubscribe. */
export function followPullRequests(): () => void {
  return host.on('pullRequests.changed', ({ workspaceId }) => void usePullRequests.getState().load(workspaceId, false).catch(() => undefined));
}

/** Pull requests whose next step is the user's: the count on the tab. */
export const yoursCount = (board: PrBoard | undefined): number => board?.rows.filter((r) => r.next.yours).length ?? 0;

export const STATE_WORD: Record<PrState, string> = { open: 'Open', draft: 'Draft', merged: 'Merged', closed: 'Closed' };

const minutesAgo = (iso: string, now: number) => Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));

/** "Checked 2 minutes ago", or "Could not reach GitHub · last checked 14:02" while offline. */
export function checkedLine(board: Pick<PrBoard, 'checkedAt' | 'problem'>, now: number): string {
  if (board.problem === 'offline') return board.checkedAt ? `Could not reach GitHub · last checked ${clock(Date.parse(board.checkedAt))}` : 'Could not reach GitHub';
  if (!board.checkedAt) return 'Not checked yet';
  const m = minutesAgo(board.checkedAt, now);
  if (m < 1) return 'Checked just now';
  if (m < 60) return `Checked ${m} minute${m === 1 ? '' : 's'} ago`;
  return `Checked at ${clock(Date.parse(board.checkedAt))}`;
}

/** How a failing check compares with the base branch, in words. */
export function attribution(c: Pick<PrCheck, 'onBase' | 'sentInTurn'>, base: string): string {
  const where = c.onBase === 'fails' ? `Fails on ${base || 'the base'} too` : c.onBase === 'passes' ? 'New in this pull request' : c.onBase === 'not-compared' ? 'Not compared' : 'Not known on the base';
  return c.sentInTurn ? `${where} · Sent in turn ${c.sentInTurn}` : where;
}

export interface PlacedRow {
  row: PrRow;
  /** 1 when the row is stacked under the row above it (PL-08). */
  depth: 0 | 1;
}

/**
 * The page's two lists: open pull requests (a stacked one right under the one it sits on), and "Finished": merged
 * or closed in the last 14 days, and open ones whose session ended. Older finished ones are left out.
 */
export function sections(rows: readonly PrRow[], now: number): { active: PlacedRow[]; finished: PrRow[] } {
  const cutoff = now - FINISHED_DAYS * 86_400_000;
  const finished = rows.filter((r) => r.state === 'merged' || r.state === 'closed' || r.next.kind === 'session-ended');
  const recent = finished.filter((r) => r.next.kind === 'session-ended' || !r.finishedAt || Date.parse(r.finishedAt) >= cutoff);
  const open = rows.filter((r) => !finished.includes(r));
  const numbers = new Set(open.map((r) => r.number));
  const top = open.filter((r) => r.stackedOn === null || !numbers.has(r.stackedOn));
  const active: PlacedRow[] = [];
  for (const r of top) {
    active.push({ row: r, depth: 0 });
    for (const up of open.filter((u) => u !== r && u.stackedOn !== null && u.stackedOn === r.number)) active.push({ row: up, depth: 1 });
  }
  return { active, finished: recent };
}

/** The rows the batch "Send failing checks to their sessions" covers. */
export const batchCandidates = (rows: readonly PrRow[]) => rows.filter((r) => r.next.kind === 'checks-fail');

/** The message "Ask the agent to merge" leaves in the session's composer, for the user to edit and send. */
export function mergeRequest(row: Pick<PrRow, 'branch' | 'ahead' | 'url'>, files: readonly string[] = []): string {
  const what = row.ahead ? `${row.ahead} commit${row.ahead === 1 ? '' : 's'}` : 'commits';
  const list = files.length ? ` They change ${files.slice(0, 20).join(', ')}${files.length > 20 ? ` and ${files.length - 20} more` : ''}.` : '';
  return `GitHub has ${what} on ${row.branch} (${row.url}) that this worktree does not have.${list} Fetch origin/${row.branch} and merge it into this branch, keeping both their changes and yours, and resolve any conflicts. Then say what you merged and decided.`;
}

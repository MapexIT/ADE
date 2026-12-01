import { slugify } from '@ade/git';
import { branchSlug } from '@ade/session-core';
import type { BulkItem, SessionState, WorkflowRunView } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import { clickItem, columnState, emptySelection, keepListed, toggleColumn } from '../src/renderer/src/lib/bulk-select.ts';
import { bulkCounts, bulkHeadline, capLine, itemProgress, type Lookup } from '../src/renderer/src/lib/bulk-progress.ts';

const order = ['a', 'b', 'c', 'd', 'e'];

describe('CO-15 selection model', () => {
  it('ticks and unticks one item and remembers it as the anchor', () => {
    const one = clickItem(emptySelection, 'b', order, false);
    expect([...one.keys]).toEqual(['b']);
    expect(one.anchor).toBe('b');
    expect([...clickItem(one, 'b', order, false).keys]).toEqual([]);
  });

  it('shift-click selects the range from the anchor, in either direction', () => {
    const down = clickItem(clickItem(emptySelection, 'b', order, false), 'd', order, true);
    expect([...down.keys].sort()).toEqual(['b', 'c', 'd']);
    const up = clickItem(clickItem(emptySelection, 'd', order, false), 'a', order, true);
    expect([...up.keys].sort()).toEqual(['a', 'b', 'c', 'd']);
    // Without an anchor in this column, Shift behaves like a plain click.
    expect([...clickItem({ keys: new Set(['x']), anchor: 'x' }, 'c', order, true).keys].sort()).toEqual(['c', 'x']);
  });

  it('Select all in a column skips items with a session in progress, then clears', () => {
    const busy = new Set(['c']);
    const all = toggleColumn(emptySelection, order, busy);
    expect([...all.keys].sort()).toEqual(['a', 'b', 'd', 'e']);
    expect(columnState(all, order, busy)).toBe('all');
    expect(columnState(emptySelection, order, busy)).toBe('none');
    expect(columnState(clickItem(emptySelection, 'a', order, false), order, busy)).toBe('some');
    // A busy item ticked by hand is cleared along with the rest.
    const withBusy = clickItem(all, 'c', order, false);
    expect([...toggleColumn(withBusy, order, busy).keys]).toEqual([]);
  });

  it('drops ticks on items that are no longer listed', () => {
    const sel = { keys: new Set(['a', 'z']), anchor: 'z' };
    const kept = keepListed(sel, new Set(order));
    expect([...kept.keys]).toEqual(['a']);
    expect(kept.anchor).toBeNull();
    const same = { keys: new Set(['a']), anchor: 'a' };
    expect(keepListed(same, new Set(order))).toBe(same);
  });
});

const base: BulkItem = { key: 'k', title: 'T', branch: null, workItemRef: null, status: 'started', sessionId: 's1', runId: null, error: null, attempts: 1 };

function lookup(states: Record<string, SessionState>, runs: Record<string, WorkflowRunView> = {}): Lookup {
  return { sessionState: (id) => states[id] ?? null, run: (id) => runs[id] ?? null, runLine: () => 'Step 1 of 2: Build' };
}

const wfRun = (status: WorkflowRunView['status'], sessionId: string | null): WorkflowRunView => ({
  id: 'r1',
  workspaceId: 'w',
  workflowId: 'repo:build.yaml',
  workflowName: 'Build',
  status,
  current: 'build',
  active: ['build'],
  rounds: {},
  pauseReason: null,
  nodes: [{ id: 'build', type: 'agent', title: 'Build', detail: '', status: status === 'running' ? 'running' : 'passed', attempts: 1, sessionId, startedAt: 1, endedAt: null, summary: '' }],
  edges: [],
  createdAt: '2026-12-01T00:00:00Z',
  log: [],
} as unknown as WorkflowRunView);

describe('CO-15 progress in words', () => {
  it('reads each agent session state as a word', () => {
    expect(itemProgress(base, 'agent', lookup({ s1: 'queued' }))).toMatchObject({ phase: 'queued', canCancel: true, words: 'Queued: waits for a free slot' });
    expect(itemProgress(base, 'agent', lookup({ s1: 'working' }))).toMatchObject({ phase: 'running', words: 'Running · Working' });
    expect(itemProgress(base, 'agent', lookup({ s1: 'ready' }))).toMatchObject({ phase: 'finished', words: 'Ready for review' });
    expect(itemProgress({ ...base, status: 'failed', error: 'Agent not installed' }, 'agent', lookup({}))).toMatchObject({ phase: 'failed', canRetry: true, words: 'Failed to start: Agent not installed' });
    expect(itemProgress({ ...base, status: 'cancelled' }, 'agent', lookup({ s1: 'discarded' }))).toMatchObject({ phase: 'cancelled', canCancel: false });
    expect(itemProgress({ ...base, status: 'pending', sessionId: null }, 'agent', lookup({}))).toMatchObject({ phase: 'pending', words: 'Not started yet' });
  });

  it('reads a workflow run as its step, queued while its agent step waits for a slot', () => {
    const item = { ...base, sessionId: null, runId: 'r1' };
    expect(itemProgress(item, 'workflow', lookup({ s9: 'queued' }, { r1: wfRun('running', 's9') }))).toMatchObject({ phase: 'queued', canCancel: true, words: 'Queued: waits for a free slot · Step 1 of 2: Build', sessionIds: ['s9'] });
    expect(itemProgress(item, 'workflow', lookup({ s9: 'working' }, { r1: wfRun('running', 's9') }))).toMatchObject({ phase: 'running', words: 'Running · Step 1 of 2: Build' });
    expect(itemProgress(item, 'workflow', lookup({}, { r1: wfRun('waiting-gate', 's9') }))).toMatchObject({ phase: 'needs-you', words: 'Waiting for you · Step 1 of 2: Build' });
    expect(itemProgress(item, 'workflow', lookup({}, { r1: wfRun('failed', 's9') }))).toMatchObject({ phase: 'failed', canRetry: false });
  });

  it('sums the run up in one line', () => {
    const progress = [
      ...Array.from({ length: 3 }, () => itemProgress(base, 'agent', lookup({ s1: 'working' }))),
      ...Array.from({ length: 9 }, () => itemProgress(base, 'agent', lookup({ s1: 'queued' }))),
    ];
    const items = Array.from({ length: 12 }, () => base);
    expect(bulkHeadline({ kind: 'agent', items }, bulkCounts(progress))).toBe('Bulk start · 12 sessions · 3 running, 9 queued, 0 failed');
    const more = [...progress, itemProgress({ ...base, status: 'failed' }, 'agent', lookup({})), itemProgress(base, 'agent', lookup({ s1: 'ready' }))];
    expect(bulkHeadline({ kind: 'workflow', items: [...items, base, base] }, bulkCounts(more))).toBe('Bulk start · 14 workflow runs · 3 running, 9 queued, 1 failed, 1 finished');
  });

  it('states the real concurrency cap before anything starts', () => {
    expect(capLine('agent', 12, 3, 0)).toBe('Starts 12 sessions. Up to 3 run at once (concurrency cap); the rest wait as Queued.');
    expect(capLine('agent', 1, 3, 3)).toBe('Starts 1 session. Up to 3 run at once (concurrency cap); the rest wait as Queued. 3 sessions are already running, so none start straight away.');
    expect(capLine('workflow', 3, 2, 1)).toContain('Starts 3 workflow runs now. Each agent step is a session: up to 2 run at once');
  });
});

describe('CO-15 branch names', () => {
  it('slugs exactly as @ade/git names session branches', () => {
    for (const t of ['Fix login!', 'Ünïcode títle', '--a--b--', '', 'x'.repeat(90), 'MapexIT/ADE#7']) {
      expect(branchSlug(t, 30)).toBe(slugify(t, 30));
      expect(branchSlug(t, 20)).toBe(slugify(t, 20));
    }
  });
});

import { describe, expect, it } from 'vitest';
import type { WorkflowRunView } from '@ade/contracts';
import { runProgress, stepWord } from '../src/renderer/src/lib/run-progress.ts';
import { liveDuration } from '../src/renderer/src/lib/format.ts';

type Node = WorkflowRunView['nodes'][number];
const node = (id: string, type: string, status: Node['status'], extra: Partial<Node> = {}): Node => ({
  id,
  type,
  title: id[0]!.toUpperCase() + id.slice(1),
  detail: '',
  status,
  attempts: status === 'pending' ? 0 : 1,
  sessionId: null,
  startedAt: null,
  endedAt: null,
  summary: '',
  ...extra,
});
const edge = (from: string, to: string, when: 'pass' | 'fail' | null = null, cycle = false) => ({ from, to, when, cycle, maxRounds: cycle ? 2 : null });
const run = (status: WorkflowRunView['status'], nodes: Node[], edges: WorkflowRunView['edges'], active: string[] = []): WorkflowRunView => ({
  id: 'r',
  workspaceId: 'w',
  workflowId: 'wf',
  workflowName: 'Story',
  status,
  current: active[0] ?? null,
  active,
  rounds: {},
  pauseReason: null,
  nodes,
  edges,
  used: { turns: 0, minutes: 0, loops: 0, costUsd: 0 },
  budgets: {},
  log: [],
  createdAt: '2026-01-01T00:00:00Z',
});

const STORY = [edge('plan', 'approve'), edge('approve', 'build', 'pass'), edge('build', 'tests'), edge('tests', 'retry', 'fail'), edge('retry', 'build'), edge('tests', 'review', 'pass')];

describe('WF-19 run progress', () => {
  it('says which step a live run is at, of how many, and flows into it from the step before', () => {
    const r = run(
      'running',
      [
        node('plan', 'agent', 'passed', { endedAt: 10 }),
        node('approve', 'gate', 'passed', { endedAt: 20 }),
        node('build', 'agent', 'running', { startedAt: 30 }),
        node('tests', 'command', 'pending'),
        node('retry', 'loop', 'pending'),
        node('review', 'agent', 'pending'),
      ],
      STORY,
      ['build'],
    );
    const p = runProgress(r);
    expect(p.total).toBe(5);
    expect(p.current?.id).toBe('build');
    expect(p.line).toBe('Step 3 of 5: Build');
    expect(p.since).toBe(30);
    expect([...p.liveEdges]).toEqual([1]);
    expect([...p.travelled]).toEqual([0, 1]);
    expect(p.steps.map((s) => [s.id, s.word, s.index])).toEqual([
      ['plan', 'Done', 1],
      ['approve', 'Approved', 2],
      ['build', 'Running', 3],
      ['tests', 'Not started', 4],
      ['retry', 'Not started', null],
      ['review', 'Not started', 5],
    ]);
  });

  it('shows a waiting gate, a second attempt and parallel steps in words', () => {
    const gate = runProgress(run('waiting-gate', [node('plan', 'agent', 'passed', { endedAt: 1 }), node('approve', 'gate', 'waiting', { startedAt: 2 })], [edge('plan', 'approve')], ['approve']));
    expect(gate.line).toBe('Step 2 of 2: Approve · Waiting for you');
    expect(gate.current?.word).toBe('Waiting for you');

    const again = runProgress(run('running', [node('build', 'agent', 'running', { attempts: 2, startedAt: 5 }), node('tests', 'command', 'pending')], [edge('build', 'tests'), edge('tests', 'build', 'fail', true)], ['build']));
    expect(again.line).toBe('Step 1 of 2: Build · Attempt 2');
    // Sent round a cycle: the way back flows into the step.
    expect([...again.liveEdges]).toEqual([1]);

    const parallel = runProgress(run('running', [node('a', 'agent', 'running'), node('b', 'command', 'running')], [], ['a', 'b']));
    expect(parallel.line).toBe('Step 1 of 2: A · 1 more step at the same time');
    expect(parallel.alsoActive.map((s) => s.id)).toEqual(['b']);
  });

  it('says how a finished run ended and which steps it never reached', () => {
    const ok = runProgress(run('succeeded', [node('a', 'agent', 'passed', { endedAt: 1 }), node('b', 'agent', 'skipped'), node('c', 'agent', 'passed', { endedAt: 2 })], [edge('a', 'b', 'fail'), edge('a', 'c', 'pass')]));
    expect(ok.line).toBe('Finished · 2 of 3 steps done · 1 skipped');
    expect(ok.current).toBeNull();
    expect(ok.since).toBeNull();

    const failed = runProgress(run('failed', [node('a', 'agent', 'passed', { endedAt: 1 }), node('b', 'command', 'failed', { endedAt: 2 }), node('c', 'agent', 'pending')], [edge('a', 'b'), edge('b', 'c')]));
    expect(failed.line).toBe('Failed at step 2 of 3: B');
    expect(failed.steps.find((s) => s.id === 'c')?.word).toBe('Not reached');
    expect(failed.liveEdges.size).toBe(0);

    const paused = runProgress({ ...run('paused', [node('a', 'agent', 'passed', { endedAt: 1 }), node('b', 'agent', 'pending')], [edge('a', 'b')]), current: 'b' });
    expect(paused.line).toBe('Paused at step 2 of 2: B');
  });

  it('names every state in words', () => {
    expect(stepWord('pending', 'agent', 'running')).toBe('Not started');
    expect(stepWord('pending', 'agent', 'cancelled')).toBe('Not reached');
    expect(stepWord('failed', 'gate', 'running')).toBe('Rejected');
    expect(stepWord('skipped', 'agent', 'running')).toBe('Skipped');
    expect(stepWord('stopped', 'agent', 'cancelled')).toBe('Stopped');
    expect(liveDuration(12_400)).toBe('12 s');
    expect(liveDuration(72_000)).toBe('1 m 12 s');
    expect(liveDuration(3_840_000)).toBe('1 h 4 m');
  });
});

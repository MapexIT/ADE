import type { BackgroundStart, DistributiveOmit, NewSessionEvent, SessionEvent } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import {
  applyEvent,
  backgroundCounts,
  backgroundDigest,
  backgroundList,
  backgroundStatusText,
  deriveBackground,
  deriveSubagents,
  emptyView,
} from '../src/index.ts';

let seq = 0;
let clock = 0;
const ev = (e: DistributiveOmit<NewSessionEvent, 'sessionId'>): SessionEvent =>
  ({ sessionId: 's1', seq: seq++, ts: new Date(Date.UTC(2026, 0, 1, 0, 0, clock++)).toISOString(), ...e }) as SessionEvent;
const bg = (b: Partial<BackgroundStart>): BackgroundStart => ({ kind: 'shell', taskId: null, command: null, description: null, outputPath: null, ...b });
const call = (id: string, title: string, background?: BackgroundStart, parent?: string) =>
  ev({ type: 'tool.call', toolCallId: id, title, kind: 'execute', status: 'pending', content: [], locations: [], ...(background ? { background } : {}), ...(parent ? { parentToolCallId: parent } : {}) });
const update = (id: string, status: 'completed' | 'failed' | null, text: string | null, background?: BackgroundStart) =>
  ev({ type: 'tool.update', toolCallId: id, title: null, status, content: text ? [{ type: 'text', text }] : null, ...(background ? { background } : {}) });
const report = (r: Partial<Extract<NewSessionEvent, { type: 'background.task' }>>) =>
  ev({ type: 'background.task', toolCallId: null, taskId: null, status: 'completed', exitCode: null, summary: null, stoppedBy: null, outputPath: null, ...r });

const reset = () => {
  seq = 0;
  clock = 0;
};

describe('WA-12 background tasks', () => {
  it('starts a task from a background shell call and fills in its id and output file from later reports', () => {
    reset();
    const s = deriveBackground([
      call('b1', 'pnpm dev', bg({ command: 'pnpm dev', description: 'Start the dev server' })),
      update('b1', 'completed', '```console\nCommand running in background with ID: bx1. Output is being written to: /tmp/claude/s/tasks/bx1.output\n```', bg({ outputPath: '/tmp/claude/s/tasks/bx1.output' })),
      update('b1', null, null, bg({ taskId: 'bx1' })),
    ]);
    const [t] = backgroundList(s);
    expect(t).toMatchObject({ id: 'b1', taskId: 'bx1', kind: 'shell', command: 'pnpm dev', description: 'Start the dev server', outputPath: '/tmp/claude/s/tasks/bx1.output', status: 'running', endedAt: null });
    expect(t!.launchResult).toMatch(/^Command running in background/);
    expect(backgroundCounts(s)).toEqual({ total: 1, running: 1 });
  });

  it('never makes a task from an output path alone, but keeps it for a call that turns out to be background', () => {
    reset();
    const s = deriveBackground([call('c1', 'pnpm build'), update('c1', 'completed', 'x', bg({ outputPath: '/tmp/tasks/b9.output' }))]);
    expect(backgroundList(s)).toEqual([]);
    reset();
    const s2 = deriveBackground([
      call('c1', 'pnpm build'),
      update('c1', 'completed', 'moved', bg({ outputPath: '/tmp/tasks/b9.output' })),
      update('c1', null, null, bg({ taskId: 'b9' })),
    ]);
    expect(backgroundList(s2)[0]).toMatchObject({ title: 'pnpm build', taskId: 'b9', outputPath: '/tmp/tasks/b9.output', startedAt: '2026-01-01T00:00:00.000Z' });
  });

  it('ends a task with its exit code, matched by tool call or task id', () => {
    reset();
    const s = deriveBackground([
      call('a', 'pnpm test', bg({ command: 'pnpm test', taskId: 'ta' })),
      call('b', 'pnpm lint', bg({ command: 'pnpm lint', taskId: 'tb' })),
      call('c', 'pnpm dev', bg({ command: 'pnpm dev', taskId: 'tc' })),
      report({ toolCallId: 'a', status: 'completed', exitCode: 0, summary: 'Background command "pnpm test" completed (exit code 0)' }),
      report({ taskId: 'tb', status: 'failed', exitCode: 2 }),
    ]);
    expect(s.byId.a).toMatchObject({ status: 'finished', exitCode: 0, endedAt: '2026-01-01T00:00:03.000Z' });
    expect(s.byId.b).toMatchObject({ status: 'failed', exitCode: 2 });
    expect(s.byId.c).toMatchObject({ status: 'running' });
    expect(backgroundStatusText(s.byId.a!)).toBe('Finished · exit 0');
    expect(backgroundStatusText(s.byId.b!)).toBe('Failed · exit 2');
    expect(backgroundCounts(s)).toEqual({ total: 3, running: 1 });
  });

  it('treats a completion with a non-zero exit code as a failure', () => {
    reset();
    const s = deriveBackground([call('a', 'x', bg({ taskId: 't' })), report({ taskId: 't', status: 'completed', exitCode: 1 })]);
    expect(s.byId.a!.status).toBe('failed');
  });

  it('records who stopped it; a later end keeps the stop but fills in what it lacked', () => {
    reset();
    const s = deriveBackground([
      call('a', 'tail -f log', bg({ taskId: 't' })),
      report({ taskId: 't', status: 'stopped', stoppedBy: 'agent' }),
      report({ taskId: 't', status: 'completed', exitCode: 143, summary: 'ended' }),
    ]);
    expect(s.byId.a).toMatchObject({ status: 'stopped', stoppedBy: 'agent', exitCode: 143, summary: 'ended' });
    expect(backgroundStatusText(s.byId.a!)).toBe('Stopped by the agent');
    expect(backgroundDigest(s.byId.a!, null).stoppedBy).toBe('The agent');
  });

  it('marks a start that failed as failed, and ignores reports about unknown tasks', () => {
    reset();
    const s = deriveBackground([call('a', 'x', bg({ command: 'x' })), update('a', 'failed', 'Permission denied'), report({ taskId: 'nope', status: 'failed' })]);
    expect(s.byId.a).toMatchObject({ status: 'failed', launchResult: 'Permission denied' });
    expect(Object.keys(s.byId)).toEqual(['a']);
  });

  it('says "unknown" for tasks still running when the agent went away', () => {
    reset();
    const s = deriveBackground([call('a', 'x', bg({ taskId: 't' })), ev({ type: 'session.state_changed', from: 'working', to: 'interrupted', reason: null })]);
    expect(s.byId.a).toMatchObject({ status: 'unknown' });
    expect(backgroundDigest(s.byId.a!, null).durationMs).toBeNull();
    // A late report still says how it really ended.
    const s2 = deriveBackground([...[call('a', 'x', bg({ taskId: 't' }))], ev({ type: 'session.state_changed', from: 'working', to: 'interrupted', reason: null }), report({ taskId: 't', status: 'completed', exitCode: 0 })]);
    expect(s2.byId.a!.status).toBe('finished');
  });

  it('keeps which sub-agent started a task, and a monitor kind', () => {
    reset();
    const s = deriveBackground([call('m', 'Monitor', bg({ kind: 'monitor', command: 'tail -f a.log', description: 'Watch the log' }), 'agent1')]);
    expect(s.byId.m).toMatchObject({ kind: 'monitor', parentId: 'agent1', description: 'Watch the log' });
  });

  it('digests a finished task deterministically from its output', () => {
    reset();
    const s = deriveBackground([call('a', 'pnpm test', bg({ taskId: 't' })), ev({ type: 'notice', level: 'info', text: 'x' }), report({ taskId: 't', status: 'completed', exitCode: 0 })]);
    const d = backgroundDigest(s.byId.a!, { lines: 120, tail: ['', 'Tests 12 passed', 'Done in 2s', ''] });
    expect(d).toEqual({ durationMs: 2000, exitCode: 0, outputLines: 120, lastLines: ['Tests 12 passed', 'Done in 2s'], stoppedBy: null });
    expect(backgroundDigest(s.byId.a!, null)).toMatchObject({ outputLines: null, lastLines: [] });
  });

  it('folds into the session view next to sub-agents, and is idempotent for replayed events', () => {
    reset();
    const events = [call('a', 'x', bg({ taskId: 't' })), report({ taskId: 't', status: 'completed', exitCode: 0 })];
    let v = emptyView();
    for (const e of [...events, ...events]) v = applyEvent(v, e);
    expect(v.background.byId.a!.status).toBe('finished');
    expect(v.background.order).toEqual(['a']);
  });

  it('ends a background sub-agent when its end is reported, with its last words as the report', () => {
    reset();
    const events = [
      ev({ type: 'tool.call', toolCallId: 'ag', title: 'Task', kind: 'think', status: 'pending', content: [], locations: [], subagent: { description: 'Scan', prompt: 'p', agentType: 'Explore', background: true } }),
      ev({ type: 'tool.update', toolCallId: 'ag', title: null, status: 'completed', content: null }),
      ev({ type: 'agent.message', messageId: 'm1', text: 'All clear.', parentToolCallId: 'ag' }),
    ];
    expect(deriveSubagents(events).byId.ag!.status).toBe('background');
    const done = deriveSubagents([...events, report({ toolCallId: 'ag', taskId: 'agentid', status: 'completed', summary: 'Agent "Scan" finished' })]);
    expect(done.byId.ag).toMatchObject({ status: 'finished', result: 'All clear.', endedAt: '2026-01-01T00:00:03.000Z' });
    expect(deriveSubagents([...events, report({ toolCallId: 'ag', status: 'failed' })]).byId.ag!.status).toBe('failed');
    expect(deriveSubagents([...events, report({ toolCallId: 'ag', status: 'stopped' })]).byId.ag!.status).toBe('cancelled');
    // Background tasks do not pick up sub-agents.
    expect(deriveBackground(events).order).toEqual([]);
  });
});

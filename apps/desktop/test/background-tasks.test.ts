import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { backgroundList, deriveBackground, deriveSubagents, projectSession, subagentCounts } from '@ade/session-core';
import { afterEach, describe, expect, it } from 'vitest';
import { createHost } from '../src/host/app.ts';
import { exitCodeOf, notificationTexts, outputReadable, readTaskOutput, taskNotifications } from '../src/host/claude-background.ts';
import { transcriptEvents } from '../src/host/claude-transcript.ts';
import { removeTemp } from './cleanup.ts';

/** Synthetic records in the shapes Claude Code writes (WA-12). Every value here is made up. */
const at = (s: number) => new Date(Date.UTC(2026, 10, 1, 9, 0, s)).toISOString();
const line = (r: object) => JSON.stringify(r);
const assistant = (s: number, content: object[]) => line({ type: 'assistant', uuid: `a${s}`, timestamp: at(s), message: { role: 'assistant', content } });
const result = (s: number, id: string, text: string, toolUseResult: object | null = null, isError = false) =>
  line({ type: 'user', uuid: `u${s}`, timestamp: at(s), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text, ...(isError ? { is_error: true } : {}) }] }, ...(toolUseResult ? { toolUseResult } : {}) });
const notification = (s: number, body: string) =>
  line({ type: 'user', uuid: `n${s}`, timestamp: at(s), isMeta: true, origin: { kind: 'task-notification', producer: 'session-task' }, message: { role: 'user', content: `<task-notification>${body}</task-notification>` } });
const note = (taskId: string, toolUseId: string, status: string, summary: string, output = '') =>
  `<task-id>${taskId}</task-id><tool-use-id>${toolUseId}</tool-use-id>${output ? `<output-file>${output}</output-file>` : ''}<status>${status}</status><summary>${summary}</summary>`;

describe('WA-12 Claude Code task notifications', () => {
  it('reads every finished notification and skips check-ins without a status', () => {
    const text = [
      `<task-notification>${note('b1', 'toolu_1', 'completed', 'Background command "Run tests" completed (exit code 0)', '/tmp/claude/x/tasks/b1.output')}</task-notification>`,
      '<task-notification><task-id>b2</task-id><summary>still running after 5m</summary></task-notification>',
      `<task-notification>${note('b3', 'toolu_3', 'failed', 'Background command "Lint" failed with exit code 2')}<result>ignore <status>completed</status></result></task-notification>`,
      `<task-notification>${note('b4', 'toolu_4', 'killed', 'Background command "Serve" was stopped')}</task-notification>`,
    ].join('\n');
    expect(taskNotifications(text)).toEqual([
      { taskId: 'b1', toolUseId: 'toolu_1', status: 'completed', exitCode: 0, summary: 'Background command "Run tests" completed (exit code 0)', outputFile: '/tmp/claude/x/tasks/b1.output' },
      { taskId: 'b3', toolUseId: 'toolu_3', status: 'failed', exitCode: 2, summary: 'Background command "Lint" failed with exit code 2', outputFile: null },
      { taskId: 'b4', toolUseId: 'toolu_4', status: 'stopped', exitCode: null, summary: 'Background command "Serve" was stopped', outputFile: null },
    ]);
  });

  it('takes the last exit code in a summary, since the description comes first', () => {
    expect(exitCodeOf('Background command "exit 3 on purpose" completed (exit code 0)')).toBe(0);
    expect(exitCodeOf('Monitor "Watch" ended without producing output (exit 1)')).toBe(1);
    expect(exitCodeOf('Background command "grep x" completed (exit code 1: No matches found)')).toBe(1);
    expect(exitCodeOf('Agent "Scan" finished')).toBeNull();
    expect(exitCodeOf(null)).toBeNull();
  });

  it('redacts secrets in a summary', () => {
    const [n] = taskNotifications(`<task-notification>${note('b1', 't', 'completed', 'Background command "curl -H token=abcdefghijklmnop" completed (exit code 0)')}</task-notification>`);
    expect(n!.summary).not.toContain('abcdefghijklmnop');
  });
});

describe('WA-12 where Claude Code writes a notification', () => {
  const body = `<task-notification>${note('b1', 'toolu_1', 'completed', 'Agent "Scan" finished')}</task-notification>`;
  const ends = (r: Record<string, unknown>) => notificationTexts(r).flatMap(taskNotifications).map((n) => n.toolUseId);

  it('reads it between turns, in the middle of a turn, and as soon as it is queued', () => {
    expect(ends({ type: 'user', message: { role: 'user', content: body } })).toEqual(['toolu_1']);
    expect(ends({ type: 'attachment', attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: body } })).toEqual(['toolu_1']);
    expect(ends({ type: 'queue-operation', operation: 'enqueue', content: body })).toEqual(['toolu_1']);
  });

  it('leaves other records alone', () => {
    expect(ends({ type: 'queue-operation', operation: 'remove', content: body })).toEqual([]);
    expect(ends({ type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', prompt: body } })).toEqual([]);
    expect(ends({ type: 'assistant', message: { role: 'assistant', content: body } })).toEqual([]);
  });
});

describe('WA-12 background task output', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) removeTemp(d);
  });

  it('reads only .output files under the temp folder or the worktree', () => {
    const temp = join(tmpdir(), 'x');
    expect(outputReadable(join(temp, 'claude', 's', 'tasks', 'b1.output'), null, temp)).toBe(true);
    expect(outputReadable(join(tmpdir(), 'wt', 'out', 'b1.output'), join(tmpdir(), 'wt'), temp)).toBe(true);
    expect(outputReadable(join(temp, 'claude', 'tasks', 'b1.txt'), null, temp)).toBe(false);
    expect(outputReadable(join(temp, '..', 'elsewhere', 'b1.output'), null, temp)).toBe(false);
    expect(outputReadable('tasks/b1.output', null, temp)).toBe(false);
  });

  it('returns the tail without colour codes or progress redraws, counts lines, and redacts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ade-bgout-'));
    dirs.push(dir);
    const file = join(dir, 'b1.output');
    writeFileSync(file, ['\u001b[32mstarting\u001b[0m', 'progress 10%\rprogress 100%', 'api_key=sk-abcdefghijklmnopqrstuv', 'done'].join('\n'));
    const r = readTaskOutput(file);
    expect(r).toMatchObject({ status: 'found', lines: 4, truncated: false });
    if (r.status !== 'found') return;
    expect(r.tail[0]).toBe('starting');
    expect(r.tail[1]).toBe('progress 100%');
    expect(r.tail[2]).not.toContain('sk-abcdefghijklmnopqrstuv');
    expect(r.tail[3]).toBe('done');
    expect(readTaskOutput(join(dir, 'missing.output'))).toMatchObject({ status: 'none' });
  });
});

describe('WA-12 background tasks from a Claude Code CLI transcript', () => {
  const cwd = join(tmpdir(), 'repo');
  const out = (id: string) => join(tmpdir(), 'claude', 'p', 's', 'tasks', `${id}.output`);
  const started = (id: string) => `Command running in background with ID: ${id}. Output is being written to: ${out(id)} You will be notified when it completes.`;
  const main = [
    line({ type: 'user', uuid: 'm0', timestamp: at(0), message: { role: 'user', content: 'Build and serve' } }),
    assistant(1, [
      { type: 'tool_use', id: 'toolu_t', name: 'Bash', input: { command: 'pnpm test', description: 'Run the tests', run_in_background: true } },
      { type: 'tool_use', id: 'toolu_l', name: 'Bash', input: { command: 'pnpm lint', run_in_background: true } },
      { type: 'tool_use', id: 'toolu_s', name: 'Bash', input: { command: 'pnpm dev' } },
      { type: 'tool_use', id: 'toolu_f', name: 'Bash', input: { command: 'ls' } },
      { type: 'tool_use', id: 'toolu_m', name: 'Monitor', input: { description: 'Watch CI', command: 'gh run watch', timeout_ms: 600000 } },
      { type: 'tool_use', id: 'toolu_g', name: 'Agent', input: { description: 'Scan deps', prompt: 'Scan.', subagent_type: 'Explore', run_in_background: true } },
    ]),
    result(2, 'toolu_t', started('bt'), { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bt' }),
    result(2, 'toolu_l', started('bl'), { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bl' }),
    // Moved to the background by Claude Code itself: no run_in_background, only the structured id.
    result(3, 'toolu_s', `Command was moved to the background (ID: bs) after running for 180s. Output is being written to: ${out('bs')} To check`, { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bs' }),
    result(3, 'toolu_f', 'README.md', { stdout: 'README.md', stderr: '', interrupted: false }),
    result(3, 'toolu_m', 'Monitor started', { taskId: 'bm', timeoutMs: 600000 }),
    result(3, 'toolu_g', 'Async agent launched', { isAsync: true, status: 'async_launched', agentId: 'agentg' }),
    notification(10, note('bt', 'toolu_t', 'completed', 'Background command "Run the tests" completed (exit code 0)', out('bt'))),
    notification(11, note('bl', 'toolu_l', 'failed', 'Background command "pnpm lint" failed with exit code 1', out('bl'))),
    assistant(12, [{ type: 'tool_use', id: 'toolu_k', name: 'TaskStop', input: { task_id: 'bm' } }]),
    result(13, 'toolu_k', '{"message":"Successfully stopped task: bm"}', { message: 'Successfully stopped task: bm', task_id: 'bm', task_type: 'local_bash', command: 'gh run watch' }),
    notification(14, note('agentg', 'toolu_g', 'completed', 'Agent "Scan deps" finished')),
    // The same notification again, as a queue copy would be: recorded once.
    notification(15, note('bt', 'toolu_t', 'completed', 'Background command "Run the tests" completed (exit code 0)')),
  ].join('\n');
  const agentG = [
    line({ type: 'user', uuid: 'g0', timestamp: at(4), message: { role: 'user', content: 'Scan.' } }),
    assistant(5, [{ type: 'tool_use', id: 'toolu_gb', name: 'Bash', input: { command: 'npm audit', run_in_background: true } }]),
    result(6, 'toolu_gb', started('bg'), { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bg' }),
    assistant(7, [{ type: 'text', text: 'No issues.' }]),
  ].join('\n');

  it('lists shells, an auto-backgrounded command and a monitor, with their ends, and leaves foreground commands out', () => {
    const events = transcriptEvents(main, [{ name: 'agent-g', meta: { agentType: 'Explore', description: 'Scan deps', toolUseId: 'toolu_g', spawnDepth: 1 }, jsonl: agentG }], cwd);
    const s = deriveBackground(events);
    const list = backgroundList(s);
    expect(list.map((t) => t.id)).toEqual(['toolu_t', 'toolu_l', 'toolu_s', 'toolu_m', 'toolu_gb']);
    expect(s.byId.toolu_t).toMatchObject({ kind: 'shell', taskId: 'bt', command: 'pnpm test', description: 'Run the tests', outputPath: out('bt'), status: 'finished', exitCode: 0, startedAt: at(1), endedAt: at(10) });
    expect(s.byId.toolu_l).toMatchObject({ status: 'failed', exitCode: 1 });
    expect(s.byId.toolu_s).toMatchObject({ taskId: 'bs', title: 'pnpm dev', outputPath: out('bs'), status: 'running' });
    expect(s.byId.toolu_m).toMatchObject({ kind: 'monitor', taskId: 'bm', command: 'gh run watch', status: 'stopped', stoppedBy: 'agent' });
    expect(s.byId.toolu_gb).toMatchObject({ parentId: 'toolu_g', taskId: 'bg', status: 'running' });
    expect(s.byId.toolu_f).toBeUndefined();
    // The background sub-agent's end comes from its notification, not a guess.
    expect(deriveSubagents(events).byId.toolu_g).toMatchObject({ status: 'finished', result: 'No issues.', endedAt: at(14) });
    expect(events.filter((e) => e.type === 'background.task' && e.taskId === 'bt')).toHaveLength(1);
  });

  it('writes events the IPC schema accepts', async () => {
    const { SessionEvent } = await import('@ade/contracts');
    for (const e of transcriptEvents(main, [], cwd)) expect(() => SessionEvent.parse(e)).not.toThrow();
  });

});

describe('WA-12 background tasks through the fake agent', () => {
  const dirs: string[] = [];
  const saved = { host: process.env.CLAUDE_CONFIG_DIR, agent: process.env.ADE_FAKE_CLAUDE_CONFIG_DIR };
  afterEach(() => {
    for (const d of dirs.splice(0)) removeTemp(d);
    if (saved.host === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = saved.host;
    if (saved.agent === undefined) delete process.env.ADE_FAKE_CLAUDE_CONFIG_DIR;
    else process.env.ADE_FAKE_CLAUDE_CONFIG_DIR = saved.agent;
  });

  const waitFor = <T>(check: () => T | undefined | null | false, timeoutMs = 30_000): Promise<T> =>
    new Promise((resolve, reject) => {
      const started = Date.now();
      const tick = () => {
        const v = check();
        if (v) return resolve(v);
        if (Date.now() - started > timeoutMs) return reject(new Error('timed out waiting'));
        setTimeout(tick, 50);
      };
      tick();
    });

  it('records ends read from Claude Code style transcripts, and serves the output tail', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ade-bgint-'));
    dirs.push(root);
    const config = join(root, 'claude-config');
    process.env.CLAUDE_CONFIG_DIR = config;
    process.env.ADE_FAKE_CLAUDE_CONFIG_DIR = config;
    const repo = join(root, 'repo');
    mkdirSync(repo);
    await git(['init', '-q', '-b', 'main'], { cwd: repo });
    await git(['config', 'user.name', 'T'], { cwd: repo });
    await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
    writeFileSync(join(repo, 'README.md'), '# Demo\n');
    await git(['add', '-A'], { cwd: repo });
    await git(['commit', '-q', '-m', 'init'], { cwd: repo });
    const host = createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });
    try {
      const ws = await host.handlers['workspace.open']({ path: repo });
      const session = await host.sessions.create({ workspaceId: ws.id, agentId: 'fake', prompt: [{ type: 'text', text: 'scenario background' }], permissionProfile: 'ask', hostSandbox: false });
      const view = () => projectSession(host.repos.events.list(session.id)).background;
      const done = await waitFor(() => {
        const v = view();
        const list = backgroundList(v);
        return list.length === 3 && list[0]!.status === 'finished' && list[1]!.status === 'failed' ? list : null;
      });
      // The fake agent writes output files where Claude Code does, under the OS temp folder.
      dirs.push(join(tmpdir(), 'ade-fake-agent', host.repos.sessions.require(session.id).agentSessionId ?? 'none'));
      expect(done.map((t) => [t.command, t.status, t.exitCode])).toEqual([
        ['pnpm test', 'finished', 0],
        ['pnpm lint', 'failed', 1],
        ['pnpm dev --port 5199', 'running', null],
      ]);
      expect(done[0]!.summary).toBe('Background command "pnpm test" completed (exit code 0)');
      const out = await host.handlers['background.output']({ source: 'session', sessionId: session.id, toolCallId: done[0]!.id });
      expect(out).toMatchObject({ status: 'found', lines: 4 });
      if (out.status === 'found') expect(out.tail.at(-1)).toBe('Tests 12 passed');
      expect(await host.handlers['background.output']({ source: 'session', sessionId: session.id, toolCallId: 'nope' })).toMatchObject({ status: 'none' });

      // The agent process ends with one task open: nothing it started still runs, and the next opening says so too.
      await waitFor(() => host.repos.sessions.require(session.id).state === 'ready');
      await host.sessions.stopAgent(session.id);
      expect(backgroundList(view())[2]!.status).toBe('stopped');

      // An end nobody saw, as after ADE was closed: opening the session settles it.
      host.sessions.record(session.id, { type: 'tool.call', toolCallId: 'late', title: 'Scan', kind: 'think', status: 'in_progress', content: [], locations: [], subagent: { description: 'Scan', prompt: null, agentType: null, background: true } });
      expect(subagentCounts(projectSession(host.repos.events.list(session.id)).subagents).running).toBe(1);
      const opened = (await host.handlers['sessions.open']({ sessionId: session.id })).opened as { view: ReturnType<typeof projectSession> };
      expect(subagentCounts(opened.view.subagents).running).toBe(0);
    } finally {
      await host.dispose();
    }
  }, 60_000);
});

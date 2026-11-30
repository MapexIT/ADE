import type { SessionUpdate } from '@agentclientprotocol/sdk';
import { describe, expect, it } from 'vitest';
import { mapSessionUpdate, taskOutputPath } from '../src/mapping.ts';

/** Shapes from @agentclientprotocol/claude-agent-acp 0.109 for a client without AIR's `asyncTasks` (synthetic values). */
describe('WA-12 background tasks from claude-agent-acp updates', () => {
  it('reads a background Bash call: command, description, and nothing from a foreground one', () => {
    const [e] = mapSessionUpdate(
      {
        sessionUpdate: 'tool_call',
        _meta: { claudeCode: { toolName: 'Bash' } },
        toolCallId: 'toolu_b',
        title: 'pnpm dev',
        kind: 'execute',
        status: 'pending',
        rawInput: { command: 'pnpm dev', description: 'Start the dev server', run_in_background: true },
      } as SessionUpdate,
      'm',
    );
    expect(e).toMatchObject({ type: 'tool.call', background: { kind: 'shell', taskId: null, command: 'pnpm dev', description: 'Start the dev server', outputPath: null } });
    const [fg] = mapSessionUpdate({ sessionUpdate: 'tool_call', _meta: { claudeCode: { toolName: 'Bash' } }, toolCallId: 'x', title: 'ls', kind: 'execute', rawInput: { command: 'ls' } } as SessionUpdate, 'm');
    expect(fg).not.toHaveProperty('background');
  });

  it('takes the output file from the result text and the task id from the structured tool response', () => {
    const text = 'Command running in background with ID: bk1. Output is being written to: C:\\Users\\dev\\AppData\\Local\\Temp\\claude\\p\\s\\tasks\\bk1.output You will be notified when it completes.';
    const [result] = mapSessionUpdate(
      { sessionUpdate: 'tool_call_update', _meta: { claudeCode: { toolName: 'Bash' } }, toolCallId: 'toolu_b', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: '```console\n' + text + '\n```' } }] } as SessionUpdate,
      'm',
    );
    expect(result).toMatchObject({ type: 'tool.update', background: { kind: 'shell', taskId: null, command: null, outputPath: 'C:\\Users\\dev\\AppData\\Local\\Temp\\claude\\p\\s\\tasks\\bk1.output' } });
    const [hook] = mapSessionUpdate(
      { sessionUpdate: 'tool_call_update', _meta: { claudeCode: { toolName: 'Bash', toolResponse: { stdout: '', stderr: '', interrupted: false, isImage: false, backgroundTaskId: 'bk1' } } }, toolCallId: 'toolu_b' } as SessionUpdate,
      'm',
    );
    expect(hook).toMatchObject({ type: 'tool.update', background: { kind: 'shell', taskId: 'bk1' } });
  });

  it('finds POSIX output paths, paths with spaces, and ignores relative ones', () => {
    expect(taskOutputPath('Output is being written to: /tmp/claude-1000/-home-dev-repo/abc/tasks/b2.output. Next')).toBe('/tmp/claude-1000/-home-dev-repo/abc/tasks/b2.output');
    expect(taskOutputPath('(ID: b3) after running for 180s. Output is being written to: C:\\Users\\A B\\Temp\\tasks\\b3.output To check')).toBe('C:\\Users\\A B\\Temp\\tasks\\b3.output');
    expect(taskOutputPath('Output is being written to: tasks/b4.output')).toBeNull();
    expect(taskOutputPath('nothing here')).toBeNull();
  });

  it('reads a Monitor call as a monitor', () => {
    const [e] = mapSessionUpdate(
      { sessionUpdate: 'tool_call', _meta: { claudeCode: { toolName: 'Monitor', parentToolUseId: 'toolu_a' } }, toolCallId: 'toolu_m', title: 'Monitor', kind: 'other', rawInput: { description: 'Watch CI', command: 'gh run watch', timeout_ms: 600000 } } as SessionUpdate,
      'm',
    );
    expect(e).toMatchObject({ type: 'tool.call', parentToolCallId: 'toolu_a', background: { kind: 'monitor', command: 'gh run watch', description: 'Watch CI' } });
    const [hook] = mapSessionUpdate({ sessionUpdate: 'tool_call_update', _meta: { claudeCode: { toolName: 'Monitor', toolResponse: { taskId: 'bm1', timeoutMs: 600000 } } }, toolCallId: 'toolu_m' } as SessionUpdate, 'm');
    expect(hook).toMatchObject({ background: { kind: 'monitor', taskId: 'bm1' } });
  });

  it('turns a TaskStop result into a "stopped by the agent" report about the task', () => {
    const out = mapSessionUpdate(
      { sessionUpdate: 'tool_call_update', _meta: { claudeCode: { toolName: 'TaskStop', toolResponse: { message: 'Successfully stopped task: bk1', task_id: 'bk1', task_type: 'local_bash', command: 'pnpm dev' } } }, toolCallId: 'toolu_s' } as SessionUpdate,
      'm',
    );
    expect(out).toHaveLength(2);
    expect(out[1]).toEqual({ type: 'background.task', toolCallId: null, taskId: 'bk1', status: 'stopped', exitCode: null, summary: null, stoppedBy: 'agent', outputPath: null });
    // The call itself, before it has a result, says nothing about any task.
    expect(mapSessionUpdate({ sessionUpdate: 'tool_call', _meta: { claudeCode: { toolName: 'TaskStop' } }, toolCallId: 'toolu_s', title: 'TaskStop', rawInput: { task_id: 'bk1' } } as SessionUpdate, 'm')).toHaveLength(1);
  });

  it('reads nothing from agents without the claudeCode namespace', () => {
    const [e] = mapSessionUpdate({ sessionUpdate: 'tool_call', toolCallId: 'x', title: 'npm start', kind: 'execute', rawInput: { command: 'npm start', run_in_background: true } } as SessionUpdate, 'm');
    expect(e).not.toHaveProperty('background');
  });
});

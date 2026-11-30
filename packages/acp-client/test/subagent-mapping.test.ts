import type { SessionUpdate } from '@agentclientprotocol/sdk';
import { describe, expect, it } from 'vitest';
import { mapSessionUpdate, reportsSubagents } from '../src/mapping.ts';

/** Shapes from @agentclientprotocol/claude-agent-acp 0.109 for a client without native sub-agent sessions. */
describe('SA-01 sub-agents from claude-agent-acp updates', () => {
  it('reads the launch call: tool name, task, prompt and agent type', () => {
    const [e] = mapSessionUpdate(
      {
        sessionUpdate: 'tool_call',
        _meta: { claudeCode: { toolName: 'Agent' } },
        toolCallId: 'toolu_1',
        title: 'Find the auth code',
        kind: 'think',
        status: 'pending',
        rawInput: { description: 'Find the auth code', prompt: 'Look for sign-in.', subagent_type: 'Explore' },
      } as SessionUpdate,
      'fallback',
    );
    expect(e).toMatchObject({ type: 'tool.call', toolCallId: 'toolu_1', subagent: { description: 'Find the auth code', prompt: 'Look for sign-in.', agentType: 'Explore', background: false } });
    expect(e).not.toHaveProperty('parentToolCallId');
  });

  it('stamps every update made inside a sub-agent with its launch call', () => {
    const meta = { claudeCode: { parentToolUseId: 'toolu_1' } };
    const out = [
      ...mapSessionUpdate({ sessionUpdate: 'agent_message_chunk', _meta: meta, content: { type: 'text', text: 'hi' } } as SessionUpdate, 'm'),
      ...mapSessionUpdate({ sessionUpdate: 'agent_thought_chunk', _meta: meta, content: { type: 'text', text: 'hm' } } as SessionUpdate, 'm'),
      ...mapSessionUpdate({ sessionUpdate: 'tool_call', _meta: { claudeCode: { toolName: 'Read', parentToolUseId: 'toolu_1' } }, toolCallId: 'r', title: 'Read a', kind: 'read' } as SessionUpdate, 'm'),
      ...mapSessionUpdate({ sessionUpdate: 'tool_call_update', _meta: meta, toolCallId: 'r', status: 'completed' } as SessionUpdate, 'm'),
    ];
    expect(out.map((e) => ('parentToolCallId' in e ? e.parentToolCallId : null))).toEqual(['toolu_1', 'toolu_1', 'toolu_1', 'toolu_1']);
    // A sub-agent's text without a message id never joins the main agent's message.
    expect(out[0]).toMatchObject({ messageId: 'm:toolu_1' });
    expect(out[2]).not.toHaveProperty('subagent');
  });

  it('keeps the task from the launch when a later update carries no input', () => {
    const [update] = mapSessionUpdate({ sessionUpdate: 'tool_call_update', _meta: { claudeCode: { toolName: 'Task' } }, toolCallId: 'toolu_1', status: 'completed' } as SessionUpdate, 'm');
    expect(update).not.toHaveProperty('subagent');
    const [refined] = mapSessionUpdate(
      { sessionUpdate: 'tool_call_update', _meta: { claudeCode: { toolName: 'Task' } }, toolCallId: 'toolu_1', rawInput: { description: 'x', prompt: 'y', run_in_background: true } } as SessionUpdate,
      'm',
    );
    expect(refined).toMatchObject({ subagent: { description: 'x', prompt: 'y', agentType: null, background: true } });
  });

  it('ignores updates without the claudeCode namespace', () => {
    const [e] = mapSessionUpdate({ sessionUpdate: 'tool_call', toolCallId: 't', title: 'Spawn', kind: 'other', rawInput: { prompt: 'x' } } as SessionUpdate, 'm');
    expect(e).not.toHaveProperty('subagent');
    expect(e).not.toHaveProperty('parentToolCallId');
  });

  it('reads sub-agent support from the initialize response', () => {
    expect(reportsSubagents({ _meta: { claudeCode: { promptQueueing: true } } })).toBe(true);
    expect(reportsSubagents({ _meta: {} })).toBe(false);
    expect(reportsSubagents({})).toBe(false);
    expect(reportsSubagents(null)).toBe(false);
  });
});

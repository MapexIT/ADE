import { describe, expect, it } from 'vitest';
import type { AgentId } from '@ade/contracts';
import { DEFAULT_AGENT, preferredAgent, preferredAgentId } from '../src/renderer/src/lib/default-agent.ts';

const list = (...ids: AgentId[]) => ids.map((id) => ({ id }));

describe('default agent', () => {
  it('is Claude Code whenever it is one of the choices, wherever it sits in the list', () => {
    expect(DEFAULT_AGENT).toBe('claude-code');
    expect(preferredAgentId(list('codex', 'claude-code', 'opencode'))).toBe('claude-code');
    expect(preferredAgentId(list('fake', 'opencode', 'claude-code'))).toBe('claude-code');
  });

  it('falls back to the first real agent, then to the fake agent, then to nothing', () => {
    expect(preferredAgentId(list('fake', 'codex', 'opencode'))).toBe('codex');
    expect(preferredAgentId(list('fake'))).toBe('fake');
    expect(preferredAgentId([])).toBe('');
  });

  it('works on any shape through the id accessor', () => {
    const agents = [{ agentId: 'codex' as AgentId }, { agentId: 'claude-code' as AgentId }];
    expect(preferredAgent(agents, (a) => a.agentId)).toBe(agents[1]);
  });
});

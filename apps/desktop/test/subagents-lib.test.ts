import type { CommandBlock } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import { claudeInTerminal, startsClaude } from '../src/renderer/src/lib/claude-terminal.ts';

const block = (command: string, endedAt: number | null = null): CommandBlock => ({ id: 'b', command, cwd: null, startedAt: 1, endedAt, exitCode: null, output: '', truncated: false });

describe('SA-02 Claude Code in a terminal', () => {
  it('recognises the commands that start Claude Code', () => {
    for (const c of ['claude', 'claude --resume abc', 'claude.exe', 'C:\\tools\\claude.cmd -p hi', '/usr/local/bin/claude', 'npx @anthropic-ai/claude-code', 'npx -y claude']) expect(startsClaude(c), c).toBe(true);
    for (const c of ['claudette', 'echo claude', 'pnpm test', 'git commit -m claude']) expect(startsClaude(c), c).toBe(false);
  });

  it('sees Claude Code in its agent terminal or as the running command of a smart terminal', () => {
    const agentUi = { kind: 'agent-ui' as const, agentId: 'claude-code' as const, agentState: 'working' as const, exited: false };
    expect(claudeInTerminal(agentUi, [])).toBe(true);
    expect(claudeInTerminal({ ...agentUi, agentState: 'finished' }, [])).toBe(false);
    expect(claudeInTerminal({ ...agentUi, agentId: 'codex' }, [])).toBe(false);
    const smart = { kind: 'smart' as const, agentId: null, agentState: 'none' as const, exited: false };
    expect(claudeInTerminal(smart, [block('claude')])).toBe(true);
    expect(claudeInTerminal(smart, [block('claude', 5)])).toBe(false);
    expect(claudeInTerminal({ ...smart, exited: true }, [block('claude')])).toBe(false);
  });
});

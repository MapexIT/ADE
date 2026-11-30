import type { CommandBlock, TerminalInfo } from '@ade/contracts';

/** A command that starts Claude Code: `claude`, `claude.exe`, `claude.cmd`, or through npx. Pure. */
export function startsClaude(command: string): boolean {
  return /^\s*(?:npx\s+(?:-y\s+)?(?:@anthropic-ai\/claude-code|claude)|(?:[^\s]*[\\/])?claude(?:\.exe|\.cmd)?)(?:\s|$)/i.test(command);
}

/**
 * WA-12: Claude Code is running in this terminal as a CLI: its agent terminal interface (TM-03), or a smart terminal
 * whose running command started it. Pure.
 */
export function claudeInTerminal(terminal: Pick<TerminalInfo, 'kind' | 'agentId' | 'agentState'> & { exited: boolean }, blocks: readonly CommandBlock[]): boolean {
  if (terminal.exited) return false;
  if (terminal.kind === 'agent-ui') return terminal.agentId === 'claude-code' && terminal.agentState !== 'finished';
  const running = blocks.at(-1);
  return !!running && running.endedAt === null && startsClaude(running.command);
}

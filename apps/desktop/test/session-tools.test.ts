import { describe, expect, it, vi } from 'vitest';
import { toolCommands, toolWithWords, type SessionTool } from '../src/renderer/src/lib/session-tools.ts';
import { shellCommand } from '../src/renderer/src/lib/shell-command.ts';

vi.mock('../src/renderer/src/lib/bridge.ts', () => ({ host: { call: vi.fn(), on: vi.fn() }, pty: { call: vi.fn(), on: vi.fn() }, main: vi.fn(), onMain: vi.fn(), platform: () => 'linux' }));

const tool = (command: string, over: Partial<SessionTool> = {}) => ({ id: command, command, title: command, description: 'x', group: 'Agent', icon: null as never, run: () => undefined, ...over }) as SessionTool;

describe('WA-19 session tools in the slash menu', () => {
  it("lets the agent's own command win, and leaves out what cannot run now", () => {
    const list = toolCommands([tool('model'), tool('diff'), tool('rewind', { blocked: 'No turn to undo yet' })], [{ name: 'diff', description: 'agent' }]);
    expect(list.map((c) => c.name)).toEqual(['model']);
  });

  it('runs a command with the words after it only where it takes them, and never over one the agent has', () => {
    const runWith = vi.fn();
    const tools = [tool('rename', { runWith }), tool('model')];
    toolWithWords(tools, [], '/rename  Login work ')?.();
    expect(runWith).toHaveBeenCalledExactlyOnceWith('Login work');
    expect(toolWithWords(tools, [], '/model big')).toBeNull();
    expect(toolWithWords(tools, [], '/rename')).toBeNull();
    expect(toolWithWords(tools, [], 'please /rename this')).toBeNull();
    expect(toolWithWords(tools, [{ name: 'rename', description: 'agent' }], '/rename Login work')).toBeNull();
  });

  it('reads a shell command after !, and nothing else', () => {
    expect(shellCommand('!npm test')).toBe('npm test');
    expect(shellCommand('  ! git status ')).toBe('git status');
    expect(shellCommand('!')).toBeNull();
    expect(shellCommand('hello!')).toBeNull();
  });
});

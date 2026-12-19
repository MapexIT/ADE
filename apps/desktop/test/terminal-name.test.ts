import { ptyApi, TerminalInfo, TerminalLayout, TERMINAL_NAME_MAX } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import { editableTerminalName, normaliseTerminalName, renameChange, terminalLabel } from '../src/renderer/src/lib/terminal-name.ts';

const auto = { name: null, title: 'Smart · bash' };
const named = { name: 'API server', title: 'Smart · bash' };

describe('TM-01 terminal names', () => {
  it('shows the given name, else the name ADE gives the terminal', () => {
    expect(terminalLabel(auto)).toBe('Smart · bash');
    expect(terminalLabel(named)).toBe('API server');
    expect(terminalLabel({ title: 'Remote · box' })).toBe('Remote · box');
  });

  it('keeps a typed name on one line, trimmed, at most 60 characters; empty is no name', () => {
    expect(normaliseTerminalName('  build\n  watch\t ')).toBe('build watch');
    expect(normaliseTerminalName('   ')).toBeNull();
    expect(normaliseTerminalName('')).toBeNull();
    const long = normaliseTerminalName(`${'a'.repeat(59)} ${'b'.repeat(10)}`)!;
    expect(long).toHaveLength(59);
    expect(normaliseTerminalName('x'.repeat(100))).toHaveLength(TERMINAL_NAME_MAX);
  });

  it('starts the field with the name shown now', () => {
    expect(editableTerminalName(auto)).toBe('Smart · bash');
    expect(editableTerminalName(named)).toBe('API server');
    expect(editableTerminalName({ name: null, title: `Run · ${'x'.repeat(100)}` })).toHaveLength(TERMINAL_NAME_MAX);
  });

  it('saves only a change; emptied, the name goes back to ADE’s', () => {
    expect(renameChange(auto, 'Smart · bash')).toBeUndefined();
    expect(renameChange(auto, '')).toBeUndefined();
    expect(renameChange(auto, ' Logs ')).toEqual({ name: 'Logs' });
    expect(renameChange(named, 'API server')).toBeUndefined();
    expect(renameChange(named, '  ')).toEqual({ name: null });
    expect(renameChange(named, 'Smart · bash')).toEqual({ name: 'Smart · bash' });
    expect(renameChange(named, 'Web')).toEqual({ name: 'Web' });
  });

  it('checks names at the boundary: trimmed, not empty, at most 60', () => {
    const rename = ptyApi['pty.rename'].input;
    expect(rename.parse({ id: 't1', name: '  Logs ' })).toEqual({ id: 't1', name: 'Logs' });
    expect(rename.parse({ id: 't1', name: null })).toEqual({ id: 't1', name: null });
    expect(rename.safeParse({ id: 't1', name: '   ' }).success).toBe(false);
    expect(rename.safeParse({ id: 't1', name: 'x'.repeat(61) }).success).toBe(false);
    // Older terminal info and saved layouts have no name.
    expect(TerminalInfo.parse({ id: 't', kind: 'smart', shell: 'bash', cwd: '/r', sessionId: null, title: 'T', pid: 1, smart: true, agentState: 'none' }).name).toBeNull();
    expect(TerminalLayout.parse({ terminals: [{ kind: 'smart', shell: 'bash', cwd: '/r', sessionId: null, title: 'T', scrollback: '' }], activeIndex: 0, savedAt: 'x' }).terminals[0]!.name).toBeUndefined();
  });
});

import { TerminalLayout, type TerminalInfo } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import { layoutOf, restoredScrollback } from '../src/renderer/src/lib/terminal-layout.ts';

/** A real xterm (its parser and buffers need no DOM), to see what replaying restored scrollback leaves on. */
async function replay(data: string) {
  (globalThis as { window?: unknown }).window ??= globalThis;
  const { Terminal } = await import('@xterm/xterm');
  const term = new Terminal({ allowProposedApi: true, cols: 80, rows: 24 });
  await new Promise<void>((resolve) => term.write(data, resolve));
  return term;
}

const term = (patch: Partial<TerminalInfo>): TerminalInfo => ({
  id: 't1',
  kind: 'smart',
  shell: 'bash',
  cwd: '/repo',
  sessionId: null,
  title: 'Smart · bash',
  pid: 1,
  smart: true,
  agentState: 'none',
  agentId: null,
  watch: null,
  telegram: true,
  name: null,
  ...patch,
});

describe('SM-13 restored scrollback', () => {
  it('leaves the alternate screen, mouse reporting and a hidden cursor behind when ADE closed during a full-screen program', async () => {
    // Saved while `less` or an editor ran: alternate screen, mouse tracking, application keys, cursor hidden, and the
    // save cut a colour sequence in half.
    const saved = '$ less notes.md\r\n\x1b[?1049h\x1b[?1000h\x1b[?1006h\x1b[?1h\x1b[?25lnotes\x1b[3';
    const t = await replay(`${restoredScrollback(saved)}$ `);
    expect(t.buffer.active.type).toBe('normal');
    expect(t.modes.mouseTrackingMode).toBe('none');
    expect(t.modes.applicationCursorKeysMode).toBe(false);
    const text = Array.from({ length: t.buffer.active.length }, (_, y) => t.buffer.active.getLine(y)?.translateToString(true) ?? '').join('\n');
    expect(text).toContain('--- restored from your last session in ADE ---');
    t.dispose();
  });

  it('adds nothing for a terminal with no scrollback', () => {
    expect(restoredScrollback('')).toBe('');
  });
});

describe('SM-13 saved layout', () => {
  it('saves shells only, so a running program is not restored as a shell, and always fits the stored shape', () => {
    const terminals = [
      term({ id: 'shell', title: 'Smart · bash' }),
      // A dev server started from the Run bar: a program in a pty, named after its command.
      term({ id: 'run', kind: 'plain', shell: 'npm', title: `Run · npm run dev ${'--flag '.repeat(40)}`, telegram: null }),
      // A run whose program happens to be a shell.
      term({ id: 'script', kind: 'plain', shell: 'bash', title: 'Run · bash build.sh', telegram: null }),
      term({ id: 'long', kind: 'plain', shell: 'pwsh', title: 'x'.repeat(300), telegram: null }),
    ];
    const layout = layoutOf(terminals, 'long', () => 'output', (id) => id === 'script');
    expect(layout.terminals.map((t) => t.shell)).toEqual(['bash', 'pwsh']);
    expect(layout.activeIndex).toBe(1);
    expect(TerminalLayout.safeParse(layout).success).toBe(true);
  });

  it('TM-01: keeps the name the user gave a terminal, and leaves it out when there is none', () => {
    const layout = layoutOf([term({ id: 'a', name: 'API server' }), term({ id: 'b' })], 'a', () => '');
    expect(layout.terminals.map((t) => t.name)).toEqual(['API server', undefined]);
    expect(layout.terminals[0]!.title).toBe('Smart · bash');
    expect(TerminalLayout.parse(layout).terminals[0]!.name).toBe('API server');
  });
});

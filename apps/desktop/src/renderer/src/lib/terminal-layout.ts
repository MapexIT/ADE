import { ShellKind, type TerminalInfo, type TerminalLayout } from '@ade/contracts';

/**
 * SM-13: what a restored terminal shows before its new shell's output. The saved scrollback can end inside a
 * full-screen program (an editor, a pager, an agent interface) with its modes still on: the alternate screen, mouse
 * reporting, application keys, a hidden cursor. Left on, the new shell would draw on that screen and receive mouse
 * clicks as text, so they are put back to normal first. CAN ends a sequence the save cut in half.
 */
const RESET_MODES = '\x18\x1b[0m\x1b[?1049l\x1b[?1047l\x1b[?47l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1005l\x1b[?1006l\x1b[?1015l\x1b[?1004l\x1b[?2004l\x1b[?1l\x1b>\x1b[?7h\x1b[?25h';
const RESTORE_MARK = '\r\n\x1b[2m--- restored from your last session in ADE ---\x1b[0m\r\n';

export function restoredScrollback(text: string): string {
  return text ? `${text}${RESET_MODES}${RESTORE_MARK}` : '';
}

const LIMITS = { terminals: 12, title: 200, scrollback: 200_000 } as const;

/**
 * SM-13: the layout saved for a workspace: its shells, in order, with their scrollback. Runs, agent interfaces and
 * other programs are left out: they are not shells, and restoring one would start a shell in its place (or fail).
 */
export function layoutOf(
  terminals: readonly TerminalInfo[],
  active: string | null,
  scrollbackOf: (id: string) => string,
  isRun: (id: string) => boolean = () => false,
): TerminalLayout {
  const shells = terminals.filter((t) => t.kind !== 'agent-ui' && ShellKind.safeParse(t.shell).success && !isRun(t.id)).slice(0, LIMITS.terminals);
  return {
    terminals: shells.map((t) => ({
      kind: t.kind === 'plain' ? 'plain' : 'smart',
      shell: t.shell,
      cwd: t.cwd,
      sessionId: t.sessionId,
      title: t.title.slice(0, LIMITS.title),
      scrollback: scrollbackOf(t.id).slice(-LIMITS.scrollback),
      ...(t.telegram !== null ? { telegram: t.telegram } : {}),
      ...(t.name ? { name: t.name } : {}),
    })),
    activeIndex: shells.findIndex((t) => t.id === active),
    savedAt: new Date().toISOString(),
  };
}

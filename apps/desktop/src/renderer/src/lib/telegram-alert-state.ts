import type { Session, TelegramStatus, TerminalInfo, Workspace } from '@ade/contracts';
import { isSameOrInside } from '@ade/shell-integration/paths';

/** SM-22: Telegram can send: a token and a password are saved and the CO-12 switch is on. Pure. */
export function telegramReady(s: TelegramStatus | null): boolean {
  return !!s && s.tokenStored && s.passwordSet && s.enabled;
}

export interface TelegramButtonState {
  /** Shown but not usable: Telegram is not set up or not switched on. */
  disabled: boolean;
  pressed: boolean;
  /** The button's name, the state in words. */
  label: string;
  /** The tooltip's longer line: what happens, or why it cannot be used. */
  description: string;
}

/**
 * SM-22: the per-terminal Telegram button. Null where it is not offered (a plain, zsh, fish or agent terminal, or one
 * that has exited). While Telegram cannot send, the button is disabled and says why; the terminal keeps its choice,
 * so the default (on) applies once Telegram is set up. Pure.
 */
export function telegramButtonState(terminal: Pick<TerminalInfo, 'telegram'> & { exited?: boolean }, status: TelegramStatus | null): TelegramButtonState | null {
  if (terminal.telegram === null || terminal.exited) return null;
  if (!telegramReady(status)) {
    const why = status && status.tokenStored && status.passwordSet ? 'Turn Telegram notifications on in Settings to turn this on' : 'Set up Telegram in Settings to turn this on';
    return { disabled: true, pressed: false, label: `Telegram alerts unavailable for this terminal. ${why}`, description: why };
  }
  return terminal.telegram
    ? { disabled: false, pressed: true, label: 'Telegram alerts on for this terminal', description: 'A Telegram message when an agent CLI here finishes its turn or exits. Select to turn off.' }
    : { disabled: false, pressed: false, label: 'Telegram alerts off for this terminal', description: 'No Telegram message from this terminal. Select to turn on.' };
}

/** SM-22: an alert goes to Telegram only from a terminal whose switch is on, while Telegram can send. Pure. */
export function shouldSendAlert(terminal: Pick<TerminalInfo, 'telegram'> | undefined, status: TelegramStatus | null): boolean {
  return !!terminal && terminal.telegram === true && telegramReady(status);
}

/** The workspace a terminal belongs to: its session's, else the one it was opened in, else the one whose folder holds it. Pure. */
export function terminalWorkspace(terminal: Pick<TerminalInfo, 'sessionId' | 'cwd' | 'workspaceId'>, sessions: Record<string, Pick<Session, 'workspaceId'>>, workspaces: readonly Pick<Workspace, 'id' | 'rootPath'>[], os: Parameters<typeof isSameOrInside>[2]): string | null {
  const fromSession = terminal.sessionId ? sessions[terminal.sessionId]?.workspaceId : undefined;
  if (fromSession) return fromSession;
  if (terminal.workspaceId) return terminal.workspaceId;
  // A repository can hold another one: the nearest folder is the terminal's.
  const holding = workspaces.filter((w) => isSameOrInside(terminal.cwd, w.rootPath, os));
  return holding.sort((a, b) => b.rootPath.length - a.rootPath.length)[0]?.id ?? null;
}

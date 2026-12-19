import { terminalLabel } from './terminal-name.ts';
import type { AgentCliFinished } from '@ade/contracts';
import { host, platform, pty } from './bridge.ts';
import { attempt, useStore } from './store.ts';
import { followTelegram, useTelegram } from './telegram.ts';
import { useTerminals } from './terminals.ts';
import { shouldSendAlert, terminalWorkspace } from './telegram-alert-state.ts';

export { telegramButtonState, telegramReady } from './telegram-alert-state.ts';

/** Turns the alerts on or off for one terminal; the pty process holds the choice and reports it back. */
export async function setTerminalTelegram(id: string, on: boolean): Promise<void> {
  await attempt(() => pty.call('pty.setTelegram', { id, on }));
}

let wired = false;
/** Relays the pty process's alerts to the host, which sends them with the CO-12 notifier. Safe to call more than once. */
export function wireTelegramAlerts() {
  followTelegram();
  if (wired) return;
  wired = true;
  pty.on('pty.agentFinished', (f: AgentCliFinished) => {
    const terminal = useTerminals.getState().terminals[f.id];
    if (!terminal || !shouldSendAlert(terminal, useTelegram.getState().status)) return;
    const s = useStore.getState();
    void host
      .call('telegram.terminalAlert', {
        terminalTitle: terminalLabel(terminal).slice(0, 200) || 'Terminal',
        workspaceId: terminalWorkspace(terminal, s.sessions, s.workspaces, platform()),
        sessionId: terminal.sessionId,
        cli: f.cli,
        outcome: f.outcome,
        exitCode: f.exitCode,
        durationMs: f.durationMs,
      })
      .catch(() => undefined);
  });
}

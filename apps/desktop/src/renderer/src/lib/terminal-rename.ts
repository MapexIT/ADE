import type { TerminalInfo } from '@ade/contracts';
import { pty } from './bridge.ts';
import { attempt } from './store.ts';
import { renameChange } from './terminal-name.ts';
import { useTerminals } from './terminals.ts';

/**
 * TM-01: saves what was typed as the terminal's name; emptied, it goes back to the name ADE gives it. The pty process
 * holds the name and reports it back to every list; an exited terminal (its pty is gone) is renamed here only.
 * True when it is saved, or was that already.
 */
export async function renameTerminal(
  t: TerminalInfo & { exited?: boolean },
  typed: string,
): Promise<boolean> {
  const change = renameChange(t, typed);
  if (!change) return true;
  if (t.exited) {
    useTerminals.setState((s) =>
      s.terminals[t.id]
        ? { terminals: { ...s.terminals, [t.id]: { ...s.terminals[t.id]!, name: change.name } } }
        : {},
    );
    return true;
  }
  return (await attempt(() => pty.call('pty.rename', { id: t.id, name: change.name }))) !== undefined;
}

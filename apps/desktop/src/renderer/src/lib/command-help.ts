import { COMMAND_HELP_SETTING } from '@ade/session-core';
import { useEffect } from 'react';
import { create } from 'zustand';
import { host } from './bridge.ts';

/** SM-24: "Help with commands" (Settings). On unless switched off. */
export const useCommandHelpSetting = create<{ enabled: boolean; loaded: boolean; put(enabled: boolean): void }>((set) => ({
  enabled: true,
  loaded: false,
  put: (enabled) => set({ enabled, loaded: true }),
}));

export function useCommandHelpEnabled(): boolean {
  const { enabled, loaded } = useCommandHelpSetting();
  useEffect(() => {
    if (loaded) return;
    void host
      .call('settings.get', { key: COMMAND_HELP_SETTING })
      .then((v) => useCommandHelpSetting.getState().put(v.value !== false))
      .catch(() => undefined);
  }, [loaded]);
  return enabled;
}

/** The command line at each terminal's prompt, up to the cursor; none while a program runs. */
export const useTypedLines = create<{ byTerminal: Readonly<Record<string, string>> }>(() => ({ byTerminal: {} }));
export function putTypedLine(terminalId: string, line: string) {
  useTypedLines.setState((s) => {
    if ((s.byTerminal[terminalId] ?? '') === line) return s;
    const byTerminal = { ...s.byTerminal };
    if (line) byTerminal[terminalId] = line;
    else delete byTerminal[terminalId];
    return { byTerminal };
  });
}

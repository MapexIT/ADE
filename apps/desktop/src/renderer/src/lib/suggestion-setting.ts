import { PROMPT_SUGGESTIONS_SETTING } from '@ade/session-core';
import { useEffect } from 'react';
import { create } from 'zustand';
import { host } from './bridge.ts';

/** ST-11: "Show the agent's suggested next prompt" (Settings). On unless switched off. */
export const useSuggestionSetting = create<{ enabled: boolean; loaded: boolean; put(enabled: boolean): void }>((set) => ({
  enabled: true,
  loaded: false,
  put: (enabled) => set({ enabled, loaded: true }),
}));

/** Whether the composer offers suggestions. Switching off hides one already offered straight away. */
export function useSuggestionsEnabled(): boolean {
  const { enabled, loaded } = useSuggestionSetting();
  useEffect(() => {
    if (loaded) return;
    void host
      .call('settings.get', { key: PROMPT_SUGGESTIONS_SETTING })
      .then((v) => useSuggestionSetting.getState().put(v.value !== false))
      .catch(() => undefined);
  }, [loaded]);
  return enabled;
}

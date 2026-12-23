import { MODEL_LISTS_SETTING, modelListEdit, withModelList, type AgentOption, type ModelLists } from '@ade/contracts';
import { useEffect, useMemo } from 'react';
import { create } from 'zustand';
import { host } from './bridge.ts';

/** ST-09: the user's changes to the CLIs' model lists (Settings, CLIs), read once and replaced when they are saved. */
export const useModelLists = create<{ lists: ModelLists; loaded: boolean; put(lists: ModelLists): void }>((set) => ({
  lists: {},
  loaded: false,
  put: (lists) => set({ lists, loaded: true }),
}));

/** An agent's settings with the user's own model list. */
export function useEditedOptions(agentId: string, options: readonly AgentOption[]): AgentOption[] {
  const { lists, loaded } = useModelLists();
  useEffect(() => {
    if (loaded) return;
    void host
      .call('settings.get', { key: MODEL_LISTS_SETTING })
      .then((v) => useModelLists.getState().put((v.value ?? {}) as ModelLists))
      .catch(() => undefined);
  }, [loaded]);
  return useMemo(() => withModelList(options, modelListEdit(lists, agentId)), [options, lists, agentId]);
}

import { ATTACH_GIT_ONLY_SETTING } from '@ade/contracts';
import { useEffect } from 'react';
import { create } from 'zustand';
import { host } from './bridge.ts';

/** ST-03: "Attach only files tracked by Git" (Settings, Sessions). Off unless switched on. */
export const useAttachSetting = create<{ gitOnly: boolean; loaded: boolean; put(gitOnly: boolean): void }>((set) => ({
  gitOnly: false,
  loaded: false,
  put: (gitOnly) => set({ gitOnly, loaded: true }),
}));

export function useAttachGitOnly(): boolean {
  const { gitOnly, loaded } = useAttachSetting();
  useEffect(() => {
    if (loaded) return;
    void host
      .call('settings.get', { key: ATTACH_GIT_ONLY_SETTING })
      .then((v) => useAttachSetting.getState().put(v.value === true))
      .catch(() => undefined);
  }, [loaded]);
  return gitOnly;
}

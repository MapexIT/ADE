import { NOTIFICATIONS_MUTED_SETTING } from '@ade/contracts';
import { useEffect } from 'react';
import { create } from 'zustand';
import { host } from './bridge.ts';
import { attempt } from './store.ts';

/** AP-12: desktop notifications muted (stored in the host, which also holds back its own notifications). */
export const useNotificationMute = create<{ muted: boolean; loaded: boolean; put(muted: boolean): void }>((set) => ({
  muted: false,
  loaded: false,
  put: (muted) => set({ muted, loaded: true }),
}));

/** Whether notifications are muted, loaded from the host the first time it is asked. */
export function useNotificationsMuted(): boolean {
  const { muted, loaded } = useNotificationMute();
  useEffect(() => {
    if (loaded) return;
    void host
      .call('settings.get', { key: NOTIFICATIONS_MUTED_SETTING })
      .then((v) => useNotificationMute.getState().put(v.value === true))
      .catch(() => undefined);
  }, [loaded]);
  return muted;
}

/** Mutes or unmutes; the switch shows at once and is saved in the host. */
export async function setNotificationsMuted(muted: boolean): Promise<void> {
  const before = useNotificationMute.getState().muted;
  useNotificationMute.getState().put(muted);
  const ok = await attempt(() => host.call('settings.set', { key: NOTIFICATIONS_MUTED_SETTING, value: muted }));
  if (!ok) useNotificationMute.getState().put(before);
}

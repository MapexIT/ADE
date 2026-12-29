import { useEffect } from 'react';
import { create } from 'zustand';
import { UPDATE_CHECK_SETTING, type UpdateState } from '@ade/contracts';
import { isLive } from '@ade/session-core';
import { host, main, onMain } from './bridge.ts';
import { attempt, useStore } from './store.ts';

export const RELEASES_URL = 'https://github.com/MapexIT/ADE/releases/latest';
const DAY = 24 * 60 * 60 * 1000;

/** PK-03: the update state main keeps, the daily check the user may turn on, and the version they put off. */
export const useUpdates = create<{ state: UpdateState | null; daily: boolean; later: string | null }>(() => ({ state: null, daily: false, later: null }));

export const checkForUpdates = () => attempt(() => main('main.updates.check', {}));
export const downloadUpdate = () => attempt(() => main('main.updates.download', {}));
export const openReleasePage = () => attempt(() => main('main.openExternal', { url: RELEASES_URL }));

export async function setDailyCheck(daily: boolean) {
  useUpdates.setState({ daily });
  const saved = await attempt(() => host.call('settings.set', { key: UPDATE_CHECK_SETTING, value: daily }));
  if (!saved) useUpdates.setState({ daily: !daily });
}

/** Restarts into the new version. Agents that are working are named first, since quitting stops them. */
export async function installUpdate() {
  // In every repository: the window only has the open one's sessions.
  const running = await host.call('sessions.slots', {}).then((r) => r.live, () => Object.values(useStore.getState().sessions).filter((s) => isLive(s.state)).length);
  const install = () => attempt(() => main('main.updates.install', {}));
  if (!running) return void install();
  useStore.getState().ask({
    title: 'Restart ADE now?',
    body: `${running === 1 ? 'A session is' : `${running} sessions are`} working, and restarting stops the agents. You can resume the sessions afterwards.`,
    confirmLabel: 'Restart and install',
    cancelLabel: 'Not now',
    onConfirm: async () => void (await install()),
  });
}

/** Follows main, and looks once a day while ADE is open, only when the user turned that on. */
export function useUpdateWatch(connected: boolean) {
  const daily = useUpdates((s) => s.daily);
  useEffect(() => {
    void main('main.updates.state', {}).then((state) => useUpdates.setState({ state }), () => undefined);
    return onMain('updates.changed', (state) => useUpdates.setState({ state }));
  }, []);
  useEffect(() => {
    if (connected) void host.call('settings.get', { key: UPDATE_CHECK_SETTING }).then((r) => useUpdates.setState({ daily: r.value === true }), () => undefined);
  }, [connected]);
  useEffect(() => {
    if (!daily) return;
    const check = () => void main('main.updates.check', {}).catch(() => undefined);
    check();
    const timer = setInterval(check, DAY);
    return () => clearInterval(timer);
  }, [daily]);
}

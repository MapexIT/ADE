import { NOTIFICATIONS_MUTED_SETTING, type Notice } from '@ade/contracts';
import { create } from 'zustand';
import { host } from './bridge.ts';
import { useNotificationMute } from './notifications-mute.ts';
import { arrivals } from './notice-words.ts';

export { ago } from './notice-words.ts';

/** AP-15: how long the drawer stays after a new notification slid it in; hovering or focusing it holds it open. */
export const NOTICE_SHOW_MS = 15_000;

interface NoticeState {
  list: Notice[];
  open: boolean;
  /** Opened by a notification arriving (closes on its own), not by the user. */
  arrived: boolean;
  /** The ids that slid the drawer in, marked as new in it. */
  fresh: number[];
  setOpen(open: boolean): void;
}

export const useNotices = create<NoticeState>((set) => ({
  list: [],
  open: false,
  arrived: false,
  fresh: [],
  setOpen(open) {
    set({ open, arrived: false, ...(open ? {} : { fresh: [] }) });
  },
}));

async function muted(): Promise<boolean> {
  const m = useNotificationMute.getState();
  if (m.loaded) return m.muted;
  const v = await host.call('settings.get', { key: NOTIFICATIONS_MUTED_SETTING }).catch(() => null);
  return v?.value === true;
}

/**
 * Starts following the stored notifications; returns the unsubscribe. A new one slides the drawer in, only while
 * desktop notifications are muted: otherwise the desktop shows it.
 */
export function followNotices(): () => void {
  let loaded = false;
  void host.call('notices.list', {}).then(
    (list) => {
      loaded = true;
      useNotices.setState({ list });
    },
    () => undefined,
  );
  return host.on('notices.changed', (list) => {
    const before = useNotices.getState().list;
    const came = loaded ? arrivals(before, list) : [];
    loaded = true;
    useNotices.setState({ list });
    if (!came.length) return;
    void muted().then((m) => {
      if (!m) return;
      const s = useNotices.getState();
      // Already open by the user's hand: it stays theirs, the new ones are marked.
      useNotices.setState({ open: true, arrived: s.open ? s.arrived : true, fresh: [...s.fresh, ...came.map((n) => n.id)] });
    });
  });
}

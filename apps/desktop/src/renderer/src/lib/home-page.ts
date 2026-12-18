import { HOME_PAGE_SETTING } from '@ade/contracts';
import { create } from 'zustand';
import { host } from './bridge.ts';
import { homeKey, homeTarget } from './home-target.ts';
import { loadOwnPages, useOwnPages } from './own-pages.ts';
import { PAGES } from './pages.ts';
import { attempt, useStore } from './store.ts';

const TABS = PAGES.map((p) => p.tab as string);

/** PL-20: the home page as stored (a tab name or an own page id); null until read. */
export const useHomePage = create<{ stored: string | null }>(() => ({ stored: null }));

/** The home page's key now, falling back to Sessions when the stored one is gone. */
export function useHomeKey(): string {
  const stored = useHomePage((h) => h.stored);
  const ids = useOwnPages((o) => o.pages.map((p) => p.id).join(' '));
  return homeKey(homeTarget(stored, TABS, ids ? ids.split(' ') : []));
}

/** Saves the home page; it is used from the next start. */
export async function setHomePage(key: string): Promise<boolean> {
  const done = await attempt(() => host.call('settings.set', { key: HOME_PAGE_SETTING, value: key }));
  if (done) useHomePage.setState({ stored: key });
  return !!done;
}

let started = false;

/** Once, at start-up: reads the home page and the user's own pages, then opens the home page. */
export async function openHomeAtStart(): Promise<void> {
  if (started) return;
  started = true;
  const [saved] = await Promise.all([attempt(() => host.call('settings.get', { key: HOME_PAGE_SETTING })), loadOwnPages()]);
  const stored = typeof saved?.value === 'string' ? saved.value : null;
  useHomePage.setState({ stored });
  // The user went somewhere while the settings loaded: they stay there.
  const now = useStore.getState();
  if (now.tab !== 'sessions' || now.page !== null) return;
  const target = homeTarget(stored, TABS, useOwnPages.getState().pages.map((p) => p.id));
  if ('page' in target) useStore.getState().openPage(target.page);
  else if (target.tab !== 'sessions') useStore.getState().setTab(target.tab);
}

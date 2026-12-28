import { OWN_PAGES_SETTING, OwnPages, type OwnPage, type OwnPageScroll } from '@ade/contracts';
import { create } from 'zustand';
import { host } from './bridge.ts';
import { layoutKeys, unwireSessionTabs } from './session-tabs-wire.ts';
import { dockById, forgetDock } from './session-tabs.ts';
import { attempt, useStore } from './store.ts';

/** PL-19: the user's own pages, stored apart from ADE's. `dialog` is the one being named: a new page or a rename. */
interface State {
  pages: OwnPage[];
  /** Until the list is read, nothing is saved over it. */
  loaded: boolean;
  dialog: { id: string | null } | null;
}

export const useOwnPages = create<State>(() => ({ pages: [], loaded: false, dialog: null }));

export async function loadOwnPages(): Promise<void> {
  if (useOwnPages.getState().loaded) return;
  const saved = await attempt(() => host.call('settings.get', { key: OWN_PAGES_SETTING }));
  if (!saved) return;
  const read = OwnPages.safeParse(saved.value ?? []);
  useOwnPages.setState({ pages: read.success ? read.data : [], loaded: true });
}

async function save(pages: OwnPage[]): Promise<boolean> {
  const done = await attempt(() => host.call('settings.set', { key: OWN_PAGES_SETTING, value: pages }));
  if (done) useOwnPages.setState({ pages });
  return !!done;
}

let saving: Promise<unknown> = Promise.resolve();

/**
 * Saves one change at a time, each made to the list as the change before it left it, so two quick changes (a new page
 * and a rename, say) never save over each other.
 */
function change(next: (pages: OwnPage[]) => OwnPage[]): Promise<boolean> {
  const done = saving.then(() => save(next(useOwnPages.getState().pages)));
  saving = done.catch(() => undefined);
  return done;
}

export const namePage = (id: string | null) => {
  if (useOwnPages.getState().loaded) useOwnPages.setState({ dialog: { id } });
};

export async function createPage(name: string): Promise<boolean> {
  const page = { id: `p${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`, name: name.trim() };
  if (!(await change((pages) => [...pages, page]))) return false;
  useStore.getState().openPage(page.id);
  return true;
}

export const renamePage = (id: string, name: string) => change((pages) => pages.map((p) => (p.id === id ? { ...p, name: name.trim() } : p)));

/** PL-24: a page that scrolls and is only as large as its panels need. */
export const AS_NEEDED: OwnPageScroll = { height: 1, width: 1 };
/** Lets a page scroll, or without `scroll` makes it fit the window. */
export const setPageScroll = (id: string, scroll: OwnPageScroll | undefined) =>
  change((pages) => pages.map((p) => (p.id === id ? { id: p.id, name: p.name, ...(scroll ? { scroll } : {}) } : p)));

/** Asks, then removes a page and what was saved of its panels. The sessions in them are not touched. */
export function askDeletePage(page: OwnPage): void {
  useStore.getState().ask({
    title: `Delete ${page.name}?`,
    body: 'The page and the layout of its panels are removed. Its sessions, terminals and files stay.',
    confirmLabel: 'Delete page',
    danger: true,
    onConfirm: () => void deletePage(page.id),
  });
}

async function deletePage(id: string): Promise<void> {
  if (!(await change((pages) => pages.filter((p) => p.id !== id)))) return;
  // From here on the page's panels save nothing any more.
  dockById(id).removed = true;
  unwireSessionTabs(id);
  if (useStore.getState().page === id) useStore.getState().setTab('sessions');
  forgetDock(id);
  for (const key of Object.values(layoutKeys(id))) void host.call('settings.set', { key, value: null }).catch(() => undefined);
}

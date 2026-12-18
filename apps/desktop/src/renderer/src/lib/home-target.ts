import type { Tab } from './store.ts';

/** PL-20: where ADE opens. */
export type HomeTarget = { tab: Tab } | { page: string };

/** The default home page, and what a home that is gone (a deleted page) falls back to. */
export const DEFAULT_HOME = 'sessions';

/**
 * What a stored home page opens: one of ADE's pages by tab name, else one of the user's own pages by id; Sessions when
 * it names neither (unset, a page since deleted, anything else). Pure.
 */
export function homeTarget(stored: unknown, tabs: readonly string[], ownIds: readonly string[]): HomeTarget {
  if (typeof stored === 'string' && tabs.includes(stored)) return { tab: stored as Tab };
  if (typeof stored === 'string' && ownIds.includes(stored)) return { page: stored };
  return { tab: DEFAULT_HOME };
}

/** The key a page is stored and compared by: its tab name, or its own page id. Pure. */
export const homeKey = (t: HomeTarget): string => ('tab' in t ? t.tab : t.page);

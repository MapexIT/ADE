import type { NeedsYouItem } from '@ade/contracts';
import { create } from 'zustand';

/**
 * AP-15: which Needs-you items the user has seen (Needs you was open while they were in it), so the top bar button
 * can raise attention for new ones. Kept in the window's storage; only keys still in the list are kept.
 */
const KEY = 'ade.inbox.seen';

const read = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};

export const useInboxSeen = create<{ seen: ReadonlySet<string>; mark(ids: readonly string[]): void }>((set) => ({
  seen: new Set(read()),
  mark(ids) {
    const seen = new Set(ids);
    try {
      localStorage.setItem(KEY, JSON.stringify([...seen]));
    } catch {
      // storage unavailable: seen until the window closes
    }
    set({ seen });
  },
}));

/** How many items are not seen yet. Pure. */
export const unseenCount = (ids: readonly string[], seen: ReadonlySet<string>) => ids.filter((id) => !seen.has(id)).length;

/**
 * What makes an item seen: its id with the review it is about, or its title when it has none, so a newer review on the
 * same pull request (the same id) is new again. Pure.
 */
export const seenKey = (item: Pick<NeedsYouItem, 'id' | 'reviewKey' | 'title'>) => `${item.id}\n${item.reviewKey ?? item.title}`;

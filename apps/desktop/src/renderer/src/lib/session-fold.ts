import { create } from 'zustand';

/**
 * WA-04: the session's two violet areas, the header and the footer (what runs now, asides and the composer), can each
 * be folded to one row. Both start open; the choice is kept for every session and survives a restart.
 */
export type FoldArea = 'header' | 'footer';
export type FoldState = Record<FoldArea, boolean>;

export const SESSION_FOLD_KEY = 'ade.session.fold';
export const DEFAULT_FOLD: FoldState = { header: true, footer: true };

/** Reads the kept choice; anything missing or unreadable is open. */
export function parseFold(raw: string | null): FoldState {
  if (!raw) return { ...DEFAULT_FOLD };
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object') return { ...DEFAULT_FOLD };
    const v = value as Partial<Record<FoldArea, unknown>>;
    return { header: v.header !== false, footer: v.footer !== false };
  } catch {
    return { ...DEFAULT_FOLD };
  }
}

const read = (): FoldState => {
  try {
    return parseFold(localStorage.getItem(SESSION_FOLD_KEY));
  } catch {
    return { ...DEFAULT_FOLD };
  }
};

interface SessionFoldStore {
  open: FoldState;
  toggle(area: FoldArea): void;
}

export const useSessionFold = create<SessionFoldStore>((set, get) => ({
  open: read(),
  toggle(area) {
    const open = { ...get().open, [area]: !get().open[area] };
    try {
      localStorage.setItem(SESSION_FOLD_KEY, JSON.stringify(open));
    } catch {
      // not kept; the choice lasts until the app closes
    }
    set({ open });
  },
}));

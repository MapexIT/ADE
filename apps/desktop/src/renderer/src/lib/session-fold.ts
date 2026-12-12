import { create } from 'zustand';

/**
 * WA-04: the session's two violet areas, the header and the footer (what runs now, asides and the composer), can each
 * be folded to one row. Both start open; the choice is kept for every session and survives a restart. It is kept in
 * the host's settings (`SESSION_FOLD_SETTING`), with localStorage as a quick first read before the host answers; the
 * renderer's localStorage alone is lost whenever its origin changes (a new dev-server port, dev versus packaged).
 */
export type FoldArea = 'header' | 'footer';
export type FoldState = Record<FoldArea, boolean>;

export const SESSION_FOLD_KEY = 'ade.session.fold';
export const SESSION_FOLD_SETTING = 'ui.sessionFold';
export const DEFAULT_FOLD: FoldState = { header: true, footer: true };

/** Reads a kept choice (a stored value); anything missing or unreadable is open. Pure. */
export function foldFrom(value: unknown): FoldState {
  if (!value || typeof value !== 'object') return { ...DEFAULT_FOLD };
  const v = value as Partial<Record<FoldArea, unknown>>;
  return { header: v.header !== false, footer: v.footer !== false };
}

/** Reads the kept choice from its JSON text; anything missing or unreadable is open. Pure. */
export function parseFold(raw: string | null): FoldState {
  if (!raw) return { ...DEFAULT_FOLD };
  try {
    return foldFrom(JSON.parse(raw));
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
  /** Takes the host's kept choice at start-up, without saving it back. */
  restore(open: FoldState): void;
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
  restore(open) {
    try {
      localStorage.setItem(SESSION_FOLD_KEY, JSON.stringify(open));
    } catch {
      // the host keeps it anyway
    }
    set({ open });
  },
}));

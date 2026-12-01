/**
 * OB-T00: which Observe view is open (Board, Agents or Teams) and whether the Stream column is open, kept per
 * workspace in renderer storage the way Peek keeps its pin (`lib/peek.ts`, `components/peek/PeekRoot.tsx`).
 * Pure apart from `observeStorage`, which never throws.
 */

export type ObserveView = 'board' | 'agents' | 'teams';

export const OBSERVE_VIEWS: { value: ObserveView; label: string }[] = [
  { value: 'board', label: 'Board' },
  { value: 'agents', label: 'Agents' },
  { value: 'teams', label: 'Teams' },
];

export const DEFAULT_OBSERVE_VIEW: ObserveView = 'board';

export const observeViewKey = (workspaceId: string) => `ade.observe.view.${workspaceId}`;
export const streamOpenKey = (workspaceId: string) => `ade.observe.stream.${workspaceId}`;

/** A stored view, or the default (Board) for anything else. */
export function parseObserveView(raw: string | null | undefined): ObserveView {
  return raw === 'board' || raw === 'agents' || raw === 'teams' ? raw : DEFAULT_OBSERVE_VIEW;
}

/** The Stream column is open only when "open" was stored. */
export const parseStreamOpen = (raw: string | null | undefined): boolean => raw === 'open';
export const serialiseStreamOpen = (open: boolean): string | null => (open ? 'open' : null);

/** Renderer storage that can be missing or refuse (private windows, a full disk); failures read as nothing stored. */
export const observeStorage = {
  read(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  write(key: string, value: string | null): void {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch {
      // not kept; the default applies next time
    }
  },
};

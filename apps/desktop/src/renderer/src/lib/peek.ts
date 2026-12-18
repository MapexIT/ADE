import type { FileChange, NeedsYouItem, Session } from '@ade/contracts';
import { givenTitle, groupOf, isLive, STATE_LABELS } from '@ade/session-core';
import { create } from 'zustand';
import type { Tab } from './store.ts';

/**
 * PL-09 Peek: a live panel that shows one session beside whatever page is open, with its pending approvals and a
 * message box. Renderer only. Every session reference on every page carries `data-peek-session` (`peekTarget`),
 * and one set of window listeners (`components/peek/PeekRoot.tsx`) turns those into the chip, the shortcut and the
 * follow rule. Everything in this file is pure apart from the store at the bottom.
 */

export const PEEK_ATTR = 'data-peek-session';

/** Spread onto the element that already stands for a session: `<button {...peekTarget(id)}>`. */
export const peekTarget = (sessionId: string) => ({ [PEEK_ATTR]: sessionId }) as { 'data-peek-session': string };

/**
 * Ctrl Shift Space (Meta on a Mac keyboard). Read from `code`, so it does not depend on the keyboard layout. Alt
 * is left alone: Ctrl Alt Shift Space is nobody's chord here, and AltGr reports as Ctrl Alt on Windows.
 */
export function isPeekShortcut(e: Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>): boolean {
  return e.code === 'Space' && (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey;
}

/** The part of a DOM element `targetOf` needs, so it can be tested without a DOM. */
export interface ElementLike {
  closest(selector: string): ElementLike | null;
  getAttribute(name: string): string | null;
}

/** Places where a session reference is never peekable: modal dialogs make the page inert, and terminals and editors keep their keys. */
export const NOT_PEEKABLE = '[role="dialog"], .xterm, .monaco-editor';

/** The session reference `el` is on or inside, if any. */
export function targetOf<E extends ElementLike>(el: E | null | undefined): { sessionId: string; element: E } | null {
  if (!el || typeof el.closest !== 'function') return null;
  if (el.closest(NOT_PEEKABLE)) return null;
  const ref = el.closest(`[${PEEK_ATTR}]`) as E | null;
  const sessionId = ref?.getAttribute(PEEK_ATTR);
  return ref && sessionId ? { sessionId, element: ref } : null;
}

export interface PeekState {
  sessionId: string | null;
  open: boolean;
  pinned: boolean;
  /** The session peeked last in this window, for the next "Peek" with nothing focused. */
  lastSessionId: string | null;
  /** Unsent messages, per session, until they are sent. */
  drafts: Record<string, string>;
}

export type PeekAction =
  | { type: 'open'; sessionId: string }
  | { type: 'retarget'; sessionId: string }
  | { type: 'close' }
  | { type: 'pin' }
  | { type: 'unpin' }
  | { type: 'tabChanged'; tab: Tab; selectedSessionId: string | null }
  | { type: 'selectedChanged'; tab: Tab; selectedSessionId: string | null }
  | { type: 'sessionsRemoved'; ids: readonly string[] }
  | { type: 'workspaceChanged'; pinnedSessionId: string | null; sessionIds: readonly string[] }
  | { type: 'draft'; sessionId: string; text: string }
  | { type: 'sent'; sessionId: string };

export const initialPeek = (): PeekState => ({ sessionId: null, open: false, pinned: false, lastSessionId: null, drafts: {} });

const closed = (s: PeekState): PeekState => (s.open || s.pinned || s.sessionId ? { ...s, open: false, pinned: false, sessionId: null } : s);

/** The peek's state machine. Pure; every action from every state is unit tested. */
export function peekReducer(s: PeekState, a: PeekAction): PeekState {
  switch (a.type) {
    case 'open':
      // An explicit open (chip, shortcut, button, title menu) also moves a pinned peek; it stays pinned.
      return { ...s, open: true, sessionId: a.sessionId, lastSessionId: a.sessionId };
    case 'retarget':
      // Following keyboard focus: only an open, unpinned peek follows.
      if (!s.open || s.pinned || s.sessionId === a.sessionId) return s;
      return { ...s, sessionId: a.sessionId, lastSessionId: a.sessionId };
    case 'close':
      return closed(s);
    case 'pin':
      return s.open && s.sessionId && !s.pinned ? { ...s, pinned: true } : s;
    case 'unpin':
      return s.pinned ? { ...s, pinned: false } : s;
    case 'tabChanged':
      // A pinned peek stays across pages; an unpinned one belongs to the page it was opened on.
      return s.pinned ? s : closed(s);
    case 'selectedChanged':
      // The peeked session came on screen: the page shows it now. A pinned peek says so instead of closing.
      if (s.pinned || !s.open) return s;
      return a.tab === 'sessions' && a.selectedSessionId === s.sessionId ? closed(s) : s;
    case 'sessionsRemoved': {
      const gone = new Set(a.ids);
      const drafts = Object.fromEntries(Object.entries(s.drafts).filter(([id]) => !gone.has(id)));
      const next = { ...s, drafts, lastSessionId: s.lastSessionId && gone.has(s.lastSessionId) ? null : s.lastSessionId };
      return s.sessionId && gone.has(s.sessionId) ? closed(next) : next;
    }
    case 'workspaceChanged': {
      const pin = a.pinnedSessionId && a.sessionIds.includes(a.pinnedSessionId) ? a.pinnedSessionId : null;
      return pin ? { ...s, open: true, pinned: true, sessionId: pin, lastSessionId: pin } : { ...s, open: false, pinned: false, sessionId: null, lastSessionId: null };
    }
    case 'draft': {
      const drafts = { ...s.drafts };
      if (a.text) drafts[a.sessionId] = a.text;
      else delete drafts[a.sessionId];
      return { ...s, drafts };
    }
    case 'sent': {
      if (!(a.sessionId in s.drafts)) return s;
      const drafts = { ...s.drafts };
      delete drafts[a.sessionId];
      return { ...s, drafts };
    }
  }
}

export interface ContextInput {
  focused: string | null;
  last: string | null;
  inbox: readonly Pick<NeedsYouItem, 'sessionId' | 'createdAt'>[];
  sessions: Readonly<Record<string, Pick<Session, 'id' | 'state' | 'createdAt'>>>;
  /** Newest event time per session (`Activity.lastEventAt`). */
  lastEventAt: Readonly<Record<string, number | null | undefined>>;
  selected: string | null;
}

/**
 * The session a peek opens on when nothing peekable is focused: the focused reference's, the one peeked last,
 * the oldest Needs-you item's, the working session with the newest event, the selected one, and then the newest
 * session. Null with no sessions.
 */
export function contextSession(c: ContextInput): string | null {
  const known = (id: string | null | undefined): id is string => !!id && !!c.sessions[id];
  if (known(c.focused)) return c.focused;
  if (known(c.last)) return c.last;
  const waiting = c.inbox.filter((i) => known(i.sessionId)).sort((x, y) => x.createdAt.localeCompare(y.createdAt))[0];
  if (waiting) return waiting.sessionId;
  const all = Object.values(c.sessions);
  const working = all.filter((s) => isLive(s.state)).sort((x, y) => (c.lastEventAt[y.id] ?? 0) - (c.lastEventAt[x.id] ?? 0))[0];
  if (working) return working.id;
  if (known(c.selected)) return c.selected;
  return all.sort((x, y) => y.createdAt.localeCompare(x.createdAt))[0]?.id ?? null;
}

export interface PeekGroup {
  label: 'Needs you' | 'Working' | 'Ready for review';
  sessions: { id: string; title: string; state: string }[];
}

/** The title menu: sessions under Needs you (by state or an open inbox item), Working and Ready for review; ended ones are left out. */
export function peekOrder(sessions: readonly Pick<Session, 'id' | 'title' | 'state' | 'createdAt'>[], inbox: readonly Pick<NeedsYouItem, 'sessionId'>[]): PeekGroup[] {
  const asked = new Set(inbox.map((i) => i.sessionId).filter(Boolean));
  const groups: PeekGroup[] = [
    { label: 'Needs you', sessions: [] },
    { label: 'Working', sessions: [] },
    { label: 'Ready for review', sessions: [] },
  ];
  const newest = [...sessions].sort((x, y) => y.createdAt.localeCompare(x.createdAt));
  for (const s of newest) {
    const g = groupOf(s.state);
    if (g === 'done') continue;
    const at = asked.has(s.id) || g === 'needs-you' ? 0 : g === 'working' ? 1 : 2;
    groups[at]!.sessions.push({ id: s.id, title: givenTitle(s), state: STATE_LABELS[s.state] });
  }
  return groups.filter((g) => g.sessions.length);
}

export const TAIL = 40;

/** The last `n` timeline items, and whether there are earlier ones. */
export function tail<T>(items: readonly T[], n = TAIL): { items: readonly T[]; earlier: boolean } {
  return items.length > n ? { items: items.slice(-n), earlier: true } : { items, earlier: false };
}

/** "4 files changed · +120 −14" and the five files with the most changed lines. Binary files count as files without lines. */
export function changesLine(files: readonly Pick<FileChange, 'path' | 'status' | 'additions' | 'deletions'>[]): { line: string; top: typeof files } {
  if (!files.length) return { line: 'No changes yet', top: [] };
  const add = files.reduce((n, f) => n + (f.status === 'binary' ? 0 : f.additions), 0);
  const del = files.reduce((n, f) => n + (f.status === 'binary' ? 0 : f.deletions), 0);
  const lines = (f: (typeof files)[number]) => (f.status === 'binary' ? 0 : f.additions + f.deletions);
  const top = [...files].sort((x, y) => lines(y) - lines(x) || x.path.localeCompare(y.path)).slice(0, 5);
  return { line: `${files.length} ${files.length === 1 ? 'file' : 'files'} changed · +${add} −${del}`, top };
}

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export const CHIP = { width: 84, height: 28, gap: 4, room: 96 } as const;

/** Where the Peek chip goes: just outside the reference's right edge when 96 px are free, else inside its top right corner; never off screen. */
export function chipPlacement(rect: Rect, viewport: { width: number; height: number }, chip: { width: number; height: number } = CHIP): { left: number; top: number; inside: boolean } {
  const inside = viewport.width - rect.right < CHIP.room;
  const left = inside ? rect.right - chip.width - CHIP.gap : rect.right + CHIP.gap;
  const top = inside ? rect.top + CHIP.gap : rect.top + Math.max(0, (Math.min(rect.bottom - rect.top, 44) - chip.height) / 2);
  const clamp = (v: number, max: number) => Math.max(CHIP.gap, Math.min(v, max - CHIP.gap));
  return { left: clamp(left, viewport.width - chip.width), top: clamp(top, viewport.height - chip.height), inside };
}

/** The key the pinned session is kept under, per workspace. */
export const pinnedKey = (workspaceId: string) => `ade.peek.pinned.${workspaceId}`;

/** Reads a stored pin: `{"sessionId":"…"}`. Anything else is no pin. */
export function parsePinned(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (value && typeof value === 'object' && 'sessionId' in value) {
      const id = (value as { sessionId: unknown }).sessionId;
      if (typeof id === 'string' && id.length > 0 && id.length <= 200) return id;
    }
  } catch {
    // malformed: no pin
  }
  return null;
}

export const serialisePinned = (sessionId: string) => JSON.stringify({ sessionId });

/** The window is wide enough to dock a pinned peek beside the page. */
export const DOCK_MIN_WIDTH = 1180;
/** Below this the panel takes the whole width but a gutter, and cannot be pinned. */
export const NARROW_WIDTH = 760;

/** The panel's width for a window width: 440 px, or the window minus 320 px when that is less. */
export function panelWidth(windowWidth: number): number {
  if (windowWidth < NARROW_WIDTH) return Math.max(0, windowWidth - 16);
  return Math.min(440, windowWidth - 320);
}

/** Minutes and seconds since a time, for the "Now" line ("1 min 12 s"). */
export function sinceText(fromMs: number, nowMs: number): string {
  const s = Math.max(0, Math.floor((nowMs - fromMs) / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${s % 60} s`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** How the last turn ended, in words. An error is `strong` (semibold ink), never a colour. */
export function outcomeText(turn: number, stopReason: string | null): { text: string; strong: boolean } {
  if (stopReason === null) return { text: turn ? `Turn ${turn} ended` : 'No turns yet', strong: false };
  if (stopReason === 'end_turn') return { text: `Turn ${turn} finished`, strong: false };
  if (stopReason === 'cancelled') return { text: `Turn ${turn} was cancelled`, strong: false };
  if (/error|fail/i.test(stopReason)) return { text: 'Stopped with an error', strong: true };
  return { text: `Turn ${turn} ended: ${stopReason.replace(/_/g, ' ')}`, strong: false };
}

interface PeekStore extends PeekState {
  dispatch(action: PeekAction): void;
}

export const usePeek = create<PeekStore>((set) => ({
  ...initialPeek(),
  dispatch: (action) => set((s) => peekReducer(s, action)),
}));

export const peek = (action: PeekAction) => usePeek.getState().dispatch(action);

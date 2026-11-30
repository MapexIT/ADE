import { contextSession, peek, targetOf, usePeek } from '../../lib/peek.ts';
import { useStore } from '../../lib/store.ts';

/**
 * PL-09: the peek's focus rules, shared by the window listeners, the top bar button, the palette and the panel.
 * The peek is not modal: opening it leaves focus where it was, and focus only goes into the panel on request
 * (the shortcut again). Focus then goes to the panel itself, never to an approval option, so a following Space or
 * Enter cannot allow a request by accident.
 */

export const PANEL_ID = 'peek-panel';
export const BUTTON_ID = 'peek-button';

/** Where focus was when the peek was opened or entered, to go back to. */
let origin: HTMLElement | null = null;

export const panelElement = () => document.getElementById(PANEL_ID);
export const focusInPanel = () => !!panelElement()?.contains(document.activeElement);

const remember = (el: Element | null) => {
  if (el instanceof HTMLElement && el !== document.body && !panelElement()?.contains(el)) origin = el;
};

/** The session the peek opens on when nothing peekable is focused. */
export function contextNow(): string | null {
  const s = useStore.getState();
  const focused = targetOf(document.activeElement)?.sessionId ?? null;
  const lastEventAt = Object.fromEntries(Object.entries(s.activity).map(([id, a]) => [id, a.lastEventAt]));
  return contextSession({ focused, last: usePeek.getState().lastSessionId, inbox: s.inbox, sessions: s.sessions, lastEventAt, selected: s.selectedSessionId });
}

/** Opens (or moves) the peek on a session. Focus stays where it is. */
export function openPeek(sessionId: string | null, from: Element | null = document.activeElement) {
  remember(from);
  if (sessionId) peek({ type: 'open', sessionId });
  else usePeek.setState({ open: true, sessionId: null });
}

/** Moves focus to the panel itself (it has `tabIndex={-1}`). */
export function focusPanel() {
  remember(document.activeElement);
  requestAnimationFrame(() => panelElement()?.focus());
}

/** Back to where focus came from, or to the top bar's Peek button when that element has gone. */
export function returnFocus() {
  const target = origin?.isConnected && !panelElement()?.contains(origin) ? origin : document.getElementById(BUTTON_ID);
  target?.focus();
}

/** Closes the peek; focus inside it goes back to where it came from. */
export function closePeek() {
  const inside = focusInPanel();
  peek({ type: 'close' });
  if (inside) returnFocus();
}

/** The top bar button: opens the peek on the context session, or closes an open one. */
export function togglePeek() {
  if (usePeek.getState().open) closePeek();
  else openPeek(contextNow());
}

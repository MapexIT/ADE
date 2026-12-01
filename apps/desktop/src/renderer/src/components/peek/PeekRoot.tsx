import { useSessionIdentity } from '../../lib/session-identity.ts';
import { Eye } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { CHIP, chipPlacement, DOCK_MIN_WIDTH, isPeekShortcut, panelWidth, parsePinned, peek, pinnedKey, serialisePinned, targetOf, usePeek } from '../../lib/peek.ts';
import { useStore } from '../../lib/store.ts';
import { closePeek, contextNow, focusInPanel, focusPanel, openPeek, returnFocus } from './controller.ts';
import { peekMotion } from './motion.ts';
import { PeekPanel } from './PeekPanel.tsx';

const SHOW_AFTER_MS = 350;
const HIDE_AFTER_MS = 150;
const FOLLOW_AFTER_MS = 120;

const storage = {
  read(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  write(key: string, value: string | null) {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch {
      // storage unavailable: the pin lasts until the window closes
    }
  },
};

/** The window width, live. */
function useWindowWidth() {
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const on = () => setWidth(window.innerWidth);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return width;
}

/**
 * PL-09: mounted once beside the dialogs. Owns the window listeners (the shortcut, Esc, focus follow, the hover
 * chip), keeps the peek in step with the page, the workspace and the stored pin, and renders the panel.
 */
export function PeekRoot() {
  usePeekKeys();
  usePeekFollow();
  usePeekSync();
  const { open, pinned, sessionId } = usePeek();
  const reduce = !!useReducedMotion();
  const width = useWindowWidth();
  const panel = panelWidth(width);
  const docked = pinned && open && width >= DOCK_MIN_WIDTH;
  const title = useSessionIdentity(sessionId)?.name;

  // The dock: the page content narrows by the panel's width, in one step.
  useEffect(() => {
    const root = document.documentElement;
    if (docked) root.style.setProperty('--peek-dock', `${panel}px`);
    else root.style.removeProperty('--peek-dock');
    return () => void root.style.removeProperty('--peek-dock');
  }, [docked, panel]);

  const m = peekMotion(reduce);
  return (
    <>
      <PeekChip />
      <div aria-live="polite" className="sr-only">
        {open ? `Peek: ${title ?? 'no session'}${pinned ? ', pinned' : ''}` : ''}
      </div>
      <AnimatePresence>
        {open ? (
          <motion.aside
            key="peek"
            id="peek-panel"
            role="complementary"
            aria-label={`Peek: ${title ?? 'no session'}`}
            tabIndex={-1}
            {...m.panel}
            style={{ width: panel }}
            className={
              'fixed top-13 right-0 bottom-0 z-30 flex flex-col border-l border-line bg-surface outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset ' +
              (docked ? '' : 'shadow-[var(--shadow-pop)]')
            }
          >
            <PeekPanel sessionId={sessionId} pinned={pinned} canPin={width >= DOCK_MIN_WIDTH} />
          </motion.aside>
        ) : null}
      </AnimatePresence>
    </>
  );
}

/** Ctrl Shift Space and Esc. */
function usePeekKeys() {
  useEffect(() => {
    // Space activates a focused button on key up: the chord's key up is swallowed too, so it never clicks a reference.
    let swallowUp = false;
    const onDown = (e: KeyboardEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      if (isPeekShortcut(e)) {
        if (target?.closest('.xterm, .monaco-editor')) return;
        if (document.querySelector('[role="dialog"]')) return;
        e.preventDefault();
        e.stopPropagation();
        swallowUp = true;
        const state = usePeek.getState();
        const ref = targetOf(document.activeElement);
        if (focusInPanel()) returnFocus();
        else if (ref && ref.sessionId !== state.sessionId) openPeek(ref.sessionId, ref.element);
        else if (ref && !state.open) openPeek(ref.sessionId, ref.element);
        else if (state.open) focusPanel();
        else openPeek(contextNow());
        return;
      }
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const state = usePeek.getState();
      if (!state.open) return;
      if (focusInPanel()) {
        // Menus and popovers inside the peek close themselves first.
        if (target?.closest('[role="menu"], [role="listbox"]')) return;
        e.preventDefault();
        if (state.pinned) returnFocus();
        else closePeek();
      } else if (!state.pinned && targetOf(document.activeElement)) {
        e.preventDefault();
        closePeek();
      }
    };
    const onUp = (e: KeyboardEvent) => {
      if (swallowUp && e.code === 'Space') {
        e.preventDefault();
        e.stopPropagation();
        swallowUp = false;
      }
    };
    window.addEventListener('keydown', onDown, true);
    window.addEventListener('keyup', onUp, true);
    return () => {
      window.removeEventListener('keydown', onDown, true);
      window.removeEventListener('keyup', onUp, true);
    };
  }, []);
}

/** While open and not pinned, keyboard focus on another session reference moves the peek after 120 ms. */
function usePeekFollow() {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onFocus = () => {
      const s = usePeek.getState();
      if (!s.open || s.pinned) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        // Read focus when the timer fires, not from the event: focus events can arrive late (Wayland).
        const el = document.activeElement;
        if (!(el instanceof HTMLElement) || !el.matches(':focus-visible')) return;
        const ref = targetOf(el);
        if (ref) peek({ type: 'retarget', sessionId: ref.sessionId });
      }, FOLLOW_AFTER_MS);
    };
    document.addEventListener('focusin', onFocus);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener('focusin', onFocus);
    };
  }, []);
}

/** Keeps the peek in step with the page, the selection, deleted sessions, the workspace and the stored pin. */
function usePeekSync() {
  useEffect(() => {
    const restore = () => {
      const s = useStore.getState();
      const pinned = s.workspaceId ? parsePinned(storage.read(pinnedKey(s.workspaceId))) : null;
      peek({ type: 'workspaceChanged', pinnedSessionId: pinned, sessionIds: Object.keys(s.sessions) });
    };
    if (useStore.getState().workspaceId) restore();
    const offStore = useStore.subscribe((s, prev) => {
      if (s.workspaceId !== prev.workspaceId) return restore();
      if (s.tab !== prev.tab) peek({ type: 'tabChanged', tab: s.tab, selectedSessionId: s.selectedSessionId });
      else if (s.selectedSessionId !== prev.selectedSessionId) peek({ type: 'selectedChanged', tab: s.tab, selectedSessionId: s.selectedSessionId });
      if (s.sessions !== prev.sessions) {
        const gone = Object.keys(prev.sessions).filter((id) => !s.sessions[id]);
        if (gone.length) peek({ type: 'sessionsRemoved', ids: gone });
      }
    });
    const offPeek = usePeek.subscribe((p, prev) => {
      // Focus inside a peek that is closing goes back where it came from (page switch, session removed).
      if (prev.open && !p.open && focusInPanel()) returnFocus();
      const workspaceId = useStore.getState().workspaceId;
      if (workspaceId && (p.pinned !== prev.pinned || p.sessionId !== prev.sessionId)) {
        storage.write(pinnedKey(workspaceId), p.pinned && p.sessionId ? serialisePinned(p.sessionId) : null);
      }
    });
    return () => {
      offStore();
      offPeek();
    };
  }, []);
}

/**
 * The floating "Peek" button by a hovered or keyboard-focused session reference. A real button, but out of the tab
 * order and hidden from assistive technology: keyboard and screen reader users have the shortcut and the top bar
 * button, so it adds no tab stop to every row.
 */
function PeekChip() {
  const [chip, setChip] = useState<{ sessionId: string; left: number; top: number; el: HTMLElement } | null>(null);
  const reduce = !!useReducedMotion();
  const chipRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let showTimer: ReturnType<typeof setTimeout> | null = null;
    let hideTimer: ReturnType<typeof setTimeout> | null = null;
    let current: HTMLElement | null = null;
    const clear = (t: ReturnType<typeof setTimeout> | null) => {
      if (t) clearTimeout(t);
      return null;
    };
    const eligible = (sessionId: string) => {
      const s = useStore.getState();
      // No chip on the session the Sessions page is showing, nor on the one already in the peek.
      if (s.tab === 'sessions' && s.selectedSessionId === sessionId) return false;
      const p = usePeek.getState();
      return !(p.open && p.sessionId === sessionId);
    };
    const show = (el: HTMLElement, sessionId: string) => {
      if (!el.isConnected || !eligible(sessionId)) return;
      const r = el.getBoundingClientRect();
      const at = chipPlacement(r, { width: window.innerWidth, height: window.innerHeight });
      // Never over the top bar, so every page tab and control stays visible and clickable.
      const barBottom = document.querySelector('header')?.getBoundingClientRect().bottom ?? 0;
      current = el;
      setChip({ sessionId, left: at.left, top: Math.max(at.top, barBottom + 4), el });
    };
    const hideSoon = () => {
      showTimer = clear(showTimer);
      if (hideTimer) return;
      hideTimer = setTimeout(() => {
        hideTimer = null;
        current = null;
        setChip(null);
      }, HIDE_AFTER_MS);
    };
    const onOver = (e: PointerEvent) => {
      const el = e.target instanceof Element ? e.target : null;
      if (el && chipRef.current?.contains(el)) {
        hideTimer = clear(hideTimer);
        return;
      }
      const ref = targetOf(el);
      if (!ref || !(ref.element instanceof HTMLElement)) return hideSoon();
      hideTimer = clear(hideTimer);
      if (ref.element === current) return;
      showTimer = clear(showTimer);
      const target = ref.element;
      showTimer = setTimeout(() => {
        showTimer = null;
        show(target, ref.sessionId);
      }, SHOW_AFTER_MS);
    };
    const onFocus = () => {
      const el = document.activeElement;
      const ref = el instanceof HTMLElement && el.matches(':focus-visible') ? targetOf(el) : null;
      if (ref && ref.element instanceof HTMLElement) {
        hideTimer = clear(hideTimer);
        showTimer = clear(showTimer);
        show(ref.element, ref.sessionId);
      } else if (current && !current.contains(el)) hideSoon();
    };
    const onScroll = () => {
      showTimer = clear(showTimer);
      hideTimer = clear(hideTimer);
      if (current) {
        current = null;
        setChip(null);
      }
    };
    const offStore = useStore.subscribe((s, prev) => {
      if (s.tab !== prev.tab) onScroll();
    });
    window.addEventListener('pointerover', onOver);
    document.addEventListener('focusin', onFocus);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('blur', onScroll);
    return () => {
      clear(showTimer);
      clear(hideTimer);
      offStore();
      window.removeEventListener('pointerover', onOver);
      document.removeEventListener('focusin', onFocus);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('blur', onScroll);
    };
  }, []);

  const m = peekMotion(reduce);
  return (
    <AnimatePresence>
      {chip ? (
        <motion.button
          key="chip"
          ref={chipRef}
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          data-peek-chip=""
          {...m.chip}
          // Keep focus where it is: the peek opens beside it.
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => {
            openPeek(chip.sessionId, chip.el);
            setChip(null);
          }}
          style={{ left: chip.left, top: chip.top, width: CHIP.width }}
          className="fixed z-30 inline-flex h-7 items-center justify-center gap-1.5 rounded-[var(--radius)] border border-accent/60 bg-[var(--surface-glass)] px-2 text-[12px] font-semibold text-ink shadow-[var(--shadow-pop)] backdrop-blur-xl hover:border-accent hover:bg-accent-tint"
        >
          <Eye className="size-3.5 text-accent-soft" aria-hidden="true" />
          Peek
        </motion.button>
      ) : null}
    </AnimatePresence>
  );
}

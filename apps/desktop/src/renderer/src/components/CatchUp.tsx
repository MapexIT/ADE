import { showsSession } from '../lib/session-tabs.ts';
import { SessionLabel } from './SessionMark.tsx';
import type { AgentId, CatchUpItem } from '@ade/contracts';
import { newsCountText, sinceText, STATE_LABELS } from '@ade/session-core';
import { Button, cx } from '@ade/ui';
import { Bell, BellDot, Check, CheckCheck, GitCompareArrows, MessageSquare } from 'lucide-react';
import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { host } from '../lib/bridge.ts';
import { isCatchUpShortcut, REFRESH_MS, SEEN_AFTER_MS, throttle, useCatchUp, visibleItems } from '../lib/catch-up.ts';
import { shortcut } from '../lib/shortcuts.ts';
import { agentLabel } from '../lib/format.ts';
import { useStore } from '../lib/store.ts';
import { Modal } from './Modal.tsx';
import { Tooltip } from './Tooltip.tsx';

const agentName = (id: string) => agentLabel(id as AgentId) ?? id;

/** PL-07: the sessions with news. Mounted once with the Sessions workspace, which stays mounted on every page. */
export function CatchUpRoot() {
  useCatchUpWiring();
  useSeenTracker();
  useCatchUpShortcut();
  return <CatchUpDialog />;
}

/** Refetches the list on session events and state changes (throttled) and when the workspace changes. */
function useCatchUpWiring() {
  const workspaceId = useStore((s) => s.workspaceId);
  useEffect(() => {
    void useCatchUp.getState().refresh();
  }, [workspaceId]);
  useEffect(() => {
    const refresh = throttle(() => void useCatchUp.getState().refresh(), REFRESH_MS);
    const offs = [
      host.on('session.event', refresh),
      host.on('session.changed', refresh),
      host.onConnection((up) => {
        if (up) refresh();
      }),
    ];
    return () => {
      refresh.cancel();
      offs.forEach((off) => off());
    };
  }, []);
}

/**
 * The seen rule: a session is seen up to its newest event once it has been the selected session on the Sessions
 * page, with the window focused and visible, for 1.5 seconds; while that stays true, new events are seen as they
 * arrive. Focus is read afresh on every check and the timer restarts on focus, blur and visibility changes,
 * because focus events can arrive late (Wayland) and a minimised or tray-hidden window has no focus.
 */
function useSeenTracker() {
  useEffect(() => {
    let watched: string | null = null;
    let since: number | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let due = 0;
    const current = () => {
      const s = useStore.getState();
      return showsSession(s) ? s.selectedSessionId : null;
    };
    const looking = () => document.hasFocus() && document.visibilityState === 'visible';
    const clear = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };
    const fire = () => {
      timer = null;
      const id = current();
      if (id && id === watched && looking()) void useCatchUp.getState().seen(id);
    };
    const evaluate = () => {
      const id = current();
      if (useCatchUp.getState().watching !== id) useCatchUp.getState().set({ watching: id });
      if (id !== watched || !looking()) {
        clear();
        watched = id;
        since = id && looking() ? Date.now() : null;
      } else if (since === null) since = Date.now();
      if (!watched || since === null) return;
      // At least 300 ms apart, so a streaming turn does not send a call per chunk.
      const at = Math.max(since + SEEN_AFTER_MS, Date.now() + 300);
      if (timer && due <= at) return;
      clear();
      due = at;
      timer = setTimeout(fire, at - Date.now());
    };
    const offStore = useStore.subscribe((s, prev) => {
      if (s.tab !== prev.tab || s.page !== prev.page || s.selectedSessionId !== prev.selectedSessionId) evaluate();
    });
    const offEvents = host.on('session.event', (e) => {
      if (e.sessionId === watched) evaluate();
    });
    window.addEventListener('focus', evaluate);
    window.addEventListener('blur', evaluate);
    document.addEventListener('visibilitychange', evaluate);
    evaluate();
    return () => {
      clear();
      offStore();
      offEvents();
      window.removeEventListener('focus', evaluate);
      window.removeEventListener('blur', evaluate);
      document.removeEventListener('visibilitychange', evaluate);
    };
  }, []);
}

/** Ctrl+Shift+J opens Catch up from any page; a terminal keeps the key for its shell. */
function useCatchUpShortcut() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isCatchUpShortcut(e)) return;
      if (e.target instanceof HTMLElement && e.target.closest('.xterm')) return;
      e.preventDefault();
      void useCatchUp.getState().refresh();
      useCatchUp.getState().set({ open: true });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

/**
 * "Catch up" in the Sessions list header, always shown so the feature is reachable without the shortcut; the count
 * of sessions with news follows the label when there is any.
 */
export function CatchUpButton({ onOpen }: { onOpen: () => void }) {
  const count = useCatchUp((s) => visibleItems(s).length);
  return (
    <Tooltip label="Catch up" description="What moved in each session since you last looked" shortcut={shortcut('catch-up.open').label}>
      <Button
        variant="ghost"
        className="justify-start!"
        onClick={() => {
          onOpen();
          void useCatchUp.getState().refresh();
          useCatchUp.getState().set({ open: true });
        }}
        icon={count ? <BellDot className="size-4 text-accent" aria-hidden="true" /> : <Bell className="size-4" aria-hidden="true" />}
        aria-keyshortcuts={shortcut('catch-up.open').aria}
      >
        Catch up{count ? <span className="font-semibold text-accent-soft">{` ${count}`}</span> : null}
      </Button>
    </Tooltip>
  );
}

/** The ids of sessions with news, for the dot in the Sessions list. */
export function useNewsIds(): ReadonlySet<string> {
  const ids = useCatchUp(useShallow((s) => visibleItems(s).map((i) => i.sessionId)));
  return new Set(ids);
}

/** The violet dot before a session's title. Its text alternative says what it means. */
export function NewsDot() {
  return <Tooltip label="New since you last looked"><span role="img" aria-label="New since you last looked" className="ade-dot mr-2 inline-block size-2 shrink-0 rounded-full bg-accent align-middle" /></Tooltip>;
}

function CatchUpDialog() {
  const open = useCatchUp((s) => s.open);
  const items = useCatchUp(useShallow(visibleItems));
  const listRef = useRef<HTMLDivElement>(null);
  const focusAt = useRef<number | null>(0);
  const close = () => useCatchUp.getState().set({ open: false });

  const sections = () => [...(listRef.current?.querySelectorAll<HTMLElement>('section[data-catch-up]') ?? [])];
  // Puts focus on the section asked for once the list has rendered (on open and after "Mark as seen").
  useEffect(() => {
    if (!open || focusAt.current === null) return;
    const frame = requestAnimationFrame(() => {
      const all = sections();
      const target = all[Math.min(focusAt.current ?? 0, all.length - 1)];
      if (target) {
        target.focus();
        focusAt.current = null;
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [open, items]);
  useEffect(() => {
    if (open) focusAt.current = 0;
  }, [open]);

  const go = (item: CatchUpItem, tab: 'sessions' | 'review') => {
    const s = useStore.getState();
    s.selectSession(item.sessionId);
    s.setTab(tab);
    void useCatchUp.getState().seen(item.sessionId, item.lastSeq);
    close();
  };
  const markSeen = (index: number) => {
    const item = items[index];
    if (!item) return;
    focusAt.current = index;
    void useCatchUp.getState().seen(item.sessionId, item.lastSeq);
  };

  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const all = sections();
    const index = all.findIndex((s) => s.contains(document.activeElement));
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const move = (to: number) => {
      e.preventDefault();
      all[Math.max(0, Math.min(all.length - 1, to))]?.focus();
    };
    if (key === 'ArrowDown' || key === 'j') return move(index + 1);
    if (key === 'ArrowUp' || key === 'k') return move(index < 0 ? 0 : index - 1);
    if (key === 'm' && e.shiftKey) {
      e.preventDefault();
      void useCatchUp.getState().seenAll();
      return;
    }
    const item = index >= 0 ? items[index] : undefined;
    if (!item) return;
    if (key === 'Enter' && e.target === all[index]) {
      e.preventDefault();
      go(item, 'sessions');
    } else if (key === 'r') {
      e.preventDefault();
      go(item, 'review');
    } else if (key === 'm') {
      e.preventDefault();
      markSeen(index);
    }
  };

  const now = new Date();
  return (
    <Modal
      open={open}
      onOpenChange={(o) => useCatchUp.getState().set({ open: o })}
      title="Catch up"
      description={items.length ? `${newsCountText(items.length)}. Up and Down move, Enter opens, R opens in Review, M marks as seen.` : 'Nothing has moved since you last looked.'}
      wide
      footer={
        items.length ? (
          <Button onClick={() => void useCatchUp.getState().seenAll()} aria-keyshortcuts={shortcut('catch-up.seen-all').aria} icon={<CheckCheck className="size-4" aria-hidden="true" />}>
            Mark all as seen
          </Button>
        ) : null
      }
    >
      {items.length === 0 ? (
        <p className="m-0 p-4 text-center text-ink-muted">You are up to date.</p>
      ) : (
        <div ref={listRef} className="flex flex-col gap-3" onKeyDown={onKey}>
          {items.map((item, index) => (
            <section
              key={item.sessionId}
              data-catch-up={item.sessionId}
              tabIndex={0}
              aria-keyshortcuts={shortcut('catch-up.move').aria}
              aria-label={`${item.title}, ${agentName(item.agentId)}, ${STATE_LABELS[item.state]}`}
              className={cx(
                'flex flex-col gap-2 rounded-[var(--radius)] border border-l-[3px] border-line border-l-accent bg-surface-raised/40 p-4',
                'focus-visible:border-accent focus-visible:bg-accent-tint',
              )}
            >
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <h3 className="m-0 flex min-w-0 flex-wrap items-center gap-x-1 text-[13px] font-semibold text-ink">
                  <SessionLabel sessionId={item.sessionId} fallback={item.title} />
                  <span className="font-normal text-ink-muted">
                    {' '}
                    · {agentName(item.agentId)} · {STATE_LABELS[item.state]}
                  </span>
                </h3>
                <span className="text-[12px] text-ink-muted">{sinceText(item.seenAt, now)}</span>
              </div>
              <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-ink">
                {item.lines.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
                {item.more ? <li className="text-ink-muted">and {item.more} more</li> : null}
              </ul>
              {item.agentSaid ? (
                <p className="m-0 flex gap-2 text-ink-muted">
                  <MessageSquare className="mt-0.5 size-4 shrink-0 text-accent-soft" aria-hidden="true" />
                  <span>
                    Agent: <q>{item.agentSaid}</q>
                  </span>
                </p>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <Button size="dense" variant="primary" onClick={() => go(item, 'sessions')} aria-label={`Open ${item.title}`} aria-keyshortcuts={shortcut('catch-up.go').aria}>
                  Open
                </Button>
                <Button size="dense" onClick={() => go(item, 'review')} icon={<GitCompareArrows className="size-4" aria-hidden="true" />} aria-label={`Review ${item.title}`} aria-keyshortcuts={shortcut('catch-up.review').aria}>
                  Review
                </Button>
                <Button size="dense" variant="ghost" onClick={() => markSeen(index)} icon={<Check className="size-4" aria-hidden="true" />} aria-label={`Mark ${item.title} as seen`} aria-keyshortcuts={shortcut('catch-up.seen').aria}>
                  Mark as seen
                </Button>
              </div>
            </section>
          ))}
        </div>
      )}
    </Modal>
  );
}

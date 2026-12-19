import { BellOff, Bell, ExternalLink, Trash2, X } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import type { Notice } from '@ade/contracts';
import { Button, cx, EmptyState } from '@ade/ui';
import { host, main } from '../lib/bridge.ts';
import { ago, NOTICE_SHOW_MS, useNotices } from '../lib/notices.ts';
import { useNotificationsMuted } from '../lib/notifications-mute.ts';
import { openSession } from '../lib/open-session.ts';
import { attempt, useStore } from '../lib/store.ts';
import { DURATION, EASE_OUT } from '../lib/motion.ts';
import { SideFlyout } from './SideFlyout.tsx';
import { AttentionChip } from './attention/AttentionChip.tsx'; // AP-17
import { useAttentionOn } from '../lib/attention.ts'; // AP-17
import { Tooltip } from './Tooltip.tsx';

/**
 * AP-15: notifications in a drawer on the right, like Peek, while desktop notifications are muted. A new one slides
 * it in for 15 seconds (held open while the pointer or focus is in it), each is kept until deleted or for 30 days.
 */
export function NoticeDrawer() {
  const muted = useNotificationsMuted();
  const { open, arrived, fresh, list, setOpen } = useNotices();
  const panel = useRef<HTMLElement>(null);
  // Held open while the pointer or the keyboard focus is in it; it goes once both have left.
  const [pointerIn, setPointerIn] = useState(false);
  const [focusIn, setFocusIn] = useState(false);
  const held = pointerIn || focusIn;
  const reduce = !!useReducedMotion();
  // Unmuted, the desktop shows notifications and the drawer is not used, unless attention windows are on (AP-17):
  // then the held items are delivered here, with one summary on the desktop.
  const attentionOn = useAttentionOn();
  const shown = open && (muted || attentionOn);

  // Slid in by a notification: it goes again after a while, unless the user is in it.
  useEffect(() => {
    if (!shown || !arrived || held) return;
    const timer = setTimeout(() => close(), NOTICE_SHOW_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, arrived, held, fresh.length]);

  // Esc closes it from anywhere in it.
  useEffect(() => {
    if (!shown) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && panel.current?.contains(document.activeElement)) close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown]);

  function close() {
    // What was shown counts as seen.
    if (list.some((n) => !n.seen)) void host.call('notices.seen', { ids: 'all' }).catch(() => undefined);
    setPointerIn(false);
    setFocusIn(false);
    setOpen(false);
  }

  const unseen = list.filter((n) => !n.seen).length;
  return (
    <AnimatePresence>
      {shown ? (
        <SideFlyout key="notices" ref={panel} id="notice-drawer" label="Notifications" beside>
          <div
            className="flex min-h-0 flex-1 flex-col"
            onPointerEnter={() => setPointerIn(true)}
            onPointerLeave={() => setPointerIn(false)}
            onFocus={() => setFocusIn(true)}
            onBlur={(e) => {
              if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setFocusIn(false);
            }}
          >
            <div className="flex items-center gap-2 border-b border-line px-4 py-3">
              <Bell className="size-4 text-accent-soft" aria-hidden="true" />
              <h2 className="m-0 text-[14px] font-semibold">Notifications</h2>
              <span className="text-[12px] text-ink-muted">{unseen ? `${unseen} new` : list.length ? `${list.length} kept` : ''}</span>
              <span className="ml-auto" />
              {list.length ? (
                <Button size="dense" variant="ghost" onClick={() => void attempt(() => host.call('notices.delete', { ids: 'all' }))} icon={<Trash2 className="size-4" aria-hidden="true" />}>
                  Delete all
                </Button>
              ) : null}
              <Tooltip label="Close" shortcut="Esc">
                <Button size="icon" variant="ghost" aria-label="Close notifications" onClick={close}>
                  <X className="size-4" aria-hidden="true" />
                </Button>
              </Tooltip>
            </div>
            <AttentionChip inDrawer /> {/* AP-17 */}
            {/* A slide-in says how long it stays, and that pointing at it keeps it. */}
            {arrived ? (
              <div className="h-0.5 w-full bg-line" aria-hidden="true">
                <motion.div
                  key={`${fresh.length}-${held}`}
                  className="h-full bg-accent"
                  initial={{ width: '100%' }}
                  animate={{ width: held || reduce ? '100%' : '0%' }}
                  transition={{ duration: held || reduce ? 0 : NOTICE_SHOW_MS / 1000, ease: 'linear' }}
                />
              </div>
            ) : null}
            <div className="min-h-0 flex-1 overflow-auto p-3">
              {list.length === 0 ? (
                <EmptyState icon={<Bell className="size-5" aria-hidden="true" />} title="No notifications" body="Notifications ADE gives while desktop notifications are muted show here, and stay for 30 days or until you delete them." />
              ) : (
                <ul aria-label="Notifications" className="m-0 flex list-none flex-col gap-2 p-0">
                  <AnimatePresence initial={false}>
                    {list.map((n) => (
                      <motion.li
                        key={n.id}
                        layout="position"
                        initial={{ opacity: 0, y: reduce ? 0 : -6 }}
                        animate={{ opacity: 1, y: 0, transition: { duration: reduce ? 0 : DURATION.base, ease: EASE_OUT } }}
                        exit={{ opacity: 0, transition: { duration: reduce ? 0 : DURATION.fast, ease: EASE_OUT } }}
                      >
                        <NoticeCard notice={n} isNew={!n.seen || fresh.includes(n.id)} onOpened={close} />
                      </motion.li>
                    ))}
                  </AnimatePresence>
                </ul>
              )}
            </div>
            <p className="m-0 flex items-center gap-2 border-t border-line px-4 py-2 text-[12px] text-ink-muted">
              <BellOff className="size-3.5 shrink-0" aria-hidden="true" />
              Desktop notifications are muted, so new ones show here. Each is kept for 30 days.
            </p>
          </div>
        </SideFlyout>
      ) : null}
    </AnimatePresence>
  );
}

function NoticeCard({ notice: n, isNew, onOpened }: { notice: Notice; isNew: boolean; onOpened: () => void }) {
  const openIt = n.reviewUrl
    ? () => useStore.getState().set({ reviewPullUrl: n.reviewUrl, inboxOpen: false })
    : n.sessionId
      ? () => void openSession(n.sessionId!)
      : null;
  return (
    <article
      aria-label={n.title}
      className={cx('flex flex-col gap-1.5 rounded-[var(--radius-card)] border px-3.5 py-3', isNew ? 'border-accent/60 border-l-[3px] border-l-accent bg-accent-tint' : 'border-line bg-surface-raised/40')}
    >
      <div className="flex items-baseline gap-2">
        {isNew ? <span className="shrink-0 text-[11px] font-semibold tracking-wide text-accent-soft uppercase">New</span> : null}
        <h3 className="m-0 min-w-0 flex-1 text-[14px] leading-5 font-semibold break-words text-ink">{n.title}</h3>
        <Tooltip label={new Date(n.at).toLocaleString()}>
          <time dateTime={n.at} tabIndex={0} className="shrink-0 text-[12px] text-ink-muted">
            {ago(n.at)}
          </time>
        </Tooltip>
      </div>
      {n.body ? <p className="m-0 text-[13px] leading-5 break-words text-ink-muted">{n.body}</p> : null}
      <div className="flex items-center gap-1 pt-0.5">
        {openIt ? (
          <Button
            size="dense"
            onClick={() => {
              openIt();
              onOpened();
            }}
            icon={<ExternalLink className="size-4" aria-hidden="true" />}
          >
            {n.reviewUrl ? 'Review' : 'Open session'}
          </Button>
        ) : null}
        {n.openUrl ? (
          <Button size="dense" variant={openIt ? 'ghost' : 'primary'} onClick={() => void attempt(() => main('main.openExternal', { url: n.openUrl! }))} icon={<ExternalLink className="size-4" aria-hidden="true" />}>
            Open on GitHub
          </Button>
        ) : null}
        <Tooltip label="Delete this notification">
          <Button size="icon" variant="ghost" className="ml-auto" aria-label={`Delete notification: ${n.title}`} onClick={() => void attempt(() => host.call('notices.delete', { ids: [n.id] }))}>
            <Trash2 className="size-4" aria-hidden="true" />
          </Button>
        </Tooltip>
      </div>
    </article>
  );
}

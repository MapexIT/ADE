import type { SentinelActivity, SentinelActivityType } from '@ade/contracts';
import { Button, cx, SectionLabel, Waiting } from '@ade/ui';
import { AlertTriangle, Bell, Eye, GitPullRequestArrow, Hand, MessageSquare, MessagesSquare, X, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { host, main } from '../../lib/bridge.ts';
import { openSession } from '../../lib/open-session.ts';
import { ACTIVITY_TYPES, useSentinel } from '../../lib/sentinel.ts';
import { peek, usePeek } from '../../lib/peek.ts';
import { attempt } from '../../lib/store.ts';
import { SideFlyout } from '../SideFlyout.tsx';

const ICONS: Record<SentinelActivityType, LucideIcon> = { watch: Eye, change: Bell, held: Hand, session: MessagesSquare, comment: MessageSquare, push: GitPullRequestArrow, problem: AlertTriangle };
const LABELS = new Map(ACTIVITY_TYPES.map((t) => [t.type, t.label]));
const PAGE = 100;

const time = (iso: string) => new Date(iso).toLocaleString(undefined, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** CO-17: everything the Sentinel did in the last 30 days, newest first, by type, in the same flyout as Peek. */
export function ActivityPanel({ onClose }: { onClose: () => void }) {
  const watches = useSentinel((s) => s.watches);
  const [types, setTypes] = useState<SentinelActivityType[]>([]);
  const [page, setPage] = useState<{ entries: SentinelActivity[]; more: boolean } | null>(null);
  const request = useRef(0);
  const latestTypes = useRef(types);
  latestTypes.current = types;
  const panel = useRef<HTMLElement>(null);
  const shut = useRef(onClose);
  shut.current = onClose;

  // One flyout at a time: this one closes an open Peek, and Peek closes this one. A pinned Peek stays beside it.
  useEffect(() => {
    const p = usePeek.getState();
    if (p.open && !p.pinned) peek({ type: 'close' });
    panel.current?.focus();
    return usePeek.subscribe((now, before) => {
      if (now.open && !before.open && !now.pinned) shut.current();
    });
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || !panel.current?.contains(document.activeElement)) return;
      e.preventDefault();
      shut.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Every change of the watched items may have added entries. What was paged in below stays.
  useEffect(() => {
    const mine = ++request.current;
    void attempt(() => host.call('sentinel.activity', { types, limit: PAGE })).then((next) => {
      if (!next || mine !== request.current) return;
      setPage((cur) => {
        const last = next.entries.at(-1)?.id;
        const older = cur && last !== undefined ? cur.entries.filter((e) => e.id < last && (!types.length || types.includes(e.type))) : [];
        return older.length ? { entries: [...next.entries, ...older], more: cur!.more } : next;
      });
    });
  }, [types, watches]);

  const older = async () => {
    const before = page?.entries.at(-1)?.id;
    const filter = types;
    const next = before ? await attempt(() => host.call('sentinel.activity', { types, before, limit: PAGE })) : null;
    // Another filter was chosen meanwhile: these are not its entries.
    if (next && filter === latestTypes.current) setPage((cur) => ({ entries: [...(cur?.entries ?? []), ...next.entries.filter((e) => !cur?.entries.some((x) => x.id === e.id))], more: next.more }));
  };
  const toggle = (t: SentinelActivityType) => {
    setPage(null);
    setTypes((cur) => (cur.includes(t) ? cur.filter((x) => x !== t) : [...cur, t]));
  };

  return (
    <SideFlyout ref={panel} id="sentinel-activity" label="Sentinel activity" beside>
      <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
        <SectionLabel>Activity, last 30 days</SectionLabel>
        <Button size="dense" variant="ghost" aria-label="Close the activity" icon={<X className="size-4" aria-hidden="true" />} onClick={onClose}>
          Close
        </Button>
      </div>
      <div role="group" aria-label="Show only" className="flex flex-wrap gap-1.5 border-b border-line px-4 py-3">
        {ACTIVITY_TYPES.map(({ type, label }) => {
          const on = types.includes(type);
          const Icon = ICONS[type];
          return (
            <button
              key={type}
              type="button"
              aria-pressed={on}
              onClick={() => toggle(type)}
              className={cx(
                'inline-flex min-h-8 items-center gap-1.5 rounded-full border px-2.5 text-[12px] transition-colors duration-[var(--motion)]',
                on ? 'border-accent bg-accent-tint font-semibold text-ink' : 'border-line text-ink-muted hover:border-line-strong hover:text-ink',
              )}
            >
              <Icon className="size-3.5" aria-hidden="true" />
              {label}
            </button>
          );
        })}
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {!page ? <Waiting className="p-4">Reading the activity</Waiting> : null}
        {page && !page.entries.length ? <p className="m-0 p-4 text-ink-muted">{types.length ? 'Nothing of this type in the last 30 days.' : 'Nothing yet. What the Sentinel does appears here.'}</p> : null}
        <ol className="m-0 flex list-none flex-col p-0">
          {page?.entries.map((e) => {
            const Icon = ICONS[e.type];
            return (
              <li key={e.id} data-activity={e.type} className="flex gap-3 border-b border-line/60 px-4 py-3">
                <Icon className={cx('mt-0.5 size-4 shrink-0', e.type === 'problem' || e.type === 'held' ? 'text-attention' : 'text-accent-soft')} aria-hidden="true" />
                <div className="flex min-w-0 flex-col gap-1">
                  <span className="text-[12px] text-ink-muted">
                    {LABELS.get(e.type)} · <time dateTime={e.at}>{time(e.at)}</time>
                  </span>
                  <span className="[overflow-wrap:anywhere]">{e.message}</span>
                  <span className="flex flex-wrap gap-x-3">
                    {e.url ? (
                      <button type="button" className="min-h-7 text-[12px] text-accent-soft hover:underline" onClick={() => void attempt(() => main('main.openExternal', { url: e.url! }))}>
                        Open on the web
                      </button>
                    ) : null}
                    {e.sessionId ? (
                      <button type="button" className="min-h-7 text-[12px] text-accent-soft hover:underline" onClick={() => void openSession(e.sessionId!)}>
                        Open session
                      </button>
                    ) : null}
                  </span>
                </div>
              </li>
            );
          })}
        </ol>
        {page?.more ? (
          <div className="p-4">
            <Button size="dense" className="w-full" onClick={() => void older()}>
              Show older
            </Button>
          </div>
        ) : null}
      </div>
      <p className="m-0 border-t border-line px-4 py-2 text-[12px] text-ink-muted">Esc closes</p>
    </SideFlyout>
  );
}

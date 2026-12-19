import { Check, ChevronLeft, ChevronRight, Footprints, ShieldAlert, SkipForward, Undo2 } from 'lucide-react';
import { Badge, Button, cx, SectionLabel, Waiting } from '@ade/ui';
import type { Session, TourItem, TourStop, TourView } from '@ade/contracts';
import { nextOpenStop, SKIM_WORDS, STOP_STATE_WORDS, stepStop, tourGroupTitle, tourProgressLabel } from '@ade/session-core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { host } from '../lib/bridge.ts';
import { attempt, useStore } from '../lib/store.ts';
import { excerpt } from '../lib/trace.ts';

/**
 * RV-27: the session's review tour. Reloads whenever `refreshKey` changes (pass the changes list, so it follows that
 * list's debounce). A response is dropped when a newer request or a `setView` call came after it.
 */
export function useTour(sessionId: string | null, refreshKey: unknown, enabled: boolean) {
  const [loaded, setLoaded] = useState<{ sessionId: string; view: TourView } | null>(null);
  const [failed, setFailed] = useState(false);
  const generation = useRef(0);
  const setView = useCallback(
    (v: TourView) => {
      generation.current++;
      if (sessionId) setLoaded({ sessionId, view: v });
    },
    [sessionId],
  );
  const state = useStore((s) => (sessionId ? s.sessions[sessionId]?.state : undefined));
  const ended = state === 'landed' || state === 'discarded';
  useEffect(() => {
    const mine = ++generation.current;
    setFailed(false);
    if (!sessionId || ended || !enabled) return;
    host.call('tour.get', { sessionId }).then(
      (v) => mine === generation.current && setLoaded({ sessionId, view: v }),
      () => mine === generation.current && setFailed(true),
    );
  }, [sessionId, ended, enabled, refreshKey]);
  return { view: !ended && loaded?.sessionId === sessionId ? loaded.view : null, setView, failed };
}

/** A stop's state in words, with a mark that never relies on colour alone. */
export function StopStateBadge({ state }: { state: TourStop['state'] }) {
  return (
    <Badge tone={state === 'reviewed' ? 'accent' : 'neutral'} className={cx(state === 'changed' && 'border-dashed')}>
      {state === 'reviewed' ? <Check aria-hidden="true" className="size-3.5" /> : null}
      {STOP_STATE_WORDS[state]}
    </Badge>
  );
}

const stopTitle = (s: TourStop) => (s.kind === 'skim' ? `Skim · ${s.items.length} file${s.items.length === 1 ? '' : 's'}` : s.items[0]!.path);

/** RV-27: the tour's stops in the changed-files rail, grouped by prompt; picking one opens it. */
export function TourList({ view, failed, current, onPick }: { view: TourView | null; failed: boolean; current: number; onPick: (index: number) => void }) {
  if (failed) return <p className="m-0 text-ink-muted">The tour could not be built.</p>;
  if (!view) return <Waiting>Building the tour…</Waiting>;
  if (!view.stops.length) return <p className="m-0 text-ink-muted">No changes in this session yet.</p>;
  let index = 0;
  return (
    <nav aria-label="Review tour" className="flex flex-col gap-2">
      <span data-testid="tour-progress" className="text-[12px] text-ink-muted">
        {tourProgressLabel(view, null)}
      </span>
      {view.notes.map((n) => (
        <p key={n} className="m-0 text-[12px] text-ink-muted">
          {n}
        </p>
      ))}
      {view.groups.map((g) => {
        const stops = view.stops.map((s, i) => [s, i] as const).filter(([s]) => s.group === g.key);
        const title = tourGroupTitle(g);
        return (
          <section key={g.key} aria-label={title} className="flex flex-col gap-1.5 rounded-[var(--radius)] border border-line p-2.5">
            <h3 className="m-0 text-[13px] font-semibold">{title}</h3>
            {g.prompt ? <p className="m-0 line-clamp-3 text-[12px] break-words text-ink-muted">{excerpt(g.prompt, 200).text}</p> : null}
            <ol className="m-0 flex list-none flex-col gap-0.5 p-0">
              {stops.map(([s, i]) => {
                index++;
                return (
                  <li key={s.key}>
                    <button
                      type="button"
                      aria-current={i === current ? 'step' : undefined}
                      onClick={() => onPick(i)}
                      className={cx(
                        'flex min-h-9 w-full flex-wrap items-center gap-1.5 rounded-[var(--radius-small)] border px-1.5 py-1 text-left text-[12px] hover:bg-surface-raised',
                        i === current ? 'border-accent bg-accent-tint' : 'border-transparent',
                      )}
                    >
                      <span className="w-6 shrink-0 text-ink-muted">{index}.</span>
                      {s.role === 'sensitive' ? <ShieldAlert aria-label="Sensitive" className="size-3.5 text-accent-soft" /> : null}
                      <span className="min-w-0 flex-1 font-mono break-all">{stopTitle(s)}</span>
                      {s.state !== 'unreviewed' ? <StopStateBadge state={s.state} /> : null}
                    </button>
                  </li>
                );
              })}
            </ol>
          </section>
        );
      })}
    </nav>
  );
}

function ItemLine({ item, onOpen }: { item: TourItem; onOpen: (item: TourItem) => void }) {
  return (
    <li>
      <button type="button" onClick={() => onOpen(item)} className="flex min-h-9 w-full flex-wrap items-center gap-2 rounded-[var(--radius-small)] px-1.5 text-left text-[12px] hover:bg-surface-raised">
        <span className="min-w-0 flex-1 font-mono break-all">
          {item.oldPath ? `${item.oldPath} → ` : ''}
          {item.path}
        </span>
        {item.reason ? <Badge>{SKIM_WORDS[item.reason]}</Badge> : null}
        <span className="text-accent-soft">+{item.additions}</span>
        <span className="text-danger">-{item.deletions}</span>
      </button>
    </li>
  );
}

/**
 * RV-27: the open stop above the diff: why it is here, its evidence in words, and Previous, Mark and Next as buttons
 * (no new key). Marking records a `tour.reviewed` event; nothing else changes.
 */
export function TourStopCard({
  session,
  view,
  index,
  onIndex,
  onView,
  onOpen,
}: {
  session: Session;
  view: TourView;
  index: number;
  onIndex: (index: number) => void;
  onView: (v: TourView) => void;
  onOpen: (item: TourItem) => void;
}) {
  const stop = view.stops[index];
  const [busy, setBusy] = useState(false);
  if (!stop) return null;
  const group = view.groups.find((g) => g.key === stop.group);
  const reviewed = stop.state === 'reviewed';
  const ended = session.state === 'landed' || session.state === 'discarded';
  const states = view.stops.map((s) => s.state);
  const prev = stepStop(view.stops.length, index, -1);
  const next = stepStop(view.stops.length, index, 1);

  const mark = async () => {
    setBusy(true);
    const v = await attempt(() => host.call('tour.mark', { sessionId: session.id, keys: [stop.key], on: !reviewed }));
    setBusy(false);
    if (!v) return;
    onView(v);
    if (reviewed) return;
    const at = v.stops.findIndex((s) => s.key === stop.key);
    const to = nextOpenStop(
      v.stops.map((s) => s.state),
      at < 0 ? index : at,
    );
    if (to === null) useStore.getState().toast('Every stop of the tour is reviewed.');
    else onIndex(to);
  };

  return (
    <section aria-label={`Tour stop ${index + 1}`} data-testid="tour-stop" className="flex flex-col gap-2 rounded-[var(--radius)] border border-accent bg-surface p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Footprints aria-hidden="true" className="size-4 text-accent-soft" />
        <h2 className="m-0 text-[13px] font-semibold">
          {tourProgressLabel(view, index)}
          {group ? ` · ${tourGroupTitle(group)}` : ''}
        </h2>
        <StopStateBadge state={stop.state} />
        <div className="ml-auto flex flex-wrap gap-1.5">
          <Button size="dense" icon={<ChevronLeft aria-hidden="true" className="size-4" />} disabled={prev === null} onClick={() => prev !== null && onIndex(prev)}>
            Previous
          </Button>
          <Button
            size="dense"
            variant={reviewed ? 'secondary' : 'primary'}
            busy={busy}
            disabled={busy || ended}
            icon={reviewed ? <Undo2 aria-hidden="true" className="size-4" /> : <Check aria-hidden="true" className="size-4" />}
            onClick={() => void mark()}
          >
            {reviewed ? 'Mark stop as not reviewed' : 'Mark stop as reviewed'}
          </Button>
          <Button size="dense" icon={<ChevronRight aria-hidden="true" className="size-4" />} disabled={next === null} onClick={() => next !== null && onIndex(next)}>
            Next
          </Button>
          <Button
            size="dense"
            variant="ghost"
            icon={<SkipForward aria-hidden="true" className="size-4" />}
            onClick={() => {
              const to = nextOpenStop(states, index);
              if (to === null || to === index) useStore.getState().toast('Every other stop of the tour is reviewed.');
              else onIndex(to);
            }}
          >
            Next not reviewed
          </Button>
        </div>
      </div>
      {stop.state === 'changed' ? <p className="m-0 text-[13px]">Changed since you reviewed: a later turn changed these lines. Look again, then mark the stop.</p> : null}
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
        {stop.items.map((item) => (
          <ItemLine key={item.path} item={item} onOpen={onOpen} />
        ))}
      </ul>
      <div className="flex flex-wrap gap-1.5 text-[12px]">
        {stop.role === 'test' ? <Badge>{stop.testOf ? `Tests ${stop.testOf}` : 'Test file'}</Badge> : null}
        {stop.turns.length > 1 ? <Badge tone="accent">Edited in turns {stop.turns.map((t) => t + 1).join(', ')}</Badge> : null}
        {stop.unreported ? <Badge>Some lines not reported as an edit</Badge> : null}
        {stop.imports.length ? <Badge>Uses {stop.imports.join(', ')}, shown earlier</Badge> : null}
      </div>
      {stop.sensitive.length ? (
        <section aria-label="Sensitive changes in this stop" className="flex flex-col gap-1">
          <SectionLabel>Sensitive, so it comes first</SectionLabel>
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-[13px]">
            {stop.sensitive.map((f, i) => (
              <li key={i} className="flex items-start gap-1.5">
                <ShieldAlert aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-accent-soft" />
                <span>
                  <span className="font-semibold">{f.weight === 'close' ? 'Look closely' : 'Worth a look'}:</span> {f.title}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[13px]">
        <dt className="font-semibold">Approval</dt>
        <dd className="m-0" data-testid="tour-approval">
          {stop.evidence.approval}
        </dd>
        {stop.evidence.checks.length ? (
          <>
            <dt className="font-semibold">Checks</dt>
            <dd className="m-0" data-testid="tour-checks">
              {stop.evidence.checks.map((c) => (
                <span key={c} className="block">
                  {c}
                </span>
              ))}
            </dd>
          </>
        ) : null}
        <dt className="font-semibold">Coverage</dt>
        <dd className="m-0" data-testid="tour-coverage">
          {stop.evidence.coverage}
        </dd>
      </dl>
    </section>
  );
}

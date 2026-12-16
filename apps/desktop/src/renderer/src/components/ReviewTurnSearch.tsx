import { ChevronRight, GitCompareArrows, GitFork, Play, RotateCcw, Search, SendHorizontal, Undo2, X } from 'lucide-react';
import { Button, cx, Spinner } from '@ade/ui';
import type { Session, TurnCard, TurnSearchSettings, TurnSearchView } from '@ade/contracts';
import { couldNotRunLine, estimateLine, failureWords, givenTitle, isLive, runningLine, turnResultLines, type ResultLine } from '@ade/session-core';
import { useEffect, useMemo, useState } from 'react';
import { host } from '../lib/bridge.ts';
import { fillComposer } from '../lib/baseline.ts';
import { attempt, useStore } from '../lib/store.ts';
import { notFollowedLine, panelMode, probeMap, stoppedLine, stripModel, useTurnFocusStore, useTurnSearch, type Square } from '../lib/turn-search.ts';
import { Tooltip } from './Tooltip.tsx';

/** RV-21 Find the turn, under one failed check in Review's Checks section. The words carry every state. */

const ICON = 'size-4 shrink-0 text-accent-soft';

export function FindTheTurn({ session, configId }: { session: Session; configId: string }) {
  const [view, setView, reload] = useTurnSearch(session.id, configId);
  const [estimating, setEstimating] = useState(false);
  const [working, setWorking] = useState(false);
  const mode = panelMode(view, estimating);
  if (!view || mode === 'hidden') return null;

  const act = async (work: () => Promise<TurnSearchView | { ok: true } | null | undefined>) => {
    setWorking(true);
    const r = await attempt(work);
    setWorking(false);
    if (r && 'state' in r) setView(r);
    else reload();
  };
  const estimate = () => void act(() => host.call('turnSearch.estimate', { sessionId: session.id, configId })).then(() => setEstimating(true));
  const start = () => {
    setEstimating(false);
    void act(() => host.call('turnSearch.start', { sessionId: session.id, configId }));
  };
  const cancel = () => void act(() => host.call('turnSearch.cancel', { sessionId: session.id, configId }));

  if (mode === 'unsupported') {
    return (
      <div className="flex items-center gap-2 pl-1 text-[12px] text-ink-muted">
        <Search className="size-4 shrink-0" aria-hidden="true" />
        <span>{view.note}</span>
      </div>
    );
  }

  if (mode === 'offer' || mode === 'stale') {
    return (
      <div className="flex flex-wrap items-center gap-2 pl-1">
        {mode === 'stale' ? <span className="text-[12px] text-ink-muted">{view.note}</span> : null}
        <Button size="dense" variant="ghost" icon={<Search className="size-4" aria-hidden="true" />} busy={working} disabled={view.readOnly || working} onClick={estimate}>
          {mode === 'stale' ? 'Search again' : 'Find the turn'}
        </Button>
      </div>
    );
  }

  if (mode === 'estimate') {
    return (
      <div className="ade-pane-in flex flex-col gap-2 rounded-[var(--radius)] border border-dashed border-line p-2.5" role="group" aria-label="Find the turn">
        <span className="flex items-start gap-2 text-ink">
          <Search className={cx(ICON, 'mt-0.5')} aria-hidden="true" />
          {estimateLine(view)}
        </span>
        <TwiceSetting workspaceId={session.workspaceId} onChange={reload} />
        <div className="flex flex-wrap gap-2">
          <Button size="dense" icon={<Play className="size-4" aria-hidden="true" />} disabled={view.readOnly || working} onClick={start}>
            Start
          </Button>
          <Button size="dense" variant="ghost" icon={<X className="size-4" aria-hidden="true" />} onClick={() => setEstimating(false)}>
            Cancel
          </Button>
        </div>
      </div>
    );
  }

  if (mode === 'queued' || mode === 'running') {
    return (
      <div className="flex flex-col gap-2 pl-1">
        <div className="flex flex-wrap items-center gap-2">
          <Spinner className="text-accent-soft" />
          <span className="text-ink" role="status" aria-live="polite">
            {mode === 'queued' ? 'Queued: another search in this repository runs first' : runningLine(view)}
          </span>
          <Button size="dense" variant="ghost" icon={<X className="size-4" aria-hidden="true" />} busy={working} onClick={cancel}>
            Cancel
          </Button>
        </div>
        <Strip squares={stripModel(view)} />
      </div>
    );
  }

  return <Result session={session} configId={configId} view={view} stopped={mode === 'stopped'} working={working} onContinue={start} />;
}

function Strip({ squares }: { squares: Square[] }) {
  return (
    <ul className="m-0 flex list-none flex-wrap items-start gap-1.5 p-0" aria-label="Points searched">
      {squares.map((s) => (
        <li key={s.index} className="flex flex-col items-center gap-1">
          <Tooltip label={s.label}>
            <span
              role="img"
              aria-label={s.label}
              className={cx(
                'block size-3.5 rounded-[var(--radius-small)] border transition-[background-color,border-color] duration-150 ease-out motion-reduce:transition-none',
                s.state === 'not-run' && 'border-line-strong bg-transparent',
                s.state === 'passes' && 'border-ink bg-ink',
                s.state === 'fails' && 'border-ink bg-ink',
                s.state === 'could-not-run' && 'border-dotted border-ink-muted bg-transparent',
                s.culprit && 'ring-2 ring-accent ring-offset-2 ring-offset-surface',
              )}
              style={s.state === 'fails' ? { backgroundImage: 'repeating-linear-gradient(135deg, rgb(0 0 0 / 0.7) 0 2px, transparent 2px 4px)' } : undefined}
            />
          </Tooltip>
          {s.culprit ? <span className="text-[11px] whitespace-nowrap text-accent-soft">{s.culprit}</span> : null}
        </li>
      ))}
    </ul>
  );
}

function Result({ session, configId, view, stopped, working, onContinue }: { session: Session; configId: string; view: TurnSearchView; stopped: boolean; working: boolean; onContinue: () => void }) {
  const probes = useMemo(() => probeMap(view), [view]);
  const lines = useMemo(() => turnResultLines(view.points, probes, view.placements, view.turnCount), [view, probes]);
  const [open, setOpen] = useState<number | null>(null);
  const failed = view.probes.filter((p) => p.status === 'could-not-run');
  return (
    <div className="flex flex-col gap-2 pl-1" role="group" aria-label="Find the turn result">
      {view.note ? (
        <span className="flex items-center gap-2 text-ink">
          <Search className={ICON} aria-hidden="true" />
          {view.note}
        </span>
      ) : null}
      {view.points.length ? <Strip squares={stripModel(view)} /> : null}
      {stopped ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-ink-muted">{stoppedLine(view)}</span>
          <Button size="dense" icon={<RotateCcw className="size-4" aria-hidden="true" />} busy={working} disabled={view.readOnly || working} onClick={onContinue}>
            Continue
          </Button>
        </div>
      ) : null}
      <ul className="m-0 flex list-none flex-col gap-1 p-0" aria-label="Where each failure began">
        {lines.map((line, i) => (
          <ResultRow key={`${line.kind}-${line.pointIndex ?? i}-${line.placements.join(',')}`} session={session} configId={configId} view={view} line={line} open={open === i} onToggle={() => setOpen(open === i ? null : i)} />
        ))}
      </ul>
      {notFollowedLine(view.notFollowed) ? <span className="text-[12px] text-ink-muted">{notFollowedLine(view.notFollowed)}</span> : null}
      {failed.map((p) => {
        const point = view.points[p.pointIndex];
        return point ? (
          <span key={p.pointIndex} className="text-[12px] text-ink-muted">
            {couldNotRunLine(point, p.reason)}
          </span>
        ) : null;
      })}
    </div>
  );
}

function ResultRow({ session, configId, view, line, open, onToggle }: { session: Session; configId: string; view: TurnSearchView; line: ResultLine; open: boolean; onToggle: () => void }) {
  const placed = line.kind === 'turn' || line.kind === 'user-edit';
  const targets = line.placements.map((i) => view.placements[i]!.target);
  return (
    <li className="flex flex-col gap-1">
      <button type="button" aria-expanded={open} onClick={onToggle} className="flex items-center gap-1.5 text-left font-semibold text-ink underline-offset-2 hover:underline">
        <ChevronRight className={cx('size-4 shrink-0 text-accent-soft transition-transform duration-150 ease-out motion-reduce:transition-none', open && 'rotate-90')} aria-hidden="true" />
        {line.text}
      </button>
      {open ? (
        <div className="ade-pane-in flex flex-col gap-2 pl-6">
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0" aria-label="Failures">
            {targets.map((t, i) => (
              <li key={`${t?.fingerprint ?? 'exit'}-${i}`} className="font-mono text-[12px] break-all text-ink-muted">
                {failureWords(t)}
              </li>
            ))}
          </ul>
          {placed ? <TurnCardView session={session} configId={configId} placement={line.placements[0]!} /> : null}
        </div>
      ) : null}
    </li>
  );
}

function TurnCardView({ session, configId, placement }: { session: Session; configId: string; placement: number }) {
  const [card, setCard] = useState<TurnCard | null>(null);
  const set = useStore((s) => s.set);
  const ask = useStore((s) => s.ask);
  const toast = useStore((s) => s.toast);
  const focus = useTurnFocusStore((s) => s.focus);
  useEffect(() => {
    let live = true;
    void attempt(() => host.call('turnSearch.card', { sessionId: session.id, configId, placement })).then((c) => live && setCard(c ?? null));
    return () => {
      live = false;
    };
  }, [session.id, configId, placement]);
  if (!card) return null;
  const turn = card.turnIndex + 1;
  const busy = isLive(session.state);
  const files = card.namedFiles.length ? card.namedFiles : card.otherFiles;
  return (
    <div className="ade-pane-in flex flex-col gap-2 rounded-[var(--radius)] border border-line bg-surface-sunken/40 p-2.5" role="region" aria-label={card.kind === 'turn' ? `Turn ${turn}` : `Your edit before turn ${turn}`}>
      {card.kind === 'turn' ? (
        <>
          <div className="flex flex-col gap-0.5">
            <span className="text-[12px] font-semibold text-ink">Turn {turn} was asked</span>
            <span className="break-words whitespace-pre-wrap text-ink">{card.prompt || 'No prompt was recorded.'}</span>
          </div>
          <div className="flex flex-col gap-0.5">
            <span className="text-[12px] font-semibold text-ink">The agent said at the end</span>
            <span className="break-words whitespace-pre-wrap text-ink">{card.closing || 'The agent said nothing at the end of this turn.'}</span>
          </div>
        </>
      ) : (
        <span className="text-ink">You changed these files yourself between turn {turn - 1} and turn {turn}.</span>
      )}
      <div className="flex flex-col gap-0.5">
        <span className="text-[12px] font-semibold text-ink">
          {card.namedFiles.length
            ? `Files ${card.kind === 'turn' ? 'this turn' : 'your edit'} changed that the failure names`
            : `${card.kind === 'turn' ? 'This turn' : 'Your edit'} changed ${card.otherFiles.length === 1 ? '1 file' : `${card.otherFiles.length} files`}; none is named by the failure`}
        </span>
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
          {files.map((f) => (
            <li key={f} className="font-mono text-[12px] break-all text-ink-muted">
              {f}
            </li>
          ))}
        </ul>
      </div>
      <div className="flex flex-wrap gap-2">
        {card.kind === 'turn' ? (
          <Button size="dense" icon={<GitCompareArrows className="size-4" aria-hidden="true" />} onClick={() => focus(session.id, card.turnIndex)}>
            Open the turn&apos;s changes
          </Button>
        ) : null}
        <Button size="dense" icon={<GitFork className="size-4" aria-hidden="true" />} onClick={() => set({ newSession: { title: `Fork of ${givenTitle(session)}`, baseRef: card.previousCommit } })}>
          Fork from before it
        </Button>
        {card.canUndo ? (
          <Tooltip label={busy ? 'Wait for the turn to finish first.' : undefined}><Button
            size="dense"
            icon={<Undo2 className="size-4" aria-hidden="true" />}
            disabled={busy || !session.worktreePath}
            onClick={() =>
              ask({
                title: `Undo to before turn ${turn}?`,
                body: `The worktree goes back to how it was before turn ${turn}. Every change from that turn and later turns is lost, including files they created.`,
                confirmLabel: 'Undo turn',
                danger: true,
                onConfirm: () => void attempt(() => host.call('sessions.undoTurn', { sessionId: session.id, turnIndex: card.turnIndex })),
              })
            }
          >
            Undo to before it
          </Button></Tooltip>
        ) : null}
        <Button
          size="dense"
          variant="primary"
          icon={<SendHorizontal className="size-4" aria-hidden="true" />}
          onClick={() =>
            void attempt(() => host.call('turnSearch.prompt', { sessionId: session.id, configId, placement })).then((r) => {
              if (!r) return;
              if (r.text) fillComposer(session.id, r.text);
              else toast('There is nothing to tell the agent.');
            })
          }
        >
          Tell the agent
        </Button>
      </div>
    </div>
  );
}

/** Per workspace, beside Start: two runs at every point, so a flaky check reads "Not steady". */
function TwiceSetting({ workspaceId, onChange }: { workspaceId: string; onChange: () => void }) {
  const [settings, setSettings] = useState<TurnSearchSettings>({ twice: false });
  useEffect(() => {
    let live = true;
    void host
      .call('turnSearch.settings.get', { workspaceId })
      .then((s) => live && setSettings(s))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [workspaceId]);
  return (
    <label className="flex min-h-9 items-center gap-2 text-ink">
      <input
        type="checkbox"
        checked={settings.twice}
        onChange={(e) => {
          const next = { twice: e.target.checked };
          setSettings(next);
          void attempt(() => host.call('turnSearch.settings.set', { workspaceId, settings: next })).then(onChange);
        }}
        className="size-4 accent-[var(--accent)]"
      />
      Run each point twice (for a check that is not steady; doubles the time)
    </label>
  );
}

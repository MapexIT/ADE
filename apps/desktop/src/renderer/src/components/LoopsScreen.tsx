import type { LoopRun } from '@ade/contracts';
import { countedRounds, LOOP_STATUS_WORDS, loopSentence } from '@ade/session-core';
import { Button, Card, cx, EmptyState, PageHeader, Skeleton } from '@ade/ui';
import { Copy, FolderTree, MessageCircleQuestion, GitPullRequestArrow, Plus, Repeat2, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { host } from '../lib/bridge.ts';
import { agentLabel } from '../lib/format.ts';
import { useLoopDrafts, withRecipe } from '../lib/loop-draft.ts';
import { clisOf } from '../lib/loop-recipes.ts';
import { useLoops } from '../lib/loop-runs.ts';
import { attempt, currentWorkspace, useStore } from '../lib/store.ts';
import { PausedPanel, RunningControls, SteerField, askToStop } from './loops/LoopControls.tsx';
import { LoopLedger, openSession } from './loops/LoopLedger.tsx';
import { LoopMeters } from './loops/LoopMeters.tsx';
import { LoopNotes } from './loops/LoopNotes.tsx';
import { LiveRing, MiniRing } from './loops/LoopRing.tsx';
import { LoopTrend } from './loops/LoopTrend.tsx';
import { LoopBuilder } from './loops/LoopBuilder.tsx';
import { useBox } from './loops/LoopStage.tsx';
import { RING, ringScale } from '../lib/loop-ring.ts';
import { OpenRepositoryButton } from './OpenRepositoryButton.tsx';
import { useRunClock } from './workflows/RunProgress.tsx';

const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/**
 * PL-22 Loops: rounds of agents and checks that repeat until the goal shows. The loops on the left, the chosen one in
 * the middle (where it is, its limits, every round and why), and what it learned on the right.
 */
export function LoopsScreen() {
  const workspace = useStore(currentWorkspace);
  const workspaceId = workspace?.id ?? null;
  const runs = useLoops(workspaceId);
  const focus = useStore((s) => s.focusLoopId);
  const [selected, setSelected] = useState<string | null>(null);
  const [making, setMaking] = useState(false);

  useEffect(() => {
    if (!focus) return;
    setSelected(focus);
    setMaking(false);
    useStore.getState().set({ focusLoopId: null });
  }, [focus]);
  const run = useMemo(() => runs?.find((r) => r.id === selected) ?? runs?.[0] ?? null, [runs, selected]);

  // The loop shown stays shown when another one moves up the list.
  useEffect(() => {
    if (run && run.id !== selected) setSelected(run.id);
  }, [run, selected]);

  if (!workspaceId)
    return (
      <main aria-label="Loops" className="h-full bg-bg">
        <EmptyState icon={<FolderTree className="size-5" aria-hidden="true" />} title="No repository open" body="Open a repository to run a loop in it." action={<OpenRepositoryButton />} />
      </main>
    );

  return (
    <main aria-label="Loops" className="flex h-full min-h-0 flex-col bg-bg">
      <PageHeader
        title="Loops"
        icon={<Repeat2 className="size-5" />}
        description="Rounds of agents and checks that repeat until the goal shows, with any CLI in each step"
        actions={
          <Button size="dense" variant="primary" icon={<Plus className="size-4" aria-hidden="true" />} aria-pressed={making} onClick={() => setMaking(true)}>
            New loop
          </Button>
        }
      />
      {!runs ? (
        <div className="p-4">
          <Skeleton label="Loading loops" lines={4} />
        </div>
      ) : making || !run ? (
        <LoopBuilder
          key={workspaceId}
          workspaceId={workspaceId}
          onBack={run ? () => setMaking(false) : null}
          onStarted={(r) => {
            setSelected(r.id);
            setMaking(false);
          }}
        />
      ) : (
        <div className="flex min-h-0 flex-1">
          <nav aria-label="Your loops" className="flex w-(--rail) shrink-0 flex-col border-r border-line bg-surface">
            <ul className="m-0 flex min-h-0 flex-1 list-none flex-col gap-1 overflow-y-auto p-4">
              {runs.map((r) => (
                <li key={r.id}>
                  <button
                    type="button"
                    aria-current={r.id === run.id ? 'true' : undefined}
                    onClick={() => setSelected(r.id)}
                    className={cx(
                      'flex w-full items-center gap-2.5 rounded-[var(--radius-small)] px-2 py-1.5 text-left transition-colors duration-[var(--motion-fast)] ease-[var(--ease)] hover:bg-surface-raised',
                      r.id === run.id && 'bg-accent-tint shadow-[inset_0_0_0_1px_rgb(139_92_246/0.55)]',
                    )}
                  >
                    <MiniRing steps={r.recipe.steps.length} live={r.status === 'running'} lit={r.status === 'done' ? 1 : countedRounds(r) / r.recipe.stop.rounds} />
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="max-w-full truncate font-semibold text-ink">{r.recipe.name}</span>
                    <span className={cx('text-[12px]', r.status === 'paused' ? 'font-semibold text-attention' : 'text-ink-muted')}>
                      {LOOP_STATUS_WORDS[r.status]} · {countedRounds(r)} {countedRounds(r) === 1 ? 'round' : 'rounds'} · {when(r.createdAt)}
                    </span>
                    <span className="max-w-full truncate text-[12px] text-ink-muted">{clisOf(r.recipe).map(agentLabel).join(', ')}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </nav>
          <LoopView key={run.id} run={run} onAgain={() => {
              useLoopDrafts.getState().change(workspaceId, withRecipe(run.recipe, 'custom'));
              setMaking(true);
            }} />
        </div>
      )}
    </main>
  );
}

/** The least a column of meters beside the ring needs, with its gap. */
const METERS = 130;
const BESIDE = 740;

/** The ring in the middle and its limits on both sides; under it where there is no room. */
function RunStage({ run, waiting, now, children }: { run: LoopRun; waiting: boolean; now: number; children: ReactNode }) {
  const [ref, box] = useBox<HTMLDivElement>();
  const beside = box.w >= BESIDE;
  return (
    <div className="ade-loop-stage shrink-0 rounded-[var(--radius-card)] border border-line p-4">
      <div ref={ref} className={cx('grid gap-x-6 gap-y-4', beside ? 'items-center grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]' : 'items-start grid-cols-2')}>
        <div className={cx('flex', beside && 'justify-end')}>
          <div className={cx('w-full', beside && 'max-w-72')}>
            <LoopMeters run={run} now={now} half="pace" mirrored={beside} />
          </div>
        </div>
        <div className={cx('flex justify-center', !beside && 'order-first col-span-2')}>
          <LiveRing scale={ringScale(beside ? box.w - 2 * METERS - 48 : Math.min(box.w, RING.w), box.window * 0.6)} run={run} waiting={waiting} now={now} onOpen={(id) => openSession(id)} />
        </div>
        <div className={cx('w-full', beside && 'max-w-72')}>
          <LoopMeters run={run} now={now} half="use" />
        </div>
      </div>
      {children}
    </div>
  );
}

function LoopView({ run, onAgain }: { run: LoopRun; onAgain: () => void }) {
  const now = useRunClock(run.status === 'running');
  const ended = run.status === 'done' || run.status === 'stopped';
  const kept = useStore((s) => (run.keptSessionId ? s.sessions[run.keptSessionId] : undefined));
  const [steer, setSteer] = useState(run.steer ?? '');
  // An agent that asks for a permission waits for the user, however busy the loop looks.
  const step = run.status === 'running' ? run.rounds.at(-1)?.steps.find((s) => s.status === 'running') : undefined;
  const waiting = useStore((s) => (step?.sessionId ? s.sessions[step.sessionId]?.state === 'waiting-on-user' : false));
  const checkFiles = [...new Set(run.rounds.filter((r) => !r.dropped && r.outcome !== 'reverted').flatMap((r) => r.checkFiles))];
  // A button that did its work is gone, and the keyboard would be nowhere.
  const heading = useRef<HTMLHeadingElement>(null);
  const place = `${run.status} ${run.headCommit} ${run.reason?.text ?? ''}`;
  const seen = useRef(place);
  useEffect(() => {
    if (seen.current !== place && document.activeElement === document.body) heading.current?.focus();
    seen.current = place;
  }, [place]);
  const goBack = (n: number) => void attempt(() => host.call('loops.goBack', { runId: run.id, round: n }));
  const remove = () =>
    useStore.getState().set({
      confirm: {
        title: `Delete "${run.recipe.name}"?`,
        body: 'Its rounds, their snapshots and the notes that are not lessons are deleted. The session with its result stays.',
        confirmLabel: 'Delete the loop',
        danger: true,
        onConfirm: () => void attempt(() => host.call('loops.delete', { runId: run.id })),
      },
    });
  return (
    <div className="flex min-h-0 min-w-0 flex-1 max-[1240px]:flex-col max-[1240px]:overflow-auto">
      <section aria-label={run.recipe.name} className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-auto p-4 max-[1240px]:flex-none max-[1240px]:overflow-visible">
        <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
          <div className="flex min-w-60 flex-1 flex-col gap-1">
            <h2 ref={heading} tabIndex={-1} className="m-0 text-[16px] font-semibold text-ink outline-none">
              {run.recipe.name}
            </h2>
            <p className="m-0 text-[13px] text-ink" aria-live={run.nextAt ? 'off' : 'polite'} data-testid="loop-status">
              {waiting ? `Round ${run.rounds.length}: ${step!.name} waits for your answer.` : loopSentence(run, now)}
            </p>
            <details className="text-[13px] text-ink-muted">
              <summary className="cursor-pointer">Goal</summary>
              <p className="m-0 mt-1 max-w-3xl whitespace-pre-wrap">{run.recipe.goal}</p>
            </details>
          </div>
          {waiting ? (
            <Button size="dense" variant="primary" icon={<MessageCircleQuestion className="size-4" aria-hidden="true" />} onClick={() => openSession(step!.sessionId!)}>
              Answer it
            </Button>
          ) : null}
          {run.status === 'running' ? <RunningControls run={run} /> : null}
          {run.status === 'running' ? (
            <Button size="dense" variant="ghost" onClick={() => askToStop(run)}>
              Stop
            </Button>
          ) : null}
          {ended ? (
            <div className="flex flex-wrap gap-2">
              <Button size="dense" icon={<Copy className="size-4" aria-hidden="true" />} onClick={onAgain}>
                Use again
              </Button>
              <Button size="dense" variant="ghost" icon={<Trash2 className="size-4" aria-hidden="true" />} onClick={remove}>
                Delete
              </Button>
            </div>
          ) : null}
        </div>
        {run.status === 'done' && kept ? (
          <Card className="ade-item-in flex flex-wrap items-center gap-3 border-accent/60 bg-accent-tint/60 p-4" data-testid="loop-result">
            <p className="m-0 min-w-0 flex-1 text-[13px] text-ink">{kept.state === 'landed' ? 'The result has landed.' : 'The result is one session with every round’s work in it. Review it as a whole; nothing has landed.'}{checkFiles.length ? ` It also changed files that decide how checks run, so look at those first: ${checkFiles.join(', ')}.` : ''}</p>
            <Button size="dense" variant="primary" icon={<GitPullRequestArrow className="size-4" aria-hidden="true" />} onClick={() => openSession(kept.id, 'review')}>
              Review the result
            </Button>
          </Card>
        ) : null}
        {run.status === 'paused' ? <PausedPanel key={`${run.rounds.length}-${run.reason?.kind}`} run={run} steer={steer} setSteer={setSteer} /> : null}
        <RunStage run={run} waiting={waiting} now={now}>
          {run.status === 'running' ? (
            <div className="mt-4">
              <SteerField run={run} steer={steer} setSteer={setSteer} />
            </div>
          ) : null}
        </RunStage>
        <LoopTrend run={run} />
        <LoopLedger run={run} now={now} onGoBack={goBack} />
      </section>
      <aside aria-label="What the loop learned" className="w-(--rail) shrink-0 overflow-y-auto border-l border-line bg-surface p-4 max-[1240px]:w-full max-[1240px]:overflow-visible max-[1240px]:border-t max-[1240px]:border-l-0">
        <LoopNotes run={run} />
      </aside>
    </div>
  );
}

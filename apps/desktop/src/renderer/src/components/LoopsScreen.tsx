import type { LoopRecipe, LoopRun } from '@ade/contracts';
import { countedRounds, LOOP_STATUS_WORDS, loopSentence } from '@ade/session-core';
import { Button, Card, cx, EmptyState, PageHeader, Skeleton } from '@ade/ui';
import { Copy, FolderTree, MessageCircleQuestion, GitPullRequestArrow, Plus, Repeat2, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { host } from '../lib/bridge.ts';
import { agentLabel } from '../lib/format.ts';
import { clisOf, type RecipeId } from '../lib/loop-recipes.ts';
import { useLoops } from '../lib/loop-runs.ts';
import { attempt, currentWorkspace, useStore } from '../lib/store.ts';
import { PageEmblem } from './ambient/PageEmblem.tsx';
import { PausedPanel, RunningControls, SteerField, askToStop } from './loops/LoopControls.tsx';
import { LoopLedger, openSession } from './loops/LoopLedger.tsx';
import { LoopMeters } from './loops/LoopMeters.tsx';
import { LoopNotes } from './loops/LoopNotes.tsx';
import { LoopTrack } from './loops/LoopTrack.tsx';
import { LoopTrend } from './loops/LoopTrend.tsx';
import { NewLoopDialog, RecipeCards } from './loops/NewLoopDialog.tsx';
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
  const [dialog, setDialog] = useState<{ open: boolean; from: RecipeId | LoopRecipe | null }>({ open: false, from: null });

  useEffect(() => {
    if (!focus) return;
    setSelected(focus);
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
  const create = (from: RecipeId | LoopRecipe | null) => setDialog({ open: true, from });

  return (
    <main aria-label="Loops" className="flex h-full min-h-0 flex-col bg-bg">
      <PageHeader
        title="Loops"
        icon={<Repeat2 className="size-5" />}
        description="Rounds of agents and checks that repeat until the goal shows, with any CLI in each step"
        actions={
          <Button size="dense" variant="primary" icon={<Plus className="size-4" aria-hidden="true" />} onClick={() => create(null)}>
            New loop
          </Button>
        }
      />
      {!runs ? (
        <div className="p-4">
          <Skeleton label="Loading loops" lines={4} />
        </div>
      ) : !run ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <div className="mx-auto flex max-w-5xl flex-col gap-5 p-6">
            <div className="flex items-center gap-5">
              <PageEmblem tab="loops" />
              <div className="flex min-w-0 flex-col gap-1">
                <h2 className="m-0 text-[16px] font-semibold text-ink">Pick a recipe for your first loop</h2>
                <p className="m-0 max-w-2xl text-ink-muted">An agent works, something checks the result, and what was wrong goes into the next round. ADE runs the checks, keeps every round, and stops to ask you at a limit or when nothing moves.</p>
              </div>
            </div>
            <RecipeCards onPick={create} />
          </div>
        </div>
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
                      'flex w-full flex-col items-start gap-0.5 rounded-[var(--radius-small)] px-2 py-1.5 text-left transition-colors duration-[var(--motion-fast)] ease-[var(--ease)] hover:bg-surface-raised',
                      r.id === run.id && 'bg-accent-tint shadow-[inset_0_0_0_1px_rgb(139_92_246/0.55)]',
                    )}
                  >
                    <span className="max-w-full truncate font-semibold text-ink">{r.recipe.name}</span>
                    <span className={cx('text-[12px]', r.status === 'paused' ? 'font-semibold text-attention' : 'text-ink-muted')}>
                      {LOOP_STATUS_WORDS[r.status]} · {countedRounds(r)} {countedRounds(r) === 1 ? 'round' : 'rounds'} · {when(r.createdAt)}
                    </span>
                    <span className="max-w-full truncate text-[12px] text-ink-muted">{clisOf(r.recipe).map(agentLabel).join(', ')}</span>
                  </button>
                </li>
              ))}
            </ul>
            <div className="flex justify-center border-t border-line p-3">
              <PageEmblem tab="loops" />
            </div>
          </nav>
          <LoopView key={run.id} run={run} onAgain={() => create(run.recipe)} />
        </div>
      )}
      <NewLoopDialog workspaceId={workspaceId} open={dialog.open} from={dialog.from} onOpenChange={(open) => setDialog((d) => ({ ...d, open }))} onStarted={(r) => setSelected(r.id)} />
    </main>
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
        {run.status === 'paused' ? <PausedPanel key={`${run.rounds.length}-${run.reason?.kind}`} run={run} steer={steer} setSteer={setSteer} /> : null}
        {run.status === 'done' && kept ? (
          <Card className="ade-item-in flex flex-wrap items-center gap-3 border-accent/60 bg-accent-tint/60 p-4" data-testid="loop-result">
            <p className="m-0 min-w-0 flex-1 text-[13px] text-ink">{kept.state === 'landed' ? 'The result has landed.' : 'The result is one session with every round’s work in it. Review it as a whole; nothing has landed.'}{checkFiles.length ? ` It also changed files that decide how checks run, so look at those first: ${checkFiles.join(', ')}.` : ''}</p>
            <Button size="dense" variant="primary" icon={<GitPullRequestArrow className="size-4" aria-hidden="true" />} onClick={() => openSession(kept.id, 'review')}>
              Review the result
            </Button>
          </Card>
        ) : null}
        <LoopTrack run={run} round={run.rounds.at(-1) ?? null} waiting={waiting} />
        <LoopMeters run={run} now={now} />
        <LoopTrend run={run} />
        {run.status === 'running' ? <SteerField run={run} steer={steer} setSteer={setSteer} /> : null}
        <LoopLedger run={run} now={now} onGoBack={goBack} />
      </section>
      <aside aria-label="What the loop learned" className="w-(--rail) shrink-0 overflow-y-auto border-l border-line bg-surface p-4 max-[1240px]:w-full max-[1240px]:overflow-visible max-[1240px]:border-t max-[1240px]:border-l-0">
        <LoopNotes run={run} />
      </aside>
    </div>
  );
}

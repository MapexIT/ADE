import type { BenchRun } from '@ade/contracts';
import { attemptDone, benchMarkdown, runSummary } from '@ade/session-core';
import { Button, cx, EmptyState, PageHeader, Skeleton } from '@ade/ui';
import { ClipboardCopy, FlaskConical, FolderTree, Plus, RotateCcw, Square, Trash2 } from 'lucide-react';
import { AnimatePresence } from 'motion/react';
import { useEffect, useMemo, useState } from 'react';
import { followBench, useBench } from '../lib/bench.ts';
import { host } from '../lib/bridge.ts';
import { copyText } from '../lib/clipboard.ts';
import { attempt, currentWorkspace, useStore } from '../lib/store.ts';
import { BenchEvidence } from './bench/BenchEvidence.tsx';
import { BenchMatrix, BenchTable, cellId, type CellKey } from './bench/BenchMatrix.tsx';
import { NewBenchDialog } from './bench/NewBenchDialog.tsx';
import { OpenRepositoryButton } from './OpenRepositoryButton.tsx';
import { PageEmblem } from './ambient/PageEmblem.tsx';

const STATUS_WORDS: Record<BenchRun['status'], string> = { running: 'Running', done: 'Done', stopped: 'Stopped', interrupted: 'Interrupted' };
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/**
 * HI-16 Bench: replays your own landed sessions on other agents, models and modes. A list of runs on the left, the
 * matrix (or table) of the chosen run in the middle and the evidence of one cell on the right. Nothing lands from
 * here; configurations are never ranked.
 */
export function BenchScreen() {
  const workspace = useStore(currentWorkspace);
  const workspaceId = workspace?.id ?? null;
  const runs = useBench((b) => (workspaceId ? b.runs[workspaceId] : undefined));
  const [selected, setSelected] = useState<string | null>(null);
  const [cell, setCell] = useState<CellKey | null>(null);
  const [view, setView] = useState<'matrix' | 'table'>('matrix');
  const [dialog, setDialog] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => followBench(), []);
  useEffect(() => {
    if (workspaceId) void attempt(() => useBench.getState().load(workspaceId));
  }, [workspaceId]);

  const run = useMemo(() => (runs ?? []).find((r) => r.id === selected) ?? runs?.[0] ?? null, [runs, selected]);
  useEffect(() => setConfirmDelete(false), [run?.id]);

  if (!workspaceId)
    return (
      <main aria-label="Bench" className="h-full bg-bg">
        <EmptyState icon={<FolderTree className="size-5" aria-hidden="true" />} title="No repository open" body="Open a repository to replay its landed sessions on other agents." action={<OpenRepositoryButton />} />
      </main>
    );

  const runAgain = () =>
    void attempt(async () => {
      if (!run) return;
      const next = await host.call('bench.runAgain', { runId: run.id });
      setSelected(next.id);
    });
  const stop = () => void attempt(() => (run ? host.call('bench.stop', { runId: run.id }) : Promise.resolve(null)));
  const remove = () =>
    void attempt(async () => {
      if (!run) return;
      if (!confirmDelete) {
        setConfirmDelete(true);
        setTimeout(() => setConfirmDelete(false), 4000);
        return;
      }
      await host.call('bench.delete', { runId: run.id });
      setSelected(null);
      setCell(null);
    });

  return (
    <main aria-label="Bench" className="flex h-full min-h-0 flex-col bg-bg">
      <PageHeader
        title="Bench"
        icon={<FlaskConical className="size-5" />}
        description="Replay your landed work on other agents, models and modes, and compare them on the same tasks"
        actions={
          <>
            <PageEmblem tab="bench" />
            <Button size="dense" variant="primary" icon={<Plus className="size-4" aria-hidden="true" />} onClick={() => setDialog(true)}>
              New bench
            </Button>
            <Button size="dense" icon={<RotateCcw className="size-4" aria-hidden="true" />} disabled={!run || run.status === 'running'} onClick={runAgain}>
              Run again
            </Button>
            {run?.status === 'running' ? (
              <Button size="dense" icon={<Square className="size-4" aria-hidden="true" />} onClick={stop}>
                Stop
              </Button>
            ) : null}
            <Button size="dense" icon={<ClipboardCopy className="size-4" aria-hidden="true" />} disabled={!run} onClick={() => run && void copyText(benchMarkdown(run), 'Copied the bench as Markdown.')}>
              Copy as Markdown
            </Button>
            <Button size="dense" variant="ghost" icon={<Trash2 className="size-4" aria-hidden="true" />} disabled={!run || run.status === 'running'} onClick={remove}>
              {confirmDelete ? 'Press again to delete' : 'Delete'}
            </Button>
          </>
        }
      />
      {!runs ? (
        <div className="p-4">
          <Skeleton label="Loading benches" lines={4} />
        </div>
      ) : !runs.length ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <EmptyState
            icon={<FlaskConical className="size-5" aria-hidden="true" />}
            title="No bench yet"
            body="A bench replays sessions that landed here on other agents, models and modes, then scores each attempt with your checks and the tests that landed. Nothing lands from a bench."
            action={
              <Button variant="primary" icon={<Plus className="size-4" aria-hidden="true" />} onClick={() => setDialog(true)}>
                New bench
              </Button>
            }
          />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          <nav aria-label="Bench runs" className="w-(--rail) shrink-0 overflow-y-auto border-r border-line bg-surface">
            <ul className="m-0 flex list-none flex-col gap-1 p-4">
              {runs.map((r) => {
                const done = r.attempts.filter(attemptDone).length;
                return (
                  <li key={r.id}>
                    <button
                      type="button"
                      aria-current={r.id === run?.id ? 'true' : undefined}
                      onClick={() => {
                        setSelected(r.id);
                        setCell(null);
                      }}
                      className={cx(
                        'flex w-full flex-col items-start gap-0.5 rounded-[var(--radius-small)] px-2 py-1.5 text-left transition-colors duration-[var(--motion-fast)] ease-[var(--ease)] hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-accent motion-reduce:transition-none',
                        r.id === run?.id && 'bg-accent-tint shadow-[inset_0_0_0_1px_rgb(139_92_246/0.55)]',
                      )}
                    >
                      <span className="font-semibold text-ink">{r.title}</span>
                      <span className="text-[12px] text-ink-muted">
                        {STATUS_WORDS[r.status]} · {done} of {r.attempts.length} done · {when(r.createdAt)}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </nav>
          {run ? (
            <section aria-label={run.title} className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-auto p-4">
              <div className="flex flex-wrap items-center gap-3">
                <p className="m-0 min-w-0 flex-1 text-ink" aria-live="polite" data-testid="bench-summary">
                  {runSummary(run)}
                </p>
                <div role="group" aria-label="View" className="flex gap-1 rounded-[var(--radius)] border border-line bg-surface-sunken/70 p-1">
                  {(['matrix', 'table'] as const).map((v) => (
                    <button
                      key={v}
                      type="button"
                      aria-pressed={view === v}
                      onClick={() => setView(v)}
                      className={cx(
                        'min-h-7 rounded-[var(--radius-small)] px-2.5 text-[12px] transition-colors duration-[var(--motion-fast)] ease-[var(--ease)] motion-reduce:transition-none',
                        view === v ? 'bg-accent-tint font-semibold text-ink shadow-[inset_0_0_0_1px_rgb(139_92_246/0.55)]' : 'text-ink-muted hover:bg-surface-raised hover:text-ink',
                      )}
                    >
                      {v === 'matrix' ? 'Matrix' : 'Table'}
                    </button>
                  ))}
                </div>
              </div>
              <p className="m-0 text-[12px] text-ink-muted">
                {run.options.where === 'isolated' ? 'Isolated copies' : 'Worktrees'} · {run.options.permissionProfile} profile · {run.options.minutes} min per attempt
                {run.options.costLimitUsd !== null ? ` · cost limit $${run.options.costLimitUsd.toFixed(2)} (reported cost only)` : ''} · agent versions:{' '}
                {Object.entries(run.agentVersions)
                  .map(([a, v]) => `${a} ${v ?? 'unknown'}`)
                  .join(', ')}
                . Configurations are not ranked.
              </p>
              {view === 'matrix' ? <BenchMatrix run={run} open={cell ? cellId(cell) : null} onOpen={(c) => setCell(cell && cellId(cell) === cellId(c) ? null : c)} /> : <BenchTable run={run} onOpen={setCell} />}
            </section>
          ) : null}
          <AnimatePresence>{run && cell ? <BenchEvidence key={cellId(cell)} run={run} cell={cell} onClose={() => setCell(null)} /> : null}</AnimatePresence>
        </div>
      )}
      <NewBenchDialog
        workspaceId={workspaceId}
        open={dialog}
        onOpenChange={setDialog}
        onStarted={(r) => {
          setSelected(r.id);
          setCell(null);
        }}
      />
    </main>
  );
}

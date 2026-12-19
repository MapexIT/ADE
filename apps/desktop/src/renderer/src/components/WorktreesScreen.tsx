import type { WorktreeRow } from '@ade/contracts';
import { lossSentence } from '@ade/session-core';
import { Button, EmptyState, PageHeader, Skeleton } from '@ade/ui';
import { CircleAlert, FolderTree, HardDrive, RefreshCw, Ruler, Scissors, X } from 'lucide-react';
import { AnimatePresence } from 'motion/react';
import { useEffect, useMemo, useState } from 'react';
import { host } from '../lib/bridge.ts';
import { attempt, currentWorkspace, useStore } from '../lib/store.ts';
import { useTerminals } from '../lib/terminals.ts';
import { FILTERS, filterRows, followWorktrees, sessionTerminals, SORTS, sortRows, tickedRows, toggleTick, totalsLine, useWorktrees, type WorktreeFilter, type WorktreeSort } from '../lib/worktrees.ts';
import { inputClass } from './Modal.tsx';
import { openPeek } from './peek/controller.ts';
import { SplitPane } from './SplitPane.tsx';
import { ArmedConfirm } from './worktrees/ArmedConfirm.tsx';
import { LeftBehind } from './worktrees/LeftBehind.tsx';
import { WarmWorktrees } from './worktrees/WarmWorktrees.tsx';
import { SlimDialog } from './worktrees/SlimDialog.tsx';
import { WorktreeDetails } from './worktrees/WorktreeDetails.tsx';
import { WorktreeTableRow, type RowActions } from './worktrees/WorktreeRow.tsx';
import { Tooltip } from './Tooltip.tsx';
import { OpenRepositoryButton } from './OpenRepositoryButton.tsx';

/**
 * CN-11 Worktrees: the physical side of every session of the workspace. Sizes are measured on demand; processes
 * and ports refresh every 5 s while the page is visible and the window focused. Nothing is measured, slimmed,
 * removed or stopped without a press, and every removal says what it would lose.
 */
export function WorktreesScreen() {
  const workspace = useStore(currentWorkspace);
  const workspaceId = workspace?.id ?? null;
  const view = useWorktrees((w) => (workspaceId ? w.views[workspaceId] : undefined));
  const toast = useStore((s) => s.toast);
  const [filter, setFilter] = useState<WorktreeFilter>('all');
  const [sort, setSort] = useState<WorktreeSort>('size');
  const [selected, setSelected] = useState<string | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [slimming, setSlimming] = useState<WorktreeRow[]>([]);
  const [removingRow, setRemoving] = useState<WorktreeRow | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [loading, setLoading] = useState(false);

  useEffect(() => followWorktrees(), []);

  // The low-space threshold for the dot: one setting per machine.
  const [lowSpaceGb, setLowSpaceGb] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    void host
      .call('worktrees.settings.get', {})
      .then((v) => live && setLowSpaceGb(v.lowSpaceGb))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  const saveLowSpace = (gb: number) =>
    void attempt(async () => {
      const v = await host.call('worktrees.settings.set', { settings: { lowSpaceGb: gb } });
      setLowSpaceGb(v.lowSpaceGb);
      if (workspaceId) await useWorktrees.getState().load(workspaceId);
    });

  const reload = () => {
    if (!workspaceId) return;
    setLoading(true);
    void attempt(() => useWorktrees.getState().load(workspaceId)).finally(() => setLoading(false));
  };
  // Opening the page loads the full view (verdicts, leftovers). A double mount (StrictMode) loads twice; harmless.
  useEffect(reload, [workspaceId]);

  // Processes and ports: every 5 s (15 s when Windows lists processes slowly) while visible and focused, not otherwise.
  const pollMs = view?.pollMs ?? 5000;
  useEffect(() => {
    if (!workspaceId) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && document.hasFocus()) void useWorktrees.getState().poll(workspaceId).catch(() => undefined);
      setNow(Date.now());
    }, pollMs);
    return () => clearInterval(timer);
  }, [workspaceId, pollMs]);

  const rows = useMemo(() => sortRows(filterRows(view?.rows ?? [], filter, now), sort), [view, filter, sort, now]);
  const current = view?.rows.find((r) => r.path === selected) ?? rows.find((r) => r.sessionId) ?? rows[0] ?? null;
  const picked = tickedRows(view?.rows ?? [], ticked);
  const largest = Math.max(0, ...(view?.rows ?? []).map((r) => (r.size && !r.size.unavailable ? r.size.total : 0)));

  if (!workspaceId)
    return (
      <main aria-label="Worktrees" className="h-full bg-bg">
        <EmptyState icon={<FolderTree className="size-5" aria-hidden="true" />} title="No repository open" body="Open a repository to see its worktrees." action={<OpenRepositoryButton />} />
      </main>
    );

  const measure = (paths: string[]) => void attempt(() => host.call('worktrees.measure', { workspaceId, paths }));
  const actions: RowActions = {
    select: (r) => setSelected(r.path),
    tick: (r) => setTicked((t) => toggleTick(t, r)),
    slim: (r) => setSlimming([r]),
    remove: (r) => setRemoving(r),
    openSession: (r) => {
      if (!r.sessionId) return;
      useStore.getState().selectSession(r.sessionId);
      useStore.getState().setTab('sessions');
    },
    openTerminal: (r) =>
      void attempt(async () => {
        await useTerminals.getState().create({ kind: 'smart', cwd: r.path, sessionId: r.sessionId });
        useStore.getState().setTab('terminals');
      }),
    peek: (r) => r.sessionId && openPeek(r.sessionId),
  };
  const measuring = view?.measuring ?? [];
  // The row as the latest view has it: a session that ends while the dialog is open (RV-22) reads as ended.
  const removing = removingRow ? (view?.rows.find((r) => r.path === removingRow.path) ?? removingRow) : null;
  const live = removing && removing.state && !['landed', 'discarded'].includes(removing.state);
  const risky = !!removing && (removing.verdict.kind === 'only-here' || removing.verdict.kind === 'unavailable');

  return (
    <main aria-label="Worktrees" className="flex h-full min-h-0 flex-col bg-bg">
      <PageHeader
        title="Worktrees"
        icon={<HardDrive className="size-5" />}
        description="What each worktree costs, what runs in it and what is safe to remove"
        actions={
          <>
            {measuring.length ? (
              <Button size="dense" icon={<X className="size-4" aria-hidden="true" />} onClick={() => void attempt(() => host.call('worktrees.cancelMeasure', { workspaceId }))}>
                Cancel measuring
              </Button>
            ) : null}
            <Button size="dense" icon={<Ruler className="size-4" aria-hidden="true" />} disabled={!view} onClick={() => measure((view?.rows ?? []).filter((r) => r.sessionId).map((r) => r.path))}>
              Measure all
            </Button>
            <Button size="dense" variant="ghost" busy={loading} icon={<RefreshCw className="size-4" aria-hidden="true" />} onClick={reload}>
              Refresh
            </Button>
          </>
        }
      />
      {!view ? (
        <div className="p-4">
          <Skeleton label="Loading worktrees" lines={5} />
        </div>
      ) : (
        <>
          <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-surface px-4 py-2">
            <p className="m-0 min-w-0 flex-1 text-ink" aria-live="polite" data-testid="worktrees-totals">
              {totalsLine(view)}
            </p>
            <label className="flex items-center gap-2 text-[12px] text-ink-muted">
              Warn below
              <input
                type="number"
                min={0}
                max={100000}
                step={1}
                value={lowSpaceGb ?? ''}
                onChange={(e) => setLowSpaceGb(e.target.value === '' ? null : Number(e.target.value))}
                onBlur={(e) => {
                  const gb = Number(e.target.value);
                  if (Number.isFinite(gb) && gb >= 0) saveLowSpace(gb);
                }}
                className={`${inputClass} min-h-9 w-20`}
                aria-describedby="worktrees-low-space-hint"
              />
              <span id="worktrees-low-space-hint">GB free</span>
            </label>
            <label className="flex items-center gap-2 text-[12px] text-ink-muted">
              Show
              <select value={filter} onChange={(e) => setFilter(e.target.value as WorktreeFilter)} className={`${inputClass} min-h-9`}>
                {FILTERS.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2 text-[12px] text-ink-muted">
              Sort by
              <select value={sort} onChange={(e) => setSort(e.target.value as WorktreeSort)} className={`${inputClass} min-h-9`}>
                {SORTS.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {view.attention.length ? (
            <ul className="m-0 flex shrink-0 list-none flex-col gap-1 border-b border-attention-line bg-attention-tint px-4 py-2 text-attention">
              {view.attention.map((a) => (
                <li key={a} className="flex items-center gap-2">
                  <CircleAlert className="size-4 shrink-0" aria-hidden="true" />
                  {a}
                </li>
              ))}
            </ul>
          ) : null}
          {picked.length ? (
            <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-surface px-4 py-2" role="group" aria-label="Selected worktrees">
              <span className="text-[12px] text-ink-muted">{picked.length} selected</span>
              <Tooltip label={picked.every((r) => r.canSlim) ? undefined : 'Some selected worktrees cannot be slimmed now'}><Button size="dense" icon={<Scissors className="size-4" aria-hidden="true" />} disabled={!picked.every((r) => r.canSlim)} onClick={() => setSlimming(picked)}>
                Slim selected ({picked.length})
              </Button></Tooltip>
              <Button size="dense" icon={<Ruler className="size-4" aria-hidden="true" />} onClick={() => measure(picked.map((r) => r.path))}>
                Measure selected ({picked.length})
              </Button>
              <Button size="dense" variant="ghost" onClick={() => setTicked(new Set())}>
                Clear selection
              </Button>
            </div>
          ) : null}
          <SplitPane
            className="min-h-0 flex-1"
            storageKey="ade.worktrees.split"
            defaultShare={0.38}
            minStart={460}
            minEnd={300}
            label="Resize worktree details"
            start={
              <div className="flex h-full min-h-0 flex-col overflow-auto">
                {view.rows.filter((r) => r.sessionId).length === 0 ? (
                  <div className="p-6">
                    <EmptyState icon={<FolderTree className="size-5" aria-hidden="true" />} title="No worktrees yet" body="No worktrees yet. Each session gets one when it starts." />
                  </div>
                ) : null}
                <table className="w-full table-fixed border-collapse text-[13px]">
                  <caption className="sr-only">Worktrees of this workspace</caption>
                  <colgroup>
                    <col className="w-11" />
                    <col />
                    <col className="w-32" />
                    <col className="w-40" />
                    <col className="w-28" />
                  </colgroup>
                  <thead>
                    <tr className="border-b border-line text-left text-[12px] text-ink-muted">
                      <th scope="col" className="w-10 py-2 pl-4 font-normal">
                        <span className="sr-only">Selected</span>
                      </th>
                      <th scope="col" className="py-2 pr-3 font-normal">Worktree</th>
                      <th scope="col" className="py-2 pr-3 font-normal">Size</th>
                      <th scope="col" className="py-2 pr-3 font-normal">If removed</th>
                      <th scope="col" className="py-2 pr-3 font-normal">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    <AnimatePresence initial={false}>
                      {rows.map((r) => (
                        <WorktreeTableRow
                          key={r.path}
                          row={r}
                          selected={current?.path === r.path}
                          ticked={ticked.has(r.path)}
                          largest={largest}
                          measuring={measuring}
                          processesAvailable={view.processesAvailable}
                          portsAvailable={view.portsAvailable}
                          now={now}
                          actions={actions}
                        />
                      ))}
                    </AnimatePresence>
                  </tbody>
                </table>
                {rows.length === 0 && view.rows.some((r) => r.sessionId) ? <p className="m-0 p-4 text-ink-muted">No worktree matches this filter.</p> : null}
                {view.strayPorts.length ? (
                  <p className="m-0 px-4 py-2 text-[12px] text-attention">
                    {view.strayPorts.length === 1 ? `Port ${view.strayPorts[0]!.port} answers from a process outside ADE` : `${view.strayPorts.length} ports answer from processes outside ADE`}. Select the session that called it to see the line and tell its agent.
                  </p>
                ) : null}
                <div className="mt-auto">
                  <WarmWorktrees workspaceId={workspaceId} warm={view.warm} />
                  <LeftBehind workspaceId={workspaceId} items={view.leftovers} />
                </div>
              </div>
            }
            end={<WorktreeDetails view={view} row={current} now={now} />}
          />
        </>
      )}
      <SlimDialog workspaceId={workspaceId} rows={slimming} onClose={() => setSlimming([])} />
      <ArmedConfirm
        open={!!removing}
        title={live ? 'Discard this session?' : 'Remove this worktree?'}
        confirmLabel={live ? 'Discard session' : 'Remove worktree'}
        twoStep={risky}
        onClose={() => setRemoving(null)}
        onConfirm={async () => {
          const target = removing;
          if (!target?.sessionId) return;
          const res = await attempt(() => host.call('worktrees.remove', { workspaceId, sessionId: target.sessionId!, terminals: sessionTerminals() }));
          if (!res) return;
          setRemoving(null);
          setTicked((t) => {
            const next = new Set(t);
            next.delete(target.path);
            return next;
          });
          toast(live ? 'Session discarded.' : 'Worktree removed. The session stays in history.');
        }}
      >
        <p className="m-0 font-semibold">{removing ? lossSentence(removing.verdict) : ''}</p>
        {removing?.verdict.files.length ? (
          <ul className="m-0 flex max-h-40 list-none flex-col gap-0.5 overflow-auto p-0 font-mono text-[12px]">
            {removing.verdict.files.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        ) : null}
        <p className="m-0">
          {live
            ? 'The worktree and the branch are deleted and the agent is stopped. The final patch is kept for 30 days in the app data folder.'
            : 'The worktree and the branch are deleted. The session and its history stay in the Sessions list, and the final patch is kept for 30 days in the app data folder.'}
        </p>
      </ArmedConfirm>
    </main>
  );
}

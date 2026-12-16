import type { LandingsSettings } from '@ade/contracts';
import { summaryLine } from '@ade/session-core';
import { Button, EmptyState, PageHeader, Skeleton } from '@ade/ui';
import { FolderTree, GitPullRequestArrow, History, RefreshCw, SearchCheck } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { host } from '../lib/bridge.ts';
import { culpritBlocked, dueForRefresh, followLandings, isUncommitted, useLandings } from '../lib/landings.ts';
import { attempt, currentWorkspace, useStore } from '../lib/store.ts';
import { LandingDetail } from './landings/LandingDetail.tsx';
import { Ledger } from './landings/Ledger.tsx';
import { inputClass } from './Modal.tsx';
import { SplitPane } from './SplitPane.tsx';
import { Tooltip } from './Tooltip.tsx';
import { OpenRepositoryButton } from './OpenRepositoryButton.tsx';
import { PageEmblem } from './ambient/PageEmblem.tsx';

/**
 * RV-22 Landings: everything that landed in the checkout from a session, what became of it, and a way to take one
 * back. The page refreshes when something lands, when the window gains focus (at most once in 10 s) and on
 * Refresh. Nothing here writes to the checkout except Take back and Land again, each after a confirmation.
 */
export function LandingsScreen() {
  const workspace = useStore(currentWorkspace);
  const workspaceId = workspace?.id ?? null;
  const view = useLandings((l) => (workspaceId ? l.views[workspaceId] : undefined));
  const run = useLandings((l) => (workspaceId ? (l.runs[workspaceId] ?? null) : null));
  const [selected, setSelected] = useState<string | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);

  useEffect(() => followLandings(), []);

  const reload = () => {
    if (!workspaceId) return;
    setLoading(true);
    void attempt(() => useLandings.getState().load(workspaceId)).finally(() => setLoading(false));
  };
  // Opening the page loads the view. A double mount (StrictMode) loads twice; harmless.
  useEffect(reload, [workspaceId]);
  // Focus refresh, at most once in 10 s.
  useEffect(() => {
    if (!workspaceId) return;
    const onFocus = () => {
      if (dueForRefresh(useLandings.getState().loadedAt[workspaceId], Date.now())) void useLandings.getState().load(workspaceId).catch(() => undefined);
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [workspaceId]);

  const landings = useMemo(() => view?.landings ?? [], [view]);
  const current = landings.find((l) => l.id === selected) ?? landings[0] ?? null;
  // Ticks only stay on landings that can still be tried without.
  const tickable = useMemo(() => new Set(landings.filter(isUncommitted).map((l) => l.id)), [landings]);
  const tickedIds = [...ticked].filter((id) => tickable.has(id));

  if (!workspaceId)
    return (
      <main aria-label="Landings" className="h-full bg-bg">
        <EmptyState icon={<FolderTree className="size-5" aria-hidden="true" />} title="No repository open" body="Open a repository to see what landed in it." action={<OpenRepositoryButton />} />
      </main>
    );

  const blocked = view ? culpritBlocked(view) : 'Loading';
  const findCulprit = () =>
    void attempt(async () => {
      if (!view) return;
      const r = await host.call('landings.findCulprit', { workspaceId, configIds: view.checks.map((c) => c.id) });
      useLandings.setState((s) => ({ runs: { ...s.runs, [workspaceId]: r } }));
    });
  const saveRetention = (days: LandingsSettings['retentionDays']) =>
    void attempt(async () => {
      await host.call('landings.settings.set', { workspaceId, settings: { retentionDays: days } });
      await useLandings.getState().load(workspaceId);
    });

  return (
    <main aria-label="Landings" className="flex h-full min-h-0 flex-col bg-bg">
      <PageHeader title="Landings" icon={<History className="size-5" />} description="Everything that landed in your checkout, what became of it, and a way to take one back" />
      {!view ? (
        <div className="p-4">
          <Skeleton label="Loading landings" lines={5} />
        </div>
      ) : (
        <>
          <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-surface px-4 py-1.5">
            <p className="m-0 min-w-0 text-ink" data-testid="landings-summary">
              {summaryLine(view.summary)}
              {view.branch ? (
                <span className="ml-3 text-ink-muted">
                  On <code className="font-mono text-ink">{view.branch}</code>
                </span>
              ) : (
                <span className="ml-3 text-ink-muted">No branch checked out</span>
              )}
            </p>
            {/* A light that lands, right after the branch that landings go to. */}
            <PageEmblem tab="landings" />
            <label className="ml-auto flex items-center gap-2 text-[12px] text-ink-muted">
              Keep patches for
              <select value={view.settings.retentionDays} onChange={(e) => saveRetention(Number(e.target.value) as LandingsSettings['retentionDays'])} className={`${inputClass} min-h-9`}>
                <option value={7}>7 days</option>
                <option value={30}>30 days</option>
                <option value={90}>90 days</option>
              </select>
            </label>
            <Tooltip label="Which landing broke it?" description={blocked ?? 'Runs the checks without each uncommitted landing in turn (at most 8), in a temporary worktree.'}>
              <span tabIndex={blocked ? 0 : -1} className="inline-flex">
                <Button size="dense" icon={<SearchCheck className="size-4" aria-hidden="true" />} disabled={!!blocked || run?.status === 'running'} aria-describedby={blocked ? 'landings-culprit-blocked' : undefined} onClick={findCulprit}>
                  Which landing broke it?
                </Button>
              </span>
            </Tooltip>
            {blocked ? (
              <span id="landings-culprit-blocked" className="sr-only">
                {blocked}
              </span>
            ) : null}
            <Button size="dense" variant="ghost" busy={loading} aria-label="Refresh" icon={<RefreshCw className="size-4" aria-hidden="true" />} onClick={reload}>
              <span className="sr-only sm:not-sr-only">Refresh</span>
            </Button>
          </div>
          {!landings.length ? (
            <div className="min-h-0 flex-1 overflow-auto">
              <EmptyState
                icon={<History className="size-5" aria-hidden="true" />}
                title="Nothing has landed yet"
                body="When you land a session from Review, it is listed here with what became of it, and you can take it back."
                action={
                  <Button icon={<GitPullRequestArrow className="size-4" aria-hidden="true" />} onClick={() => useStore.getState().setTab('review')}>
                    Open Review
                  </Button>
                }
              />
            </div>
          ) : (
            <SplitPane
              className="min-h-0 flex-1"
              storageKey="ade.landings.split"
              defaultShare={0.38}
              minStart={320}
              minEnd={320}
              label="Resize landing details"
              start={
                <Ledger
                  landings={landings}
                  selectedId={current?.id ?? null}
                  ticked={new Set(tickedIds)}
                  tickable={tickable}
                  onSelect={setSelected}
                  onTick={(id) =>
                    setTicked((t) => {
                      const next = new Set(t);
                      if (next.has(id)) next.delete(id);
                      else next.add(id);
                      return next;
                    })
                  }
                />
              }
              end={current ? <LandingDetail workspaceId={workspaceId} view={view} landing={current} run={run} tickedIds={tickedIds} /> : null}
            />
          )}
        </>
      )}
    </main>
  );
}

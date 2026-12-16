import { useEffect, useMemo, useState } from 'react';
import type { TerritoryLayer } from '@ade/contracts';
import { Button, cx, EmptyState, PageHeader, Tabs, Waiting } from '@ade/ui';
import { ChevronRight, CornerLeftUp, FolderTree, LandPlot, RefreshCw } from 'lucide-react';
import { attempt, currentWorkspace, useStore } from '../lib/store.ts';
import {
  breadcrumb,
  cellContest,
  cellsAt,
  dueForRefresh,
  folderCell,
  followTerritory,
  headerLine,
  intensity,
  LAYERS,
  LAYERS_KEY,
  parentOf,
  parseLayers,
  useTerritory,
  weightOf,
  type Cell,
} from '../lib/territory.ts';
import { CellPanel } from './territory/CellPanel.tsx';
import { ForecastBox } from './territory/ForecastBox.tsx';
import { TerritoryTable } from './territory/TerritoryTable.tsx';
import { TreemapView, type CellInfo } from './territory/TreemapView.tsx';
import { Tooltip } from './Tooltip.tsx';
import { OpenRepositoryButton } from './OpenRepositoryButton.tsx';
import { PageEmblem } from './ambient/PageEmblem.tsx';

/**
 * PL-15 Territory: a live map of who works where in the checkout, and a forecast of what a new session would run
 * into. The map is HEAD's folders sized by tracked bytes; layers add each live session's changes, reads and fence,
 * plan tasks not started yet and landings not committed yet. It reloads when the host says something changed (turn
 * ends, state changes, fences, landings), on Refresh, and when the window gains focus at most once in 10 s. Read only.
 */
export function TerritoryScreen() {
  const workspace = useStore(currentWorkspace);
  const workspaceId = workspace?.id ?? null;
  const view = useTerritory((t) => (workspaceId ? t.views[workspaceId] : undefined));
  const [loading, setLoading] = useState(false);
  const [folder, setFolder] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [mode, setMode] = useState<'map' | 'table'>('map');
  const [layers, setLayers] = useState<Set<TerritoryLayer>>(() => parseLayers(localStorage.getItem(LAYERS_KEY)));

  useEffect(() => followTerritory(), []);
  const reload = () => {
    if (!workspaceId) return;
    setLoading(true);
    void attempt(() => useTerritory.getState().load(workspaceId)).finally(() => setLoading(false));
  };
  useEffect(reload, [workspaceId]);
  useEffect(() => {
    setFolder('');
    setSelected(null);
  }, [workspaceId]);
  useEffect(() => {
    if (!workspaceId) return;
    const onFocus = () => {
      if (dueForRefresh(useTerritory.getState().loadedAt[workspaceId], Date.now())) void useTerritory.getState().load(workspaceId).catch(() => undefined);
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [workspaceId]);

  // A folder that is gone after a reload (a new HEAD) sends the map back up to the nearest one that exists.
  const shownFolder = useMemo(() => {
    if (!view) return folder;
    let f = folder;
    while (f && !view.folders.some((x) => x.path === f)) f = parentOf(f);
    return f;
  }, [view, folder]);

  const infos: CellInfo[] = useMemo(() => {
    if (!view) return [];
    const cells = cellsAt(view, shownFolder, layers);
    const weights = cells.map((c) => weightOf(c.claims));
    const max = Math.max(0, ...weights);
    return cells.map((cell, i) => ({ cell, contest: cellContest(cell, view, layers), level: intensity(weights[i]!, max) }));
  }, [view, shownFolder, layers]);

  const selectedInfo = infos.find((i) => i.cell.key === selected) ?? null;
  const panelCell: Cell | null = selectedInfo?.cell ?? (view ? folderCell(view, shownFolder, layers) : null);
  const panelContest = selectedInfo?.contest ?? (view && panelCell ? cellContest(panelCell, view, layers) : { owners: [], sessions: 0, planTasks: 0 });

  const toggle = (id: TerritoryLayer) =>
    setLayers((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      localStorage.setItem(LAYERS_KEY, JSON.stringify([...next]));
      return next;
    });
  const openFolder = (cell: Cell) => {
    if (!cell.folder) return;
    setFolder(cell.folder);
    setSelected(null);
  };
  const goTo = (path: string) => {
    setFolder(path);
    setSelected(null);
  };

  if (!workspaceId)
    return (
      <main aria-label="Territory" className="h-full bg-bg">
        <EmptyState icon={<FolderTree className="size-5" aria-hidden="true" />} title="No repository open" body="Open a repository to see where its agents work." action={<OpenRepositoryButton />} />
      </main>
    );

  const crumbs = breadcrumb(shownFolder);
  return (
    <main aria-label="Territory" className="flex h-full min-h-0 flex-col bg-bg">
      <PageHeader
        title="Territory"
        icon={<LandPlot className="size-5" />}
        description="Where in the repository each agent works, and what a new session would run into"
        actions={
          <Button size="dense" variant="ghost" busy={loading} aria-label="Refresh" icon={<RefreshCw className="size-4" aria-hidden="true" />} onClick={reload}>
            <span className="sr-only sm:not-sr-only">Refresh</span>
          </Button>
        }
      />
      {!view ? (
        <div className="p-4">
          <Waiting>Drawing the map</Waiting>
        </div>
      ) : !view.head ? (
        <div className="p-6">
          <EmptyState icon={<LandPlot className="size-5" aria-hidden="true" />} title="No commits yet" body="The map is drawn from the checkout's HEAD. Make a first commit to see it." />
        </div>
      ) : (
        <>
          <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-surface px-4 py-1.5">
            <p className="m-0 min-w-0 flex-1 text-ink" role="status" aria-live="polite" data-testid="territory-summary">
              {headerLine(view)}
            </p>
            <div role="group" aria-label="Layers" className="flex flex-wrap items-center gap-1">
              {LAYERS.map((l) => (
                <Tooltip key={l.id} label={l.label} description={l.description}>
                  <button
                    type="button"
                    aria-pressed={layers.has(l.id)}
                    onClick={() => toggle(l.id)}
                    className={cx(
                      'min-h-9 rounded-[var(--radius)] border px-2.5 text-[12px] transition-colors duration-[var(--motion)] ease-[var(--ease)]',
                      layers.has(l.id) ? 'border-accent bg-accent-tint text-accent-soft' : 'border-line text-ink-muted hover:border-line-strong hover:text-ink',
                    )}
                  >
                    {l.label}
                  </button>
                </Tooltip>
              ))}
            </div>
            <Tabs
              label="Show as"
              size="dense"
              value={mode}
              onChange={setMode}
              items={[
                { value: 'map', label: 'Map' },
                { value: 'table', label: 'Table' },
              ]}
            />
          </div>
          <div className="flex min-h-0 flex-1">
            <div className="flex min-w-0 flex-1 flex-col">
              <div className="flex min-h-10 shrink-0 items-center gap-2 px-4 py-1">
                <Button size="dense" variant="ghost" disabled={!shownFolder} icon={<CornerLeftUp className="size-4" aria-hidden="true" />} onClick={() => goTo(parentOf(shownFolder))}>
                  Up
                </Button>
                <nav aria-label="Folder path" className="min-w-0 flex-1">
                  <ol className="m-0 flex min-w-0 list-none flex-wrap items-center gap-0.5 p-0">
                    {crumbs.map((c, i) => (
                      <li key={c.path} className="flex items-center gap-0.5">
                        {i ? <ChevronRight className="size-3.5 text-ink-muted" aria-hidden="true" /> : null}
                        {i === crumbs.length - 1 ? (
                          <span aria-current="location" className="px-1.5 font-mono text-[12.5px] font-semibold">
                            {c.name}
                          </span>
                        ) : (
                          <button type="button" onClick={() => goTo(c.path)} className="min-h-8 rounded-[var(--radius-small)] px-1.5 font-mono text-[12.5px] text-ink-muted hover:bg-surface-raised hover:text-ink focus-visible:outline-2 focus-visible:outline-accent">
                            {c.name}
                          </button>
                        )}
                      </li>
                    ))}
                  </ol>
                </nav>
                <span id="territory-map-keys" className="hidden text-[11px] text-ink-muted lg:inline">
                  {mode === 'map' ? 'Up and Down move · Enter opens a folder · Left goes up' : 'Folder names with folders under them open them'}
                </span>
              </div>
              <div className="min-h-0 flex-1 px-4 pb-4">
                {!infos.length ? (
                  <EmptyState icon={<LandPlot className="size-5" aria-hidden="true" />} title="Nothing tracked here" body="This folder has no tracked files at HEAD." />
                ) : mode === 'map' ? (
                  <TreemapView key={shownFolder} view={view} infos={infos} folder={shownFolder} depth={crumbs.length - 1} selected={selected} onSelect={setSelected} onOpen={openFolder} onUp={() => goTo(parentOf(shownFolder))} />
                ) : (
                  <TerritoryTable view={view} infos={infos} folder={shownFolder} selected={selected} onSelect={setSelected} onOpen={openFolder} />
                )}
              </div>
            </div>
            <aside aria-label="Forecast and selection" className="flex w-(--rail) shrink-0 flex-col gap-4 overflow-y-auto border-l border-line bg-surface p-4">
              <ForecastBox view={view} />
              {!view.liveSessions ? (
                <p className="m-0 text-ink-muted" data-testid="territory-no-agents">
                  No agents at work. Start a session to see where it works.
                </p>
              ) : null}
              <CellPanel view={view} cell={panelCell} contest={panelContest} folder={shownFolder} layers={layers} />
              <PageEmblem tab="territory" large className="mt-auto self-center" />
            </aside>
          </div>
        </>
      )}
    </main>
  );
}

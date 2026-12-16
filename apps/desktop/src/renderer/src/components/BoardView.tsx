import { CircleAlert, ExternalLink, FolderGit2, Play, RefreshCw, Settings } from 'lucide-react';
import { Badge, Button, cx, EmptyState, Skeleton } from '@ade/ui';
import type { Board, BoardSettings, SessionState, WorkItem } from '@ade/contracts';
import { isTerminal, STATE_LABELS } from '@ade/session-core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { clickItem, columnState, emptySelection, keepListed, toggleColumn, type Selection } from '../lib/bulk-select.ts';
import { ItemTick, SelectionBar } from './BulkStart.tsx';
import { host, main } from '../lib/bridge.ts';
import { attempt, useStore } from '../lib/store.ts';
import { ConnectionGuide } from './ConnectionGuide.tsx';
import { inputClass } from './Modal.tsx';
import { Tooltip } from './Tooltip.tsx';

type BoardItem = Board['columns'][number]['items'][number];

/** The work item a board card stands for (boards carry no description; a single start does the same). */
const toWorkItem = (item: BoardItem, column: string, board: string): WorkItem => ({
  ref: item.ref,
  source: item.ref.startsWith('sc-') ? 'shortcut' : 'github',
  title: item.title,
  description: '',
  state: column,
  url: item.url,
  group: board,
});

/** CO-09: the Shortcut stories the user owns or a GitHub board, with a badge for every session on an item. */
/** Another workspace starts afresh: its board never shows, or saves, the settings of the one before. */
export const BoardView = ({ workspaceId }: { workspaceId: string }) => <WorkspaceBoard key={workspaceId} workspaceId={workspaceId} />;

function WorkspaceBoard({ workspaceId }: { workspaceId: string }) {
  const selectSession = useStore((s) => s.selectSession);
  const set = useStore((s) => s.set);
  const [settings, setSettings] = useState<BoardSettings | null>(null);
  const [board, setBoard] = useState<Board | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [repos, setRepos] = useState<{ current: string | null; repos: string[] } | null>(null);
  const [projects, setProjects] = useState<{ projects: { owner: string; number: number; title: string }[]; problem: string | null } | null>(null);
  const github = settings?.source === 'github';
  const repo = settings?.githubRepo ?? null;
  // CO-09: a GitHub board needs a repository first; nothing loads until one is chosen.
  const needsRepo = github && !repo;

  // Only the newest answer counts: a slow one for the board chosen before must not replace it.
  const loads = useRef(0);
  const load = useCallback(async () => {
    const mine = ++loads.current;
    setLoading(true);
    setProblem(null);
    try {
      const fresh = await host.call('board.get', { workspaceId });
      if (mine === loads.current) setBoard(fresh);
    } catch (err) {
      if (mine !== loads.current) return;
      setBoard(null);
      setProblem((err as Error).message);
    } finally {
      if (mine === loads.current) setLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => {
    void host.call('board.settings', { workspaceId }).then(setSettings);
  }, [workspaceId]);

  useEffect(() => {
    if (settings && !needsRepo) void load();
  }, [settings?.source, repo, settings?.githubProject, needsRepo, load]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!github || repos) return;
    void host.call('board.repositories', { workspaceId }).then(setRepos, () => setRepos({ current: null, repos: [] }));
  }, [github, repos, workspaceId]);

  useEffect(() => {
    setProjects(null);
    if (!github || !repo) return;
    let live = true;
    void host.call('board.projects', { repo }).then((p) => live && setProjects(p), (err: Error) => live && setProjects({ projects: [], problem: err.message }));
    return () => {
      live = false;
    };
  }, [github, repo]);

  // CO-15: ticked cards, by reference; cards with a session in progress stay unticked by "Select all".
  const [sel, setSel] = useState<Selection>(emptySelection);
  const cards = useMemo(() => {
    const m = new Map<string, WorkItem>();
    for (const col of board?.columns ?? []) for (const item of col.items) if (!m.has(item.ref)) m.set(item.ref, toWorkItem(item, col.name, board!.title));
    return m;
  }, [board]);
  const busy = useMemo(() => {
    const m = new Set<string>();
    for (const col of board?.columns ?? []) for (const item of col.items) if (item.sessions.some((x) => !isTerminal(x.state as SessionState))) m.add(item.ref);
    return m;
  }, [board]);
  useEffect(() => {
    if (board) setSel((cur) => keepListed(cur, new Set(cards.keys())));
  }, [board, cards]);
  const selected = [...sel.keys].flatMap((ref) => (cards.get(ref) ? [cards.get(ref)!] : []));

  const save = async (next: BoardSettings) => {
    if (next.source === 'github' && !next.githubRepo) setBoard(null);
    setSettings(next);
    await attempt(() => host.call('board.save', { workspaceId, settings: next }));
  };

  const chooseRepo = (value: string) => {
    const next = value.trim();
    if (!settings || next === (settings.githubRepo ?? '')) return;
    if (next && !/^[\w.-]+\/[\w.-]+$/.test(next)) return void useStore.getState().toast('Write the repository as owner/name.', 'danger');
    setBoard(null);
    void save({ ...settings, githubRepo: next || null, githubOwner: null, githubProject: null });
  };

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col gap-3">
      {settings ? (
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1 text-[12px] font-semibold text-ink-muted">
            Board
            <select value={settings.source} onChange={(e) => void save({ ...settings, source: e.target.value as BoardSettings['source'] })} className={inputClass}>
              <option value="shortcut">My Shortcut stories</option>
              <option value="github">GitHub project</option>
            </select>
          </label>
          {settings.source === 'github' ? (
            <>
              <label className="flex flex-col gap-1 text-[12px] font-semibold text-ink-muted">
                Repository
                <input
                  key={repo ?? ''}
                  list="ade-board-repos"
                  defaultValue={repo ?? ''}
                  placeholder={repos?.current ?? 'owner/name'}
                  onBlur={(e) => chooseRepo(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') chooseRepo(e.currentTarget.value);
                  }}
                  // Wide enough for the longest repository name offered (a text field does not size itself).
                  style={{ width: `calc(${Math.max(16, ...[repo ?? '', repos?.current ?? '', ...(repos?.repos ?? [])].map((r) => r.length))}ch + 2rem)` }}
                  className={cx(inputClass, 'max-w-full')}
                />
                <datalist id="ade-board-repos">
                  {(repos?.repos ?? []).map((r) => (
                    <option key={r} value={r} />
                  ))}
                </datalist>
              </label>
              {repo ? (
                <label className="flex flex-col gap-1 text-[12px] font-semibold text-ink-muted">
                  Project
                  <select
                    value={settings.githubOwner && settings.githubProject ? `${settings.githubOwner}/${settings.githubProject}` : ''}
                    onChange={(e) => {
                      const hit = projects?.projects.find((p) => `${p.owner}/${p.number}` === e.target.value);
                      void save({ ...settings, githubOwner: hit?.owner ?? null, githubProject: hit?.number ?? null });
                    }}
                    // No fixed width: a select is as wide as its longest option.
                    className={cx(inputClass, 'max-w-full')}
                  >
                    <option value="">Open issues and pull requests</option>
                    {(projects?.projects ?? []).map((p) => (
                      <option key={`${p.owner}/${p.number}`} value={`${p.owner}/${p.number}`}>
                        {p.title}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
            </>
          ) : null}
          <Button busy={loading} icon={<RefreshCw className="size-4" aria-hidden="true" />} disabled={loading || needsRepo} onClick={() => void load()}>
            Refresh
          </Button>
        </div>
      ) : null}
      {github && repo && projects?.problem ? <p className="m-0 text-[12px] text-ink-muted">{projects.problem}</p> : null}
      {needsRepo ? (
        <EmptyState
          icon={<FolderGit2 className="size-5" />}
          title="Choose a repository"
          body={repos?.current ? `Pick a repository above to see its board. This workspace is ${repos.current}.` : 'Pick a repository above to see its board.'}
          action={repos?.current ? <Button onClick={() => chooseRepo(repos.current!)}>Use {repos.current}</Button> : undefined}
        />
      ) : problem ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <EmptyState icon={<CircleAlert className="size-5" />} title="The board could not be loaded" body={problem} action={<Button icon={<Settings className="size-4" aria-hidden="true" />} onClick={() => set({ settingsOpen: true })}>Open settings</Button>} />
          {settings ? <ConnectionGuide key={settings.source} source={settings.source} onChecked={() => void load()} /> : null}
        </div>
      ) : board ? (
        <>
          <h2 className="m-0 text-[13px] font-semibold">{board.title}</h2>
          {board.columns.length === 0 ? <p className="m-0 text-ink-muted">No items on this board.</p> : null}
          {/* Columns that do not fit scroll sideways; each column scrolls its own cards, so the sideways scrollbar stays in view. */}
          <div className="flex min-h-0 min-w-0 flex-1 items-start gap-3 overflow-x-auto overflow-y-hidden pb-2" tabIndex={0} aria-label="Board columns">
            {board.columns.map((col) => {
              const order = col.items.map((i) => i.ref);
              const state = columnState(sel, order, busy);
              return (
              <section key={col.name} aria-label={col.name} className="flex max-h-full w-72 shrink-0 flex-col gap-2 overflow-y-auto rounded-[var(--radius)] bg-surface-sunken p-2">
                <div className="sticky -top-2 z-10 -mx-2 -mt-2 flex items-center gap-2 bg-surface-sunken px-3 pb-1 pt-2">
                  <h3 className="m-0 text-[12px] font-semibold text-ink-muted">
                    {col.name} · {col.items.length}
                  </h3>
                  {order.length ? (
                    <Button size="dense" variant="ghost" className="ml-auto" aria-label={state === 'all' ? `Clear the selection in ${col.name}` : `Select all in ${col.name}`} onClick={() => setSel((cur) => toggleColumn(cur, order, busy))}>
                      {state === 'all' ? 'Clear column' : 'Select all'}
                    </Button>
                  ) : null}
                </div>
                {col.items.map((item) => (
                  <article key={item.ref} className={cx('flex flex-col gap-1.5 rounded-[var(--radius)] border bg-surface p-2.5', sel.keys.has(item.ref) ? 'border-accent' : 'border-line')}>
                    <div className="flex items-center gap-2">
                      <ItemTick item={item} checked={sel.keys.has(item.ref)} onClick={(shift) => setSel((cur) => clickItem(cur, item.ref, order, shift))} />
                      <span className="font-mono text-[12px] text-ink-muted">{item.ref}</span>
                    </div>
                    <span className="font-semibold">{item.title}</span>
                    {busy.has(item.ref) ? <span className="text-[12px] text-ink-muted">Already has a session in progress</span> : null}
                    <div className="flex flex-wrap gap-1">
                      {item.sessions.map((s) => (
                        <button key={s.id} type="button" onClick={() => { selectSession(s.id); set({ tab: 'sessions' }); }} className="rounded-full">
                          <Tooltip label={s.title}><Badge tone="accent">
                            {STATE_LABELS[s.state as keyof typeof STATE_LABELS] ?? s.state}
                          </Badge></Tooltip>
                        </button>
                      ))}
                    </div>
                    <div className="flex gap-2">
                      <Button icon={<Play className="size-4" aria-hidden="true" />} size="dense" onClick={() => set({ newSession: { workItem: toWorkItem(item, col.name, board.title) } })}>
                        Start a session
                      </Button>
                      {item.url ? (
                        <Button icon={<ExternalLink className="size-4" aria-hidden="true" />} size="dense" variant="ghost" onClick={() => void attempt(() => main('main.openExternal', { url: item.url! }))}>
                          Open
                        </Button>
                      ) : null}
                    </div>
                  </article>
                ))}
              </section>
              );
            })}
          </div>
          <SelectionBar count={selected.length} onClear={() => setSel(emptySelection)} onStart={() => set({ bulkStart: { workItems: selected } })} />
        </>
      ) : (
        <Skeleton label="Loading the board" lines={4} />
      )}
    </div>
  );
}

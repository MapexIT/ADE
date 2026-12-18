import type { SentinelHomes, SentinelItem, SentinelProject, SentinelRepo } from '@ade/contracts';
import { Badge, Button, cx, Waiting } from '@ade/ui';
import { BookMarked, ChevronRight, CircleDot, Columns3, ExternalLink, FolderGit2, GitPullRequest, Lock, Radar, RefreshCw, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { host, main } from '../../lib/bridge.ts';
import { KIND_WORDS, listInput, matching, siteOf, START, stepOf, trailOf, useSentinel } from '../../lib/sentinel.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { inputClass } from '../Modal.tsx';
import { Tooltip } from '../Tooltip.tsx';

const KIND_ICONS: Record<SentinelItem['kind'], LucideIcon> = { issue: CircleDot, pull: GitPullRequest, draft: Columns3, story: BookMarked };
const TITLES = { source: 'Where is it?', kind: 'What do you want to watch?', place: 'Where is it?', item: 'Which one?' } as const;

type Loaded<T> = { state: 'loading' } | { state: 'failed'; why: string } | { state: 'ready'; rows: T[] };

/** A list from the host that starts over when `key` changes; a late answer for an older key is dropped. */
function useRows<T>(key: string | null, load: () => Promise<T[]>): [Loaded<T>, () => void] {
  const [data, setData] = useState<Loaded<T>>({ state: 'loading' });
  const [round, setRound] = useState(0);
  const latest = useRef(load);
  latest.current = load;
  useEffect(() => {
    if (key === null) return;
    let stale = false;
    setData({ state: 'loading' });
    latest.current().then(
      (rows) => !stale && setData({ state: 'ready', rows }),
      (err: Error) => !stale && setData({ state: 'failed', why: err.message }),
    );
    return () => {
      stale = true;
    };
  }, [key, round]);
  return [data, () => setRound((n) => n + 1)];
}

function BigChoice({ icon: Icon, title, body, onClick }: { icon: LucideIcon; title: string; body: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex min-h-24 flex-1 basis-56 items-center gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 text-left transition-[border-color,background-color] duration-[var(--motion)] hover:border-accent/60 hover:bg-surface-raised"
    >
      <Icon className="size-7 shrink-0 text-accent-soft" aria-hidden="true" />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="text-[15px] font-semibold">{title}</span>
        <span className="text-ink-muted">{body}</span>
      </span>
      <ChevronRight className="size-5 shrink-0 text-ink-muted group-hover:text-ink" aria-hidden="true" />
    </button>
  );
}

/** A filtered list with its loading, failed and empty states. */
function Rows<T>({ data, again, label, empty, textOf, keyOf, children }: { data: Loaded<T>; again: () => void; label: string; empty: string; textOf: (row: T) => string; keyOf: (row: T) => string; children: (row: T) => ReactNode }) {
  const [query, setQuery] = useState('');
  if (data.state === 'loading') return <Waiting className="p-6">{`Loading ${label.toLowerCase()}`}</Waiting>;
  if (data.state === 'failed') {
    return (
      <div role="alert" className="flex flex-col items-start gap-3 rounded-[var(--radius-card)] border border-danger-line bg-danger-tint p-4">
        <span>{data.why}</span>
        <Button size="dense" icon={<RefreshCw className="size-4" aria-hidden="true" />} onClick={again}>
          Try again
        </Button>
      </div>
    );
  }
  const shown = matching(data.rows, query, textOf);
  return (
    <>
      <div className="flex gap-2">
        <input type="search" autoFocus aria-label={`Filter ${label.toLowerCase()}`} placeholder={`Filter ${label.toLowerCase()}`} value={query} onChange={(e) => setQuery(e.target.value)} className={cx(inputClass, 'flex-1')} />
        <Tooltip label="Load the list again">
          <Button size="icon" className="size-11 min-h-11 min-w-11" aria-label="Load the list again" icon={<RefreshCw className="size-4" aria-hidden="true" />} onClick={again} />
        </Tooltip>
      </div>
      {shown.length ? (
        <ul aria-label={label} className="m-0 flex min-h-0 flex-1 list-none flex-col gap-1.5 overflow-auto p-0 pb-2">
          {shown.map((r) => (
            <li key={keyOf(r)}>{children(r)}</li>
          ))}
        </ul>
      ) : (
        <p className="m-0 py-6 text-center text-ink-muted">{data.rows.length ? 'Nothing matches the filter.' : empty}</p>
      )}
    </>
  );
}

const rowClass = (on = false) =>
  cx(
    'flex min-h-12 w-full items-center gap-3 rounded-[var(--radius)] border px-3 py-2 text-left transition-[border-color,background-color] duration-[var(--motion)]',
    on ? 'border-accent bg-accent-tint' : 'border-line bg-surface hover:border-line-strong hover:bg-surface-raised',
  );

/** CO-17: the way down to one item: platform, kind, repository or project, item; then the button that starts watching. */
export function Picker() {
  const path = useSentinel((s) => s.path);
  const go = useSentinel((s) => s.go);
  const watches = useSentinel((s) => s.watches);
  const [picked, setPicked] = useState<SentinelItem | null>(null);
  const step = stepOf(path);
  const trail = trailOf(path);
  const at = JSON.stringify(path);
  useEffect(() => setPicked(null), [at]);

  const [repos, reposAgain] = useRows<SentinelRepo>(step === 'place' && path.kind !== 'project' ? 'repos' : null, () => host.call('sentinel.repos', {}));
  const [projects, projectsAgain] = useRows<SentinelProject>(step === 'place' && path.kind === 'project' ? 'projects' : null, () => host.call('sentinel.projects', {}));
  const [items, itemsAgain] = useRows<SentinelItem>(step === 'item' ? at : null, () => host.call('sentinel.items', listInput(path)!));
  const watched = new Set(watches?.flatMap((w) => (w.stopping ? [] : [w.url])));

  return (
    <section aria-label="Choose what to watch" className="flex h-full min-h-0 min-w-0 flex-1 flex-col gap-4 p-5">
      <nav aria-label="Steps" className="-ml-3 flex flex-wrap items-center gap-1">
        <Button size="dense" variant="ghost" aria-current={trail.length ? undefined : 'step'} onClick={() => go(START)}>
          All platforms
        </Button>
        {trail.map((t, i) => (
          <span key={t.label} className="flex items-center gap-1">
            <ChevronRight className="size-4 text-ink-muted" aria-hidden="true" />
            <Button size="dense" variant="ghost" aria-current={i === trail.length - 1 ? 'step' : undefined} className={i === trail.length - 1 ? 'text-ink' : undefined} onClick={() => go(t.path)}>
              {t.label}
            </Button>
          </span>
        ))}
      </nav>
      <h2 className="m-0 text-[16px] font-semibold">{TITLES[step]}</h2>

      {step === 'source' ? (
        <div className="flex flex-wrap gap-4">
          <BigChoice icon={FolderGit2} title="GitHub" body="Issues, pull requests and project items" onClick={() => go({ ...START, source: 'github' })} />
          <BigChoice icon={BookMarked} title="Shortcut" body="The stories you own" onClick={() => go({ ...START, source: 'shortcut' })} />
        </div>
      ) : null}
      {step === 'kind' ? (
        <div className="flex flex-wrap gap-4">
          <BigChoice icon={CircleDot} title="An issue" body="New comments and edits start a session" onClick={() => go({ ...path, kind: 'issue' })} />
          <BigChoice icon={GitPullRequest} title="A pull request" body="Also failing CI and merge conflicts" onClick={() => go({ ...path, kind: 'pull' })} />
          <BigChoice icon={Columns3} title="A project item" body="An issue, pull request or draft from a GitHub project" onClick={() => go({ ...path, kind: 'project' })} />
        </div>
      ) : null}
      {step === 'place' && path.kind !== 'project' ? (
        <Rows data={repos} again={reposAgain} label="Repositories" empty="Your GitHub login shows no repositories." textOf={(r) => r.name} keyOf={(r) => r.name}>
          {(r) => (
            <button type="button" className={rowClass()} onClick={() => go({ ...path, place: { id: r.name, name: r.name } })}>
              <FolderGit2 className="size-4 shrink-0 text-accent-soft" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{r.name}</span>
              {r.private ? <Lock className="size-3.5 shrink-0 text-ink-muted" role="img" aria-label="Private" /> : null}
              {r.open ? <Badge tone="accent">Open in ADE</Badge> : null}
              <ChevronRight className="size-4 shrink-0 text-ink-muted" aria-hidden="true" />
            </button>
          )}
        </Rows>
      ) : null}
      {step === 'place' && path.kind === 'project' ? (
        <Rows data={projects} again={projectsAgain} label="Projects" empty="Your GitHub login shows no open projects." textOf={(p) => `${p.title} ${p.owner}`} keyOf={(p) => p.id}>
          {(p) => (
            <button type="button" className={rowClass()} onClick={() => go({ ...path, place: { id: p.id, name: p.title } })}>
              <Columns3 className="size-4 shrink-0 text-accent-soft" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{p.title}</span>
              <span className="text-ink-muted">{p.owner}</span>
              <ChevronRight className="size-4 shrink-0 text-ink-muted" aria-hidden="true" />
            </button>
          )}
        </Rows>
      ) : null}
      {step === 'item' ? (
        <>
          <Rows key={at} data={items} again={itemsAgain} label={path.source === 'shortcut' ? 'Your stories' : 'Items'} empty={path.source === 'shortcut' ? 'You own no open stories.' : 'Nothing is open here.'} textOf={(i) => `${i.ref} ${i.title} ${i.state}`} keyOf={(i) => i.url}>
            {(i) => {
              const Icon = KIND_ICONS[i.kind];
              const on = picked?.url === i.url;
              return (
                <button type="button" aria-pressed={on} disabled={watched.has(i.url)} className={cx(rowClass(on), 'disabled:opacity-60')} onClick={() => setPicked(on ? null : i)}>
                  <Icon className="size-4 shrink-0 text-accent-soft" role="img" aria-label={KIND_WORDS[i.kind]} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate font-semibold">{i.title}</span>
                    <span className="truncate text-[12px] text-ink-muted">
                      {i.ref} · {i.state}
                    </span>
                  </span>
                  {watched.has(i.url) ? <Badge tone="ok">Watched</Badge> : null}
                </button>
              );
            }}
          </Rows>
          {picked ? <WatchBar key={picked.url} item={picked} onDone={() => setPicked(null)} /> : null}
        </>
      ) : null}
    </section>
  );
}

/** The chosen item: which repository a session for it works in, and the button that puts the Sentinel on. */
function WatchBar({ item, onDone }: { item: SentinelItem; onDone: () => void }) {
  const toast = useStore((s) => s.toast);
  const current = useStore((s) => s.workspaceId);
  const [homes, setHomes] = useState<SentinelHomes['workspaces'] | null>(null);
  const [home, setHome] = useState('');
  const [busy, setBusy] = useState(false);
  const id = useId();
  useEffect(() => {
    let stale = false;
    void attempt(() => host.call('sentinel.homes', { repo: item.repo })).then((h) => {
      if (stale || !h) return;
      const list = item.kind === 'pull' ? h.workspaces.filter((w) => w.matches) : h.workspaces;
      setHomes(list);
      setHome((list.find((w) => w.matches) ?? (item.repo ? undefined : list.find((w) => w.id === current)))?.id ?? '');
    });
    return () => {
      stale = true;
    };
  }, [item, current]);
  const watch = async () => {
    setBusy(true);
    const done = await attempt(() => host.call('sentinel.watch', { item, workspaceId: home }));
    setBusy(false);
    if (!done) return;
    toast(`The Sentinel watches ${item.ref}.`);
    onDone();
  };
  const missing = homes && !homes.length;
  return (
    <div className="ade-fade-in flex shrink-0 flex-col gap-3 rounded-[var(--radius-card)] border border-accent/50 bg-surface-raised p-4">
      <div className="flex items-center gap-3">
        <span className="min-w-0 flex-1 truncate font-semibold">{item.title}</span>
        <Button size="dense" variant="ghost" icon={<ExternalLink className="size-4" aria-hidden="true" />} onClick={() => void attempt(() => main('main.openExternal', { url: item.url }))}>
          Open on {siteOf(item)}
        </Button>
      </div>
      {missing ? (
        <p className="m-0 text-ink-muted">{item.kind === 'pull' ? `Open a clone of ${item.repo} in ADE first: a session for a pull request starts on its branch.` : 'Open a repository in ADE first: a session for this item works in it.'}</p>
      ) : (
        <div className="flex flex-wrap items-end gap-3">
          <label htmlFor={id} className="flex min-w-48 flex-1 flex-col gap-1.5">
            <span className="text-[12px] text-ink-muted">Sessions for it work in</span>
            <select id={id} value={home} onChange={(e) => setHome(e.target.value)} className={inputClass}>
              <option value="" disabled>
                {homes ? 'Choose a repository' : 'Looking for its repository'}
              </option>
              {homes?.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </label>
          <Button variant="primary" busy={busy} disabled={!home} icon={<Radar className="size-4" aria-hidden="true" />} onClick={() => void watch()}>
            Put Sentinel on
          </Button>
        </div>
      )}
    </div>
  );
}

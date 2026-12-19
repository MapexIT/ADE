import { Check, FileInput, FolderGit2, FolderOpen, GitCommitHorizontal, Layers, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Badge, Button, cx, EmptyState, SectionLabel, ToggleButton } from '@ade/ui';
import { LINKED_LIMITS, LINKED_REMOTE_NOTE, type DiffText, type FileChange, type LinkedView, type Session } from '@ade/contracts';
import { givenTitle, isLive, isTerminal } from '@ade/session-core';
import { host, main } from '../../lib/bridge.ts';
import { languageOf } from '../../lib/format.ts';
import { EDITOR_OPTIONS } from '../../lib/monaco.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { linkedChipLabel, linkedDirectoriesText, linkedRepoState, linkOptions } from '../../lib/linked.ts';
import { SafeDiffEditor as DiffEditor } from '../SafeDiffEditor.tsx';
import { inputClass } from '../Modal.tsx';
import { Tooltip } from '../Tooltip.tsx';

const EMPTY: LinkedView = { repos: [], directories: null };

/**
 * ST-12: the session's own and linked repositories. Asked again as the session's events grow, but only for a session
 * that has links (most have none, and are asked once).
 */
export function useLinked(sessionId: string | null): LinkedView {
  const [view, setView] = useState<{ id: string | null; view: LinkedView }>({ id: null, view: EMPTY });
  const lastSeq = useStore((s) => (sessionId ? (s.views[sessionId]?.lastSeq ?? -1) : -1));
  const state = useStore((s) => (sessionId ? s.sessions[sessionId]?.state : undefined));
  const linked = view.id === sessionId && view.view.repos.length > 0;
  useEffect(() => {
    if (!sessionId) return;
    let live = true;
    void host.call('sessions.links', { sessionId }).then(
      (v) => live && setView({ id: sessionId, view: v }),
      () => live && setView({ id: sessionId, view: EMPTY }),
    );
    return () => {
      live = false;
    };
    // A session without links is asked once; one with links again as it changes.
  }, [sessionId, linked ? lastSeq : -1, linked ? state : undefined]); // eslint-disable-line react-hooks/exhaustive-deps
  return view.id === sessionId ? view.view : EMPTY;
}

/** ST-12: the header facts of a linked session: which repositories, and honestly how the agent was told about them. */
export function LinkedChip({ session }: { session: Session }) {
  const view = useLinked(session.id);
  if (!view.repos.length) return null;
  const told = linkedDirectoriesText(view);
  const folders = view.repos.filter((r) => r.position > 0).map((r) => `${r.name}: ${r.worktreePath ?? r.rootPath}`).join('\n');
  return (
    <>
      <Tooltip label="Linked repositories" description={`Each works in its own worktree on ${session.branch ?? 'the session branch'}.\n${folders}`}>
        <Badge tone="accent" tabIndex={0} data-testid="linked-chip">
          <Layers className="size-3.5" aria-hidden="true" />
          {linkedChipLabel(view)}
        </Badge>
      </Tooltip>
      {told ? (
        <Badge tone={view.directories === 'prompt' ? 'attention' : 'neutral'} data-testid="linked-directories">
          {told}
        </Badge>
      ) : null}
    </>
  );
}

/**
 * ST-12: New session's linked repositories: up to three local repositories from the open workspaces or a folder. A
 * folder is opened as a workspace first (so its Git guard applies) without switching to it.
 */
export function LinkedRepoPicker({ workspaceId, value, onChange, blocked }: { workspaceId: string | null; value: string[]; onChange: (ids: string[]) => void; blocked: string | null }) {
  const workspaces = useStore((s) => s.workspaces);
  const reload = useStore((s) => s.reloadWorkspaces);
  const options = useMemo(() => linkOptions(workspaces, workspaceId, value), [workspaces, workspaceId, value]);
  const [pick, setPick] = useState('');
  const pickable = options.filter((o) => o.reason === null);
  const full = value.length >= LINKED_LIMITS.repos;
  const add = (id: string) => {
    if (!id || value.includes(id) || full) return;
    onChange([...value, id]);
    setPick('');
  };
  const chooseFolder = async () => {
    const res = await attempt(() => main('main.pickDirectory', { title: 'Link a Git repository' }));
    if (!res?.path) return;
    const ws = await attempt(() => host.call('workspace.open', { path: res.path! }));
    if (!ws) return;
    await reload();
    if (ws.id === workspaceId) useStore.getState().toast('That is the session’s own repository.', 'danger');
    else if (ws.remote) useStore.getState().toast(LINKED_REMOTE_NOTE, 'danger');
    else add(ws.id);
  };
  return (
    <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0" data-testid="linked-picker">
      <legend className="mb-1.5 text-[12px] font-semibold text-ink-muted">Linked repositories (optional, up to {LINKED_LIMITS.repos})</legend>
      {value.map((id) => {
        const w = workspaces.find((x) => x.id === id);
        return (
          <div key={id} className="flex min-h-10 items-center gap-2 rounded-[var(--radius)] border border-accent bg-accent-tint px-3">
            <FolderGit2 className="size-4 shrink-0" aria-hidden="true" />
            <span className="flex min-w-0 flex-1 flex-col">
              <span>{w?.name ?? id}</span>
              <span className="truncate font-mono text-[12px] text-ink-muted">{w?.rootPath}</span>
            </span>
            <Tooltip label={`Remove ${w?.name ?? 'repository'}`}>
              <Button size="dense" variant="ghost" icon={<X className="size-4" aria-hidden="true" />} aria-label={`Remove ${w?.name ?? 'repository'}`} onClick={() => onChange(value.filter((x) => x !== id))} />
            </Tooltip>
          </div>
        );
      })}
      {blocked ? (
        <span className="text-[12px] text-ink-muted">{blocked}</span>
      ) : (
        <div className="flex flex-wrap items-center gap-1.5">
          <label htmlFor="ns-link" className="sr-only">
            Repository to link
          </label>
          <select id="ns-link" value={pick} disabled={full || !pickable.length} onChange={(e) => add(e.target.value)} className={cx(inputClass, 'min-w-0 flex-1')}>
            <option value="">{full ? `${LINKED_LIMITS.repos} linked, the most` : pickable.length ? 'Add an open repository…' : 'No other local repository is open'}</option>
            {options.map((o) => (
              <option key={o.id} value={o.id} disabled={o.reason !== null}>
                {o.reason ? `${o.name} (${o.reason.replace(/\.$/, '')})` : o.name}
              </option>
            ))}
          </select>
          <Button size="dense" icon={<FolderOpen className="size-4" aria-hidden="true" />} disabled={full} onClick={() => void chooseFolder()}>
            Choose folder…
          </Button>
        </div>
      )}
      <span className="text-[12px] text-ink-muted">
        Each gets its own worktree on this session’s branch, writable by the agent like the session’s own. {LINKED_REMOTE_NOTE}
      </span>
    </fieldset>
  );
}

/** ST-12: Review's repository switcher and Land all, above the review of a session with linked repositories. */
export function LinkedReviewBar({ session, view, position, onPosition, message }: { session: Session; view: LinkedView; position: number; onPosition: (p: number) => void; message: string }) {
  const ask = useStore((s) => s.ask);
  const [checking, setChecking] = useState(false);
  const busy = isLive(session.state);
  const landAll = async (mode: 'apply' | 'commit') => {
    setChecking(true);
    const check = await attempt(() => host.call('sessions.landAllCheck', { sessionId: session.id, mode }));
    setChecking(false);
    if (!check) return;
    if (!check.ok) {
      useStore.getState().toast(`${check.summary} Nothing was changed.`, 'danger');
      return;
    }
    ask({
      title: mode === 'apply' ? 'Apply every repository to its checkout?' : 'Commit every repository on its session branch?',
      sessionId: session.id,
      body: `${check.summary} ${mode === 'apply' ? 'The changes are written into each checkout as uncommitted changes.' : `Each is committed on ${session.branch ?? 'its session branch'}.`} If one fails anyway, ADE says which landed and which did not. The session ends when every repository has landed.`,
      confirmLabel: mode === 'apply' ? 'Apply all' : 'Commit all',
      onConfirm: () =>
        void attempt(() => host.call('sessions.landAll', { sessionId: session.id, mode, ...(message.trim() ? { message: message.trim() } : {}) })).then((r) => {
          if (r) useStore.getState().toast(r.summary, r.notLanded.length ? 'danger' : undefined);
        }),
    });
  };
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface px-4 py-2" data-testid="linked-review-bar">
      <span role="group" aria-label="Repository" className="flex flex-wrap gap-1">
        {view.repos.map((r) => (
          <ToggleButton key={r.position} pressed={position === r.position} onClick={() => onPosition(r.position)} icon={<FolderGit2 className="size-4" aria-hidden="true" />}>
            {r.name}
            <span className="ml-1 text-[12px] text-ink-muted">{r.position === 0 ? 'this repository' : linkedRepoState(r)}</span>
            {r.position === 0 && r.landed ? <span className="ml-1 text-[12px] text-ink-muted">{linkedRepoState(r)}</span> : null}
          </ToggleButton>
        ))}
      </span>
      <span className="ml-auto flex flex-wrap items-center gap-1.5">
        <span className="text-[12px] text-ink-muted">{busy ? 'Wait for the turn to finish before landing.' : 'Land all checks every repository first.'}</span>
        <Tooltip label="Apply all" description="Checks every repository (clean checkout, no conflicts), then applies each one. Nothing lands unless every check passes.">
          <Button size="dense" busy={checking} disabled={busy || checking} icon={<FileInput className="size-4" aria-hidden="true" />} onClick={() => void landAll('apply')}>
            Apply all
          </Button>
        </Tooltip>
        <Tooltip label="Commit all" description="Checks every repository, then commits each one on its session branch.">
          <Button size="dense" variant="primary" busy={checking} disabled={busy || checking} icon={<GitCommitHorizontal className="size-4" aria-hidden="true" />} onClick={() => void landAll('commit')}>
            Commit all
          </Button>
        </Tooltip>
      </span>
    </div>
  );
}

/** ST-12: Review of one linked repository: its changed files across all turns, the diff, and landing it alone. */
export function LinkedRepoReview({ session, view, position }: { session: Session; view: LinkedView; position: number }) {
  const ask = useStore((s) => s.ask);
  const repo = view.repos.find((r) => r.position === position) ?? null;
  const [changes, setChanges] = useState<FileChange[] | null>(null);
  const [leftOut, setLeftOut] = useState<ReadonlySet<string>>(new Set());
  const [active, setActive] = useState<string | null>(null);
  const [diff, setDiff] = useState<DiffText | null>(null);
  const [message, setMessage] = useState('');
  const lastSeq = useStore((s) => s.views[session.id]?.lastSeq ?? -1);
  const load = useCallback(() => {
    if (!repo || repo.missing) return setChanges([]);
    void attempt(() => host.call('sessions.changes', { sessionId: session.id, turnIndex: null, repo: position })).then((c) => setChanges(c ?? []));
  }, [session.id, position, repo]);
  useEffect(() => {
    setLeftOut(new Set());
    setActive(null);
    setChanges(null);
  }, [session.id, position]);
  useEffect(load, [load, lastSeq, session.state]);
  useEffect(() => {
    if (!changes) return;
    setActive((a) => (a && changes.some((c) => c.path === a) ? a : (changes[0]?.path ?? null)));
  }, [changes]);
  useEffect(() => {
    if (!active) return setDiff(null);
    let live = true;
    void attempt(() => host.call('sessions.diff', { sessionId: session.id, path: active, turnIndex: null, repo: position })).then((d) => live && setDiff(d ?? null));
    return () => {
      live = false;
    };
  }, [session.id, position, active, changes]);
  if (!repo) return null;
  const files = (changes ?? []).map((c) => c.path).filter((p) => !leftOut.has(p));
  const cannotLand = isLive(session.state) || isTerminal(session.state) || !files.length || !!repo.landed || repo.missing;
  const land = (mode: 'apply' | 'commit') =>
    ask({
      title: mode === 'apply' ? `Apply ${files.length} file(s) to ${repo.name}?` : `Commit ${files.length} file(s) in ${repo.name} on ${repo.branch}?`,
      sessionId: session.id,
      body: `${mode === 'apply' ? `The selected changes are written into ${repo.rootPath} as uncommitted changes.` : 'The selected files are committed on the session branch with your Git identity.'} The session goes on until every repository with changes has landed.`,
      confirmLabel: mode === 'apply' ? 'Apply to its checkout' : 'Commit to branch',
      onConfirm: () =>
        void attempt(() => host.call('sessions.land', { sessionId: session.id, mode, files, repo: position, ...(message.trim() ? { message: message.trim() } : {}) })).then(
          (res) => res && useStore.getState().toast(res.how === 'three-way' ? `${repo.name} landed with a three-way merge.` : `${repo.name} landed.`),
        ),
    });
  return (
    <div className="flex min-h-0 flex-1 flex-wrap" data-testid="linked-repo-review">
      <aside aria-label={`Changed files in ${repo.name}`} className="flex min-h-0 w-(--rail) flex-col gap-2 overflow-auto border-r border-line bg-surface p-4">
        <SectionLabel>
          {repo.name} · {(changes ?? []).length} files · all turns · computed from Git
        </SectionLabel>
        <span className="font-mono text-[12px] break-all text-ink-muted">{repo.worktreePath}</span>
        {(changes ?? []).map((c) => (
          <div key={c.path} className={cx('flex flex-col gap-1.5 rounded-[var(--radius)] border p-2.5', active === c.path ? 'border-2 border-accent bg-accent-tint' : 'border-line')}>
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={!leftOut.has(c.path)}
                onChange={(e) =>
                  setLeftOut((cur) => {
                    const next = new Set(cur);
                    if (e.target.checked) next.delete(c.path);
                    else next.add(c.path);
                    return next;
                  })
                }
                className="size-5 accent-[var(--accent)]"
                aria-label={`Include ${c.path}`}
              />
              <button type="button" onClick={() => setActive(c.path)} className="min-w-0 flex-1 text-left font-mono text-[12px] break-all hover:underline">
                {c.path}
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5 text-[12px]">
              <span className="text-accent-soft">+{c.additions}</span>
              <span className="text-danger">-{c.deletions}</span>
              <Badge>{c.status}</Badge>
            </div>
          </div>
        ))}
        {changes === null ? <p className="m-0 text-ink-muted">Reading the changes…</p> : changes.length === 0 ? <p className="m-0 text-ink-muted">{repo.missing ? 'Its worktree is missing.' : 'No changes in this repository.'}</p> : null}
        <span className="text-[12px] text-ink-muted">A linked repository is reviewed across all turns: per-turn diffs, trace and checks cover the session’s own repository.</span>
      </aside>
      <main className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 p-4">
        {active && diff ? (
          <>
            <span className="font-mono font-medium">{active}</span>
            <div className="min-h-64 flex-1 overflow-hidden rounded-[var(--radius)] border border-line">
              {diff.binary ? (
                <EmptyState icon={<FolderGit2 className="size-5" />} title="Binary file" body="Binary changes cannot be shown as text. They land like any other file." />
              ) : (
                <DiffEditor theme="ade-dark" original={diff.oldText} modified={diff.newText} language={languageOf(active)} options={{ ...EDITOR_OPTIONS, readOnly: true, originalEditable: false }} />
              )}
            </div>
          </>
        ) : (
          <EmptyState icon={<FolderGit2 className="size-5" />} title={repo.landed ? `${repo.name} has landed` : 'Select a file'} body={repo.landed ? linkedRepoState(repo) : 'Pick a changed file to see its diff against the base commit.'} />
        )}
        <div className="flex flex-wrap items-center gap-2 rounded-[var(--radius)] border border-line bg-surface p-3">
          <span className="font-semibold">
            Land {files.length} of {(changes ?? []).length} files in {repo.name}
          </span>
          <span className="text-ink-muted" data-testid="linked-land-note">
            {repo.landed ? `${repo.name} has landed.` : isLive(session.state) ? 'Wait for the turn to finish before landing.' : 'Nothing lands without one of these actions.'}
          </span>
          <label htmlFor="linked-commit-msg" className="sr-only">
            Commit message
          </label>
          <input id="linked-commit-msg" value={message} onChange={(e) => setMessage(e.target.value)} placeholder={`Commit message (default: ${givenTitle(session)})`} className={cx(inputClass, 'min-w-64 flex-1')} />
          <div className="flex w-full flex-wrap justify-end gap-2">
            <Button icon={<FileInput className="size-4" aria-hidden="true" />} disabled={cannotLand} onClick={() => land('apply')}>
              Apply to its checkout
            </Button>
            <Button icon={<GitCommitHorizontal className="size-4" aria-hidden="true" />} variant="primary" disabled={cannotLand} onClick={() => land('commit')}>
              Commit to branch
            </Button>
          </div>
        </div>
      </main>
    </div>
  );
}

/** ST-12: shown in the session's own review once it landed while linked repositories are still to land. */
export function PrimaryLandedNote({ view }: { view: LinkedView }) {
  const own = view.repos.find((r) => r.position === 0);
  if (!own?.landed) return null;
  const left = view.repos.filter((r) => r.position > 0 && !r.landed).map((r) => r.name);
  return (
    <p className="m-0 flex items-center gap-2 border-b border-line bg-surface px-4 py-2 text-ink-muted" role="status">
      <Check className="size-4" aria-hidden="true" />
      {own.name} has landed ({linkedRepoState(own).toLowerCase()}).{left.length ? ` Still to land: ${left.join(', ')}.` : ''}
    </p>
  );
}

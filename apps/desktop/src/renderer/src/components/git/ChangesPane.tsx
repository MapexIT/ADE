import type { GitFileStatus, GitWorkingDiff } from '@ade/contracts';
import { Button, cx, EmptyState, Waiting } from '@ade/ui';
import { Check, CircleCheck, GitCommitHorizontal, Minus, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { host } from '../../lib/bridge.ts';
import { openForm, plural, sideWords, useGitPage } from '../../lib/git-page.ts';
import { attempt } from '../../lib/store.ts';
import { Tooltip } from '../Tooltip.tsx';
import { workingFileEntries } from './actions.ts';
import { discardForm, identityForm } from './forms.ts';
import { checkClass } from './GitFormDialog.tsx';
import { MenuButton, openMenu } from './GitMenu.tsx';
import { LineDiff } from './LineDiff.tsx';
import { GitSessionBlame } from '../landings/SessionBlame.tsx';

const WORDS: Record<string, string> = { A: 'new', M: 'changed', D: 'deleted', R: 'renamed', C: 'copied', T: 'type changed', '?': 'new' };
type Side = 'staged' | 'unstaged';

/** Messages being written, per folder, so looking at a commit or another page does not lose one. */
const drafts = new Map<string, string>();

/** HI-18: the folder's uncommitted changes: resolve, stage, discard and commit, by file, hunk or line. */
export function ChangesPane() {
  const state = useGitPage((s) => s.state);
  const running = useGitPage((s) => s.running);
  const { run } = useGitPage.getState();
  const [open, setOpen] = useState<{ path: string; side: Side } | null>(null);
  if (!state) return <Waiting className="m-3">Reading the changes…</Waiting>;
  const conflicts = state.files.filter((f) => f.conflict);
  const staged = state.files.filter((f) => f.staged);
  const unstaged = state.files.filter((f) => f.unstaged);
  const off = !!running || !!state.blocked;
  const has = (o: typeof open) => !!o && (o.side === 'staged' ? staged : [...conflicts, ...unstaged]).some((f) => f.path === o.path);
  const first = conflicts[0] ?? unstaged[0];
  // A file that moved to the other side (it was staged) stays open there.
  const other = open && { path: open.path, side: open.side === 'staged' ? ('unstaged' as const) : ('staged' as const) };
  const current = has(open) ? open! : has(other) ? other! : first ? { path: first.path, side: 'unstaged' as const } : staged[0] ? { path: staged[0].path, side: 'staged' as const } : null;
  const file = current && state.files.find((f) => f.path === current.path);
  const sides = sideWords(state.operation);

  const row = (f: GitFileStatus, side: Side) => {
    const letter = f.conflict ? '!' : side === 'staged' ? f.staged! : f.unstaged!;
    const at = current?.path === f.path && current.side === side;
    return (
      <li key={f.path} className={cx('flex items-center rounded-[var(--radius-small)] hover:bg-surface-raised', at && 'bg-accent-tint')} onContextMenu={(e) => openMenu(e, `Actions for ${f.path}`, workingFileEntries(f))}>
        <button type="button" aria-current={at ? 'true' : undefined} onClick={() => setOpen({ path: f.path, side })} className="flex min-h-7 min-w-0 flex-1 items-center gap-2 rounded-[var(--radius-small)] px-1.5 text-left text-[12px]">
          <span aria-hidden="true" className="w-3 shrink-0 font-mono text-accent-soft">{letter === '?' ? 'A' : letter}</span>
          <Tooltip label={f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}>
            <span className="min-w-0 flex-1 truncate font-mono">{f.path}</span>
          </Tooltip>
          <span className="shrink-0 text-ink-muted">{f.conflict ?? WORDS[letter]}</span>
        </button>
        {f.conflict ? null : (
          <Tooltip label={side === 'staged' ? 'Unstage' : 'Stage'}>
            <Button size="icon" variant="ghost" aria-label={`${side === 'staged' ? 'Unstage' : 'Stage'} ${f.path}`} disabled={off} className="!size-7 !min-h-7 !min-w-7" onClick={() => void run({ kind: side === 'staged' ? 'unstage' : 'stage', paths: [f.path] })}>
              {side === 'staged' ? <Minus className="size-4" aria-hidden="true" /> : <Plus className="size-4" aria-hidden="true" />}
            </Button>
          </Tooltip>
        )}
        <MenuButton label={`Actions for ${f.path}`} entries={() => workingFileEntries(f)} />
      </li>
    );
  };

  return (
    <section aria-label="Changes" className="flex h-full min-h-0 min-w-0 flex-col gap-2">
      <div className="flex max-h-[38%] min-h-24 shrink-0 flex-col gap-2 overflow-auto rounded-[var(--radius)] border border-line bg-surface-sunken p-2">
        {conflicts.length ? (
          <Group title="Conflicts" count={conflicts.length}>
            {conflicts.map((f) => row(f, 'unstaged'))}
          </Group>
        ) : null}
        <Group
          title="Staged"
          count={staged.length}
          empty="Nothing staged. Stage what goes in the next commit."
          actions={
            staged.length ? (
              <Button size="dense" variant="ghost" className="!min-h-7 !px-2 !text-[12px]" disabled={off} onClick={() => void run({ kind: 'unstage', paths: [] })}>
                Unstage all
              </Button>
            ) : null
          }
        >
          {staged.map((f) => row(f, 'staged'))}
        </Group>
        <Group
          title="Not staged"
          count={unstaged.length}
          empty="No other changes."
          actions={
            unstaged.length ? (
              <>
                <Button size="dense" variant="ghost" className="!min-h-7 !px-2 !text-[12px]" disabled={off} onClick={() => openForm(discardForm(unstaged.map((f) => f.path)))}>
                  Discard all…
                </Button>
                <Tooltip label={conflicts.length ? 'Resolve the conflicts first: staging a file marks it as resolved.' : null}>
                  <Button size="dense" variant="ghost" className="!min-h-7 !px-2 !text-[12px]" disabled={off || conflicts.length > 0} onClick={() => void run({ kind: 'stage', paths: [] })}>
                    Stage all
                  </Button>
                </Tooltip>
              </>
            ) : null
          }
        >
          {unstaged.map((f) => row(f, 'unstaged'))}
        </Group>
        {state.filesTruncated ? <p className="m-0 text-[12px] text-ink-muted">Showing the first {state.files.length} files. Stage all and Commit still take every file.</p> : null}
      </div>

      {file && current ? (
        file.conflict ? (
          <div className="flex min-h-0 flex-1 flex-col gap-2">
            <div role="group" aria-label={`Resolve ${file.path}`} className="flex flex-wrap items-center gap-2 text-[12px]">
              <span className="w-full min-w-0 truncate font-mono">{file.path}</span>
              <Button size="dense" disabled={off} onClick={() => void run({ kind: 'resolve', paths: [file.path], side: 'ours' })}>{sides.ours}</Button>
              <Button size="dense" disabled={off} onClick={() => void run({ kind: 'resolve', paths: [file.path], side: 'theirs' })}>{sides.theirs}</Button>
              <Tooltip label="After you edited the file and took the conflict markers out">
                <Button size="dense" disabled={off} icon={<Check className="size-4" aria-hidden="true" />} onClick={() => void run({ kind: 'resolve', paths: [file.path], side: 'as-is' })}>
                  Mark as resolved
                </Button>
              </Tooltip>
            </div>
            <WorkingDiff file={file} side="unstaged" off />
          </div>
        ) : (
          <WorkingDiff file={file} side={current.side} off={off} />
        )
      ) : (
        <EmptyState icon={<CircleCheck className="size-5" />} title="No uncommitted changes" body="Edit a file, or pick a commit in the graph to see what it changed." />
      )}
      <CommitBox key={state.worktree} staged={staged.length} changed={unstaged.filter((f) => f.unstaged !== '?').length} conflicts={conflicts.length} off={off} />
    </section>
  );
}

function Group({ title, count, actions, empty, children }: { title: string; count: number; actions?: ReactNode; empty?: string; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <div className="flex min-h-7 items-center gap-1 px-1.5">
        <h3 className="m-0 flex-1 text-[12px] font-semibold text-ink-muted">
          {title} <span className="font-normal tabular-nums">{count}</span>
        </h3>
        {actions}
      </div>
      <ul aria-label={title} className="m-0 list-none p-0">
        {count ? children : <li className="px-1.5 text-[12px] text-ink-muted">{empty}</li>}
      </ul>
    </section>
  );
}

function WorkingDiff({ file, side, off }: { file: GitFileStatus; side: Side; off: boolean }) {
  const state = useGitPage((s) => s.state);
  const { run } = useGitPage.getState();
  const [loaded, setLoaded] = useState<{ key: string; diff?: GitWorkingDiff; error?: string } | null>(null);
  const key = `${state?.worktree}:${side}:${file.path}`;
  // Every reload of the state may mean the file changed on disk, so its diff is read again with it.
  useEffect(() => {
    let live = true;
    const { workspaceId, worktree } = useGitPage.getState();
    if (!workspaceId) return;
    host.call('git.workingDiff', { workspaceId, worktree, path: file.path, oldPath: side === 'staged' ? file.oldPath : null, staged: side === 'staged' }).then(
      (diff) => live && setLoaded({ key, diff }),
      (err: Error) => live && setLoaded({ key, error: err.message }),
    );
    return () => {
      live = false;
    };
  }, [key, file, side, state]);
  const now = loaded?.key === key ? loaded : null;
  const pick = !off && !file.conflict && !file.submodule && file.unstaged !== '?' && !(side === 'staged' && file.staged === 'R');
  return (
    <section aria-label="File diff" className="flex min-h-24 min-w-0 flex-1 flex-col gap-2">
      <div className="flex items-center gap-2 text-[12px]">
        <Tooltip label={file.path}>
          <span className="min-w-0 flex-1 truncate font-mono">{file.path}</span>
        </Tooltip>
        <GitSessionBlame path={file.unstaged === 'D' || file.staged === 'D' ? null : file.path} />
      </div>
      <div role="region" aria-label={`Diff of ${file.path}`} className="flex min-h-0 flex-1 flex-col">
        {!now ? (
          <Waiting className="m-3">Loading the diff…</Waiting>
        ) : now.error ? (
          <p role="alert" className="m-3">This diff could not be read: {now.error}</p>
        ) : now.diff!.tooLarge || now.diff!.binary ? (
          <p className="m-3 text-ink-muted">Binary or very large file; no text diff. You can still stage it as a whole.</p>
        ) : !now.diff!.patch.includes('\n@@') ? (
          <p className="m-3 text-ink-muted">{file.unstaged === '?' ? 'An empty new file.' : 'Only its name, mode or line endings changed.'}</p>
        ) : (
          <LineDiff
            diff={now.diff!}
            side={side}
            pick={pick}
            disabled={off}
            onLines={(action, lines) => void run({ kind: 'lines', path: file.path, action, diffId: now.diff!.id, lines })}
          />
        )}
      </div>
    </section>
  );
}

function CommitBox({ staged, changed, conflicts, off }: { staged: number; changed: number; conflicts: number; off: boolean }) {
  const state = useGitPage((s) => s.state)!;
  const { run, workspaceId } = useGitPage.getState();
  const [message, setMessage] = useState(() => drafts.get(state.worktree) ?? '');
  const [amend, setAmend] = useState(false);
  const [more, setMore] = useState(false);
  const [extra, setExtra] = useState({ signoff: false, noVerify: false, allowEmpty: false });
  const write = (m: string) => {
    drafts.set(state.worktree, m);
    setMessage(m);
  };
  // Nothing staged: the button commits every change to files Git tracks, and says so.
  const all = !staged && !amend && changed > 0 && !extra.allowEmpty;
  const merging = state.operation && state.operation.kind !== 'bisect';
  const why = conflicts ? 'Resolve the conflicts first.' : !message.trim() && !amend ? 'Write a message first.' : !staged && !all && !amend && !extra.allowEmpty && !merging ? 'Stage something first.' : null;
  const subject = message.split('\n')[0]!.length;

  const toggleAmend = async (on: boolean) => {
    setAmend(on);
    if (!on || message.trim() || !state.head || !workspaceId) return;
    const last = await attempt(() => host.call('git.commit', { workspaceId, hash: state.head! }));
    if (last) write(last.message);
  };
  const commit = async () => {
    if (why || off) return;
    const r = await run({ kind: 'commit', message, amend, all, ...extra }, amend ? 'Amending' : 'Committing');
    if (r?.status !== 'done') return;
    if (drafts.get(state.worktree) === message || !drafts.has(state.worktree)) write(''); // unless the next one was begun meanwhile
    setAmend(false);
    setExtra({ signoff: false, noVerify: false, allowEmpty: false });
  };
  return (
    <form
      aria-label="Commit"
      className="flex shrink-0 flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void commit();
      }}
    >
      <textarea aria-label="Commit message" rows={3} value={message} placeholder={`Commit to ${state.branch ?? 'no branch'}: a short summary, then an empty line and the details`} onChange={(e) => write(e.target.value)} className="w-full resize-y rounded-[var(--radius)] border border-line-control bg-surface-sunken px-3 py-2 text-[13px] placeholder:text-ink-muted focus:border-accent focus:outline-none" />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[12px]">
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={amend} disabled={!state.head || !!merging} onChange={(e) => void toggleAmend(e.target.checked)} className={checkClass} />
          Amend the last commit
        </label>
        <Button size="dense" variant="ghost" aria-expanded={more} className="!min-h-7 !px-2 !text-[12px]" onClick={() => setMore(!more)}>
          Options
        </Button>
        {subject > 72 ? <span className="text-ink-muted">First line: {subject} characters; 72 or fewer reads best</span> : null}
        <span className="ml-auto flex items-center gap-2">
          {!state.identity.name || !state.identity.email ? (
            <Button size="dense" onClick={() => openForm(identityForm(state))}>
              Set name and email
            </Button>
          ) : null}
          <Tooltip label={why ?? (all ? 'Nothing is staged, so this commits every change to files Git knows. New files are left out.' : null)}>
            <Button type="submit" variant="primary" size="dense" disabled={off || !!why} icon={<GitCommitHorizontal className="size-4" aria-hidden="true" />}>
              {amend ? 'Amend' : all ? `Commit all ${plural(changed, 'change')}` : staged ? `Commit ${plural(staged, 'file')}` : 'Commit'}
            </Button>
          </Tooltip>
        </span>
      </div>
      {more ? (
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12px]">
          {(
            [
              ['signoff', 'Add a Signed-off-by line'],
              ['noVerify', 'Skip this repository’s commit hooks'],
              ['allowEmpty', 'Allow a commit without changes'],
            ] as const
          ).map(([k, label]) => (
            <label key={k} className="flex items-center gap-1.5">
              <input type="checkbox" checked={extra[k]} onChange={(e) => setExtra({ ...extra, [k]: e.target.checked })} className={checkClass} />
              {label}
            </label>
          ))}
        </div>
      ) : null}
      {message && !off ? (
        <span className="sr-only" role="status">
          {why ?? ''}
        </span>
      ) : null}
      {/* Clearing a long draft is a button too, not only select-all and Delete. */}
      {message.length > 200 ? (
        <Button size="dense" variant="ghost" className="self-start" icon={<Trash2 className="size-4" aria-hidden="true" />} onClick={() => write('')}>
          Clear the message
        </Button>
      ) : null}
    </form>
  );
}

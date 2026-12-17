import type { GitOp } from '@ade/contracts';
import { Badge, Button, Spinner, ToggleButton } from '@ade/ui';
import { Archive, ArrowDownToLine, ArrowUpFromLine, ChevronDown, CircleAlert, CircleCheck, CloudDownload, FolderTree, GitBranchPlus, PanelLeft, Redo2, Square, Undo2, Wrench, X } from 'lucide-react';
import { useState } from 'react';
import { basename } from '../../lib/format.ts';
import { nextSteps, openForm, operationTitle, plural, shortHash, useGitPage, type NextStep } from '../../lib/git-page.ts';
import { Tooltip } from '../Tooltip.tsx';
import { moreEntries } from './actions.ts';
import { abortForm, fetchForm, identityForm, newBranchForm, pushForm, stashForm } from './forms.ts';
import { openMenu } from './GitMenu.tsx';

const icon = 'size-4';

/** The actions for the folder the page works in, and which folder that is. */
export function GitToolbar({ sidebar, onSidebar }: { sidebar: boolean; onSidebar(open: boolean): void }) {
  const state = useGitPage((s) => s.state);
  const running = useGitPage((s) => s.running);
  const { run, undo, workIn } = useGitPage.getState();
  const branch = state?.branch ?? null;
  const busy = !!running || !state;
  const held = state?.blocked ?? (state?.operation ? 'Finish or abort what is in progress first.' : null);
  const noRemote = state && !state.remotes.length ? 'This repository has no remote yet. Add one in the Remotes list.' : null;
  const here = state?.worktrees.find((w) => w.path === state.worktree);

  const pull = (mode: 'ff-only' | 'merge' | 'rebase') => void run({ kind: 'pull', mode, autostash: mode !== 'ff-only' }, 'Pulling');
  const push = () => {
    if (!state || !branch) return;
    const [remote, ...rest] = state.upstream?.split('/') ?? [];
    // A first push, one to a branch of another name, or one that would be refused, opens the dialog; otherwise the press is the whole decision.
    if (!remote || !rest.length || rest.join('/') !== branch || state.behind || !state.remotes.some((r) => r.name === remote)) return openForm(pushForm(state, branch, state.upstream));
    void run({ kind: 'push', remote, branch, remoteBranch: rest.join('/'), setUpstream: false, force: false, tags: false }, `Pushing to ${state.upstream}`);
  };

  return (
    <div role="toolbar" aria-label="Git actions" className="flex flex-wrap items-center gap-1.5">
      <Tooltip label={sidebar ? 'Hide branches, stashes and worktrees' : 'Show branches, stashes and worktrees'}>
        <ToggleButton size="icon" pressed={sidebar} aria-label="Branches, stashes and worktrees" onClick={() => onSidebar(!sidebar)}>
          <PanelLeft className={icon} aria-hidden="true" />
        </ToggleButton>
      </Tooltip>
      <Tooltip label="The folder these actions work in" {...(state ? { description: state.worktree } : {})}>
        <Button
          size="dense"
          aria-haspopup="menu"
          aria-label={`Working in ${here?.main === false ? basename(here.path) : 'your checkout'}`}
          disabled={!state || !!running}
          icon={<FolderTree className={icon} aria-hidden="true" />}
          onClick={(e) =>
            openMenu(e, 'Work in', [
              'Work in',
              ...state!.worktrees.map((w) => ({ label: w.main ? 'Your checkout' : basename(w.path), hint: [w.branch ?? 'no branch', w.session ? `session: ${w.session.title}` : ''].filter(Boolean).join(' · '), disabled: (w.path === state!.worktree && 'You are here') || (w.missing && 'The folder is gone'), onSelect: () => workIn(w.main ? null : w.path) })),
            ])
          }
        >
          <span className="max-w-40 truncate">{here?.main === false ? basename(here.path) : 'Your checkout'}</span>
          <ChevronDown className="size-3.5 text-ink-muted" aria-hidden="true" />
        </Button>
      </Tooltip>
      {state ? (
        <span className="flex min-w-0 items-center gap-1.5 px-1 text-[12px]" aria-label="Current branch">
          <span className="max-w-52 truncate font-mono font-semibold">{branch ?? (state.head ? shortHash(state.head) : 'no commit yet')}</span>
          {!branch && state.head ? <Badge>no branch</Badge> : null}
          {state.ahead ? <Badge tone="accent">{state.ahead} to push</Badge> : null}
          {state.behind ? <Badge tone="attention">{state.behind} to pull</Badge> : null}
        </span>
      ) : null}

      <span className="ml-auto flex flex-wrap items-center gap-1.5">
        {running ? (
          <>
            <span role="status" className="flex items-center gap-2 text-[12px] text-ink-muted">
              <Spinner /> {running}…
            </span>
            <Button size="dense" icon={<Square className="size-3.5" aria-hidden="true" />} onClick={() => useGitPage.getState().cancel()}>
              Stop
            </Button>
          </>
        ) : null}
        <Tooltip label={state?.undo ? `Undo: ${state.undo.label}` : 'Nothing to undo here'}>
          <Button size="icon" variant="ghost" aria-label="Undo the last Git action" disabled={busy || !state?.undo} onClick={() => state?.undo && void undo(state.undo.id)}>
            <Undo2 className={icon} aria-hidden="true" />
          </Button>
        </Tooltip>
        <Tooltip label={state?.redo ? `Redo: ${state.redo.label}` : 'Nothing to redo'}>
          <Button size="icon" variant="ghost" aria-label="Redo" disabled={busy || !state?.redo} onClick={() => state?.redo && void undo(state.redo.id)}>
            <Redo2 className={icon} aria-hidden="true" />
          </Button>
        </Tooltip>
        <Tooltip label={noRemote ?? 'Fetch from every remote'}>
          <Button size="dense" disabled={busy || !!noRemote} icon={<CloudDownload className={icon} aria-hidden="true" />} onClick={() => void run({ kind: 'fetch', remote: null, prune: true, tags: false }, 'Fetching')}>
            Fetch
          </Button>
        </Tooltip>
        <span className="flex">
          <Tooltip label={noRemote ?? held ?? (state && !state.upstream ? 'This branch follows no remote branch. Push it, or choose one in its menu.' : `Pull from ${state?.upstream ?? ''}`)}>
            <Button size="dense" className="!rounded-r-none" disabled={busy || !!noRemote || !!held || !state?.upstream} icon={<ArrowDownToLine className={icon} aria-hidden="true" />} onClick={() => pull('ff-only')}>
              Pull
            </Button>
          </Tooltip>
          <Tooltip label="Ways to pull and fetch">
            <Button
              size="dense"
              className="!rounded-l-none border-l-0 !px-1.5"
              aria-label="Ways to pull and fetch"
              aria-haspopup="menu"
              disabled={busy || !!noRemote}
              onClick={(e) => {
                const no = held ?? (!state?.upstream ? 'This branch follows no remote branch' : null);
                openMenu(e, 'Ways to pull and fetch', [
                  { label: 'Pull, only moving forward', hint: 'Stops when you both have new commits', disabled: no, onSelect: () => pull('ff-only') },
                  { label: 'Pull with rebase', hint: 'Puts your commits on top', disabled: no, onSelect: () => pull('rebase') },
                  { label: 'Pull with merge', disabled: no, onSelect: () => pull('merge') },
                  null,
                  { label: 'Fetch options…', onSelect: () => openForm(fetchForm(state!.remotes.map((r) => r.name))) },
                ]);
              }}
            >
              <ChevronDown className="size-3.5" aria-hidden="true" />
            </Button>
          </Tooltip>
        </span>
        <span className="flex">
          <Tooltip label={noRemote ?? (!branch ? 'You are not on a branch.' : state?.upstream ? `Push to ${state.upstream}` : 'Push this branch for the first time')}>
            <Button size="dense" className="!rounded-r-none" disabled={busy || !!noRemote || !branch} icon={<ArrowUpFromLine className={icon} aria-hidden="true" />} onClick={push}>
              Push
            </Button>
          </Tooltip>
          <Tooltip label="Push options">
            <Button size="dense" className="!rounded-l-none border-l-0 !px-1.5" aria-label="Push options" disabled={busy || !!noRemote || !branch} onClick={() => openForm(pushForm(state!, branch!, state!.upstream))}>
              <ChevronDown className="size-3.5" aria-hidden="true" />
            </Button>
          </Tooltip>
        </span>
        <Button size="dense" disabled={busy} icon={<GitBranchPlus className={icon} aria-hidden="true" />} onClick={() => openForm(newBranchForm(null, branch))}>
          Branch
        </Button>
        <Tooltip label={held ?? (state && !state.files.length ? 'There are no changes to stash.' : 'Set your changes aside')}>
          <Button size="dense" disabled={busy || !!held || !state?.files.length || !state.head} icon={<Archive className={icon} aria-hidden="true" />} onClick={() => openForm(stashForm([]))}>
            Stash
          </Button>
        </Tooltip>
        <Button size="dense" aria-haspopup="menu" disabled={busy} icon={<Wrench className={icon} aria-hidden="true" />} onClick={(e) => openMenu(e, 'More Git actions', moreEntries())}>
          Tools
        </Button>
      </span>
    </div>
  );
}

const bar = 'flex flex-wrap items-center gap-2 rounded-[var(--radius)] border px-3 py-2 text-[12px]';

/** What the page has to say: why it waits, what is in progress, the marked version, and how the last action went. */
export function GitBanners() {
  const { state, error, marked, running, view } = useGitPage();
  const { run, mark, load } = useGitPage.getState();
  const conflicts = state?.files.filter((f) => f.conflict).length ?? 0;
  const op = state?.operation ?? null;
  const go = (o: GitOp, label: string) => void run(o, label);
  const off = !!running || !!state?.blocked;
  return (
    <>
      {error ? (
        <div role="alert" className={`${bar} border-danger-line`}>
          <CircleAlert className={icon} aria-hidden="true" />
          <span className="min-w-0 flex-1">{error}</span>
          <Button size="dense" onClick={() => void load()}>
            Try again
          </Button>
        </div>
      ) : null}
      {state?.blocked ? (
        <div role="status" className={`${bar} border-line bg-surface-sunken text-ink-muted`}>
          {state.blocked} Looking, fetching and pushing still work.
        </div>
      ) : null}
      {op ? (
        <section aria-label="In progress" className={`${bar} border-attention-line bg-attention-tint`}>
          <strong className="text-attention">{operationTitle(op)}</strong>
          <span className="min-w-0 flex-1">
            {op.kind === 'bisect' ? 'Test this version, then say how it is.' : conflicts ? `${plural(conflicts, 'file')} to resolve: choose a version, or edit the file and mark it as resolved.` : 'No conflicts left. Continue when you are ready.'}
          </span>
          {op.kind === 'bisect' ? (
            <>
              {(['good', 'bad', 'skip'] as const).map((as) => (
                <Button key={as} size="dense" disabled={off} onClick={() => go({ kind: 'bisect-mark', as }, 'Finding the next version')}>
                  {{ good: 'Works', bad: 'Broken', skip: 'Cannot tell' }[as]}
                </Button>
              ))}
              <Button size="dense" disabled={off} onClick={() => go({ kind: 'bisect-reset' }, 'Ending the bisect')}>
                End
              </Button>
            </>
          ) : (
            <>
              {conflicts && view !== 'changes' ? (
                <Button size="dense" onClick={() => useGitPage.getState().showChanges()}>
                  Show conflicts
                </Button>
              ) : null}
              <Tooltip label={conflicts ? 'Resolve every file first.' : null}>
                <Button size="dense" variant="primary" disabled={off || conflicts > 0} onClick={() => go({ kind: 'continue' }, 'Continuing')}>
                  Continue
                </Button>
              </Tooltip>
              {op.kind !== 'merge' ? (
                <Tooltip label="Leave this commit out and go on">
                  <Button size="dense" disabled={off} onClick={() => go({ kind: 'skip' }, 'Skipping')}>
                    Skip
                  </Button>
                </Tooltip>
              ) : null}
              <Button size="dense" variant="danger" disabled={off} onClick={() => openForm(abortForm(`the ${op.kind === 'apply' ? 'patches' : op.kind}`))}>
                Abort
              </Button>
            </>
          )}
        </section>
      ) : null}
      {marked ? (
        <div role="status" className={`${bar} border-line bg-surface-sunken`}>
          <span className="min-w-0 flex-1">
            Comparing from <span className="font-mono">{shortHash(marked)}</span>. Open the menu of another commit, branch or tag to compare.
          </span>
          <Button size="dense" onClick={() => mark(null)}>
            Cancel
          </Button>
        </div>
      ) : null}
      <LastResultBar />
    </>
  );
}

function LastResultBar() {
  const last = useGitPage((s) => s.last);
  const state = useGitPage((s) => s.state);
  const running = useGitPage((s) => s.running);
  const { run, undo, clearLast } = useGitPage.getState();
  const [open, setOpen] = useState(false);
  // The banner above already says what to do about conflicts.
  if (!last || running || (last.result.status === 'conflicts' && last.result.conflicts.length && state?.operation)) return null;
  const { result } = last;
  const bad = result.status !== 'done';
  const follow = async (step: NextStep) => {
    if (step.tool === 'identity') return state && openForm(identityForm(state));
    for (const op of step.ops ?? []) if ((await run(op, step.label))?.status !== 'done') return;
  };
  return (
    <section aria-label="Last action" role={bad ? 'alert' : 'status'} className={`${bar} flex-col !items-stretch ${bad ? 'border-danger-line bg-danger-tint' : 'border-line bg-surface-sunken'}`}>
      <div className="flex flex-wrap items-center gap-2">
        {bad ? <CircleAlert className={icon} aria-hidden="true" /> : <CircleCheck className={`${icon} text-accent-soft`} aria-hidden="true" />}
        <span className={`min-w-0 flex-1 break-words ${bad ? 'font-semibold' : ''}`}>{result.message}</span>
        {nextSteps(last).map((s) => (
          <Button key={s.label} size="dense" variant={s.danger ? 'danger' : 'secondary'} onClick={() => void follow(s)}>
            {s.label}
          </Button>
        ))}
        {result.undoId && state?.undo?.id === result.undoId ? (
          <Button size="dense" icon={<Undo2 className={icon} aria-hidden="true" />} onClick={() => void undo(result.undoId!)}>
            Undo
          </Button>
        ) : null}
        {result.commands.length || result.output ? (
          <Button size="dense" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? 'Hide Git’s words' : 'What Git did'}
          </Button>
        ) : null}
        <Tooltip label="Dismiss">
          <Button size="icon" variant="ghost" aria-label="Dismiss" onClick={clearLast}>
            <X className={icon} aria-hidden="true" />
          </Button>
        </Tooltip>
      </div>
      {open ? <pre className="m-0 max-h-48 overflow-auto rounded-[var(--radius-small)] bg-bg p-2 font-mono text-[12px] whitespace-pre-wrap">{[...result.commands.map((c) => `$ ${c}`), result.output].filter(Boolean).join('\n')}</pre> : null}
    </section>
  );
}

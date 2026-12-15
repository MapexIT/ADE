import type { FileChange, GitBranch, GitCommit, GitFileStatus, GitState, GitWorktree } from '@ade/contracts';
import { host, main } from '../../lib/bridge.ts';
import { copyText } from '../../lib/clipboard.ts';
import { joinPath } from '../../lib/format.ts';
import { openForm, shortHash, sideWords, splitRemoteBranch, useGitPage } from '../../lib/git-page.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { useTerminals } from '../../lib/terminals.ts';
import * as form from './forms.ts';
import type { MenuEntry } from './GitMenu.tsx';

/** HI-18: what can be done with each thing on the Git page. Read when a menu opens, so it always fits the state. */

const page = () => useGitPage.getState();
const run = (...args: Parameters<ReturnType<typeof page>['run']>) => void page().run(...args);
const openTool = (tool: Parameters<ReturnType<typeof page>['setTool']>[0]) => page().setTool(tool);
/** Why nothing in this folder can change now, for the entries that would change it. */
const held = () => page().state?.blocked ?? (page().state?.operation && page().state?.operation?.kind !== 'bisect' ? 'Finish or abort what is in progress first' : null);
const here = () => page().state?.branch ?? null;

function compareEntries(rev: string): MenuEntry[] {
  const { marked } = page();
  return [
    { label: `Compare with ${here() ?? 'HEAD'}`, onSelect: () => openTool({ kind: 'compare', from: rev, to: 'HEAD' }) },
    marked && marked !== rev
      ? { label: `Compare ${shortHash(marked)} with this`, onSelect: () => openTool({ kind: 'compare', from: marked, to: rev }) }
      : { label: 'Compare from here…', hint: 'Then choose the other side', onSelect: () => page().mark(rev) },
  ];
}

export function commitEntries(c: Pick<GitCommit, 'hash' | 'subject' | 'refs' | 'parents'>): MenuEntry[] {
  const { state } = page();
  const branch = here();
  const isHead = state?.head === c.hash;
  const blocked = held();
  const branches = c.refs.filter((r) => r.kind === 'local' && r.name !== branch);
  return [
    `${shortHash(c.hash)} ${c.subject}`,
    ...branches.map((r) => ({ label: `Switch to ${r.name}`, disabled: blocked, onSelect: () => run({ kind: 'switch', branch: r.name }) })),
    { label: 'Check out this commit', hint: 'Without a branch', disabled: blocked || (isHead && !branch && 'You are on it'), onSelect: () => run({ kind: 'detach', rev: c.hash }) },
    { label: 'New branch here…', onSelect: () => openForm(form.newBranchForm(c.hash, branch)) },
    { label: 'New worktree here…', onSelect: () => openForm(form.worktreeForm(rootPath(), { branch: null, from: c.hash })) },
    { label: 'New tag here…', onSelect: () => openForm(form.tagForm(c.hash)) },
    null,
    { label: 'Cherry-pick…', disabled: blocked || (isHead && 'This commit is the one you are on'), onSelect: () => openForm(form.cherryPickForm(c.hash, c.subject, branch)) },
    { label: 'Revert…', disabled: blocked, onSelect: () => openForm(form.revertForm(c.hash, c.subject)) },
    { label: `Merge into ${branch ?? 'HEAD'}…`, disabled: blocked || (isHead && 'This commit is the one you are on'), onSelect: () => openForm(form.mergeForm(c.hash, branch)) },
    { label: `Rebase ${branch ?? 'HEAD'} onto this…`, disabled: blocked || (isHead && 'This commit is the one you are on'), onSelect: () => openForm(form.rebaseForm(c.hash, branch)) },
    null,
    { label: 'Edit commits from here…', hint: 'Reorder, reword, squash or drop', disabled: blocked, onSelect: () => openTool({ kind: 'rebase-plan', from: c.hash }) },
    ...(isHead ? [{ label: 'Take back this commit…', hint: 'Its changes stay staged', disabled: blocked, onSelect: () => openForm(form.undoCommitForm(c.subject)) }] : []),
    { label: `Reset ${branch ?? 'HEAD'} to here…`, danger: true, disabled: blocked, onSelect: () => openForm(form.resetForm(c.hash, branch)) },
    null,
    ...compareEntries(c.hash),
    { label: 'Find what broke since here…', hint: 'Bisect from this good version', disabled: blocked || (!!state?.operation && 'A bisect is running'), onSelect: () => openForm(form.bisectForm(c.hash)) },
    null,
    { label: 'Copy hash', onSelect: () => void copyText(c.hash, 'Commit hash copied.') },
    { label: 'Copy subject', onSelect: () => void copyText(c.subject, 'Subject copied.') },
    { label: 'Copy as patch', onSelect: () => void copyPatch(c.hash) },
  ];
}

async function copyPatch(hash: string) {
  const { workspaceId, worktree } = page();
  if (!workspaceId) return;
  const r = await attempt(() => host.call('git.patch', { workspaceId, worktree, hash }));
  if (r) await copyText(r.patch, 'Patch copied. Paste it into Apply a patch, or save it as a .patch file.');
}

const rootPath = () => page().state?.worktrees.find((w) => w.main)?.path ?? page().state?.worktree ?? '';

export function branchEntries(b: GitBranch): MenuEntry[] {
  const { state } = page();
  const branch = here();
  const blocked = held();
  const current = b.name === branch;
  const remotes = state?.remotes.map((r) => r.name) ?? [];
  if (b.kind === 'remote') {
    const at = splitRemoteBranch(b.name, remotes);
    return [
      b.name,
      { label: 'Check out…', disabled: blocked, onSelect: () => openForm(form.checkoutRemoteForm(b.name, at.branch)) },
      { label: 'New branch from here…', onSelect: () => openForm(form.newBranchForm(b.name, branch)) },
      { label: 'New worktree from here…', onSelect: () => openForm(form.worktreeForm(rootPath(), { branch: null, from: b.name })) },
      null,
      { label: `Merge into ${branch ?? 'HEAD'}…`, disabled: blocked, onSelect: () => openForm(form.mergeForm(b.name, branch)) },
      { label: `Rebase ${branch ?? 'HEAD'} onto it…`, disabled: blocked, onSelect: () => openForm(form.rebaseForm(b.name, branch)) },
      null,
      ...compareEntries(b.name),
      { label: 'Copy name', onSelect: () => void copyText(b.name, 'Branch name copied.') },
      null,
      { label: `Delete on ${at.remote}…`, danger: true, onSelect: () => openForm(form.deleteOnRemoteForm('branch', at.remote, at.branch)) },
    ];
  }
  // With a tag of the same name, the bare name means the tag to Git.
  const rev = state?.tags.some((t) => t.name === b.name) ? `refs/heads/${b.name}` : b.name;
  const elsewhere = state?.worktrees.find((w) => w.branch === b.name && w.path !== state.worktree);
  const owned = b.session ? `Belongs to the session "${b.session.title}"` : null;
  return [
    b.name,
    elsewhere
      ? { label: 'Work in its worktree', hint: elsewhere.path, onSelect: () => page().workIn(elsewhere.main ? null : elsewhere.path) }
      : { label: 'Switch to it', disabled: blocked || (current && 'You are on it'), onSelect: () => run({ kind: 'switch', branch: b.name }) },
    ...(b.session ? [{ label: 'Open its session', onSelect: () => openSession(b.session!.id) }] : []),
    { label: 'New branch from it…', onSelect: () => openForm(form.newBranchForm(rev, branch)) },
    ...(elsewhere || current ? [] : [{ label: 'Check out in a new worktree…', onSelect: () => openForm(form.worktreeForm(rootPath(), { branch: b.name, from: null })) }]),
    null,
    { label: `Merge into ${branch ?? 'HEAD'}…`, disabled: blocked || (current && 'You are on it'), onSelect: () => openForm(form.mergeForm(rev, branch)) },
    { label: `Rebase ${branch ?? 'HEAD'} onto it…`, disabled: blocked || (current && 'You are on it'), onSelect: () => openForm(form.rebaseForm(rev, branch)) },
    null,
    { label: 'Push…', disabled: !remotes.length && 'Add a remote first', onSelect: () => state && openForm(form.pushForm(state, b.name, b.upstream)) },
    { label: 'Update from its remote branch', hint: b.upstream ?? undefined, disabled: b.upstream ? null : 'It follows no remote branch', onSelect: () => run({ kind: 'fast-forward', branch: b.name }) } as MenuEntry,
    { label: 'Which remote branch it follows…', disabled: !remotes.length && 'Add a remote first', onSelect: () => openForm(form.upstreamForm(b, (page().graph?.branches ?? []).filter((x) => x.kind === 'remote').map((x) => x.name))) },
    null,
    ...compareEntries(rev),
    { label: 'Where it has been', hint: 'Every position it had (reflog)', onSelect: () => openTool({ kind: 'reflog', ref: rev }) },
    { label: 'Copy name', onSelect: () => void copyText(b.name, 'Branch name copied.') },
    null,
    { label: 'Rename…', disabled: owned, onSelect: () => openForm(form.renameBranchForm(b.name)) },
    { label: 'Delete…', danger: true, disabled: owned || (current && 'Switch to another branch first') || (elsewhere && 'It is checked out in a worktree'), onSelect: () => openForm(form.deleteBranchForm(b.name)) },
  ];
}

export function tagEntries(t: GitState['tags'][number]): MenuEntry[] {
  const remotes = page().state?.remotes ?? [];
  const rev = page().graph?.branches.some((b) => b.name === t.name) ? `refs/tags/${t.name}` : t.name;
  return [
    t.name,
    { label: 'Check out', hint: 'Without a branch', disabled: held(), onSelect: () => run({ kind: 'detach', rev }) },
    { label: 'New branch from it…', onSelect: () => openForm(form.newBranchForm(rev, here())) },
    ...compareEntries(rev),
    { label: 'Copy name', onSelect: () => void copyText(t.name, 'Tag name copied.') },
    null,
    ...remotes.map((r) => ({ label: `Push to ${r.name}`, onSelect: () => run({ kind: 'push-tag', remote: r.name, tag: t.name }, `Pushing ${t.name}`) })),
    null,
    { label: 'Delete…', danger: true, onSelect: () => openForm(form.deleteTagForm(t.name)) },
    ...remotes.map((r) => ({ label: `Delete on ${r.name}…`, danger: true, onSelect: () => openForm(form.deleteOnRemoteForm('tag', r.name, t.name)) })),
  ];
}

export function stashEntries(s: GitState['stashes'][number]): MenuEntry[] {
  const blocked = held();
  return [
    s.message,
    { label: 'Apply and remove from the list', hint: 'Pop', disabled: blocked, onSelect: () => run({ kind: 'stash-apply', sha: s.sha, pop: true }) },
    { label: 'Apply and keep', disabled: blocked, onSelect: () => run({ kind: 'stash-apply', sha: s.sha, pop: false }) },
    { label: 'New branch from it…', disabled: blocked, onSelect: () => openForm(form.stashBranchForm(s.sha)) },
    { label: 'Copy as patch', onSelect: () => void copyStash(s.sha) },
    null,
    { label: 'Delete…', danger: true, onSelect: () => openForm(form.dropStashForm(s.sha, s.message)) },
  ];
}
const copyStash = copyPatch;

export function remoteEntries(r: GitState['remotes'][number]): MenuEntry[] {
  return [
    r.name,
    { label: 'Fetch', onSelect: () => run({ kind: 'fetch', remote: r.name, prune: true, tags: false }, `Fetching from ${r.name}`) },
    { label: 'Copy address', onSelect: () => void copyText(r.fetchUrl, 'Address copied.') },
    null,
    { label: 'Change address…', onSelect: () => openForm(form.remoteUrlForm(r.name, r.fetchUrl)) },
    { label: 'Rename…', onSelect: () => openForm(form.renameRemoteForm(r.name)) },
    { label: 'Remove…', danger: true, onSelect: () => openForm(form.removeRemoteForm(r.name)) },
  ];
}

const openSession = (id: string) => {
  useStore.getState().selectSession(id);
  useStore.getState().setTab('sessions');
};

export function worktreeEntries(w: GitWorktree): MenuEntry[] {
  const inUse = page().state?.worktree === w.path;
  const owned = w.session ? `Belongs to the session "${w.session.title}"` : w.main ? 'This is your checkout' : null;
  return [
    w.path,
    { label: 'Work here', hint: 'Actions and changes are for this folder', disabled: (inUse && 'You are here') || (w.missing && 'The folder is gone'), onSelect: () => page().workIn(w.main ? null : w.path) },
    ...(w.session ? [{ label: 'Open its session', onSelect: () => openSession(w.session!.id) }] : []),
    {
      label: 'Open a terminal here',
      disabled: w.missing && 'The folder is gone',
      onSelect: () =>
        void attempt(async () => {
          await useTerminals.getState().create({ kind: 'smart', cwd: w.path, sessionId: w.session?.id ?? null });
          useStore.getState().setTab('terminals');
        }),
    },
    { label: 'Copy path', onSelect: () => void copyText(w.path, 'Path copied.') },
    null,
    w.locked === null
      ? { label: 'Lock…', disabled: w.main && 'This is your checkout', onSelect: () => openForm(form.lockWorktreeForm(w.path)) }
      : { label: 'Unlock', ...(w.locked ? { hint: w.locked } : {}), onSelect: () => run({ kind: 'worktree-unlock', path: w.path }) },
    { label: 'Move…', disabled: owned || (w.locked !== null && 'Unlock it first'), onSelect: () => openForm(form.moveWorktreeForm(w.path)) },
    { label: 'Remove…', danger: true, disabled: owned || (w.locked !== null && 'Unlock it first') || (inUse && 'Work in another folder first'), onSelect: () => openForm(form.removeWorktreeForm(w.path)) },
  ];
}

const openFile = (path: string) => void attempt(() => main('main.openInEditor', { path: joinPath(page().state?.worktree ?? '', path) }));

/** What every file can do, wherever it is listed. */
const fileTools = (path: string, rev: string | null): MenuEntry[] => [
  { label: 'History of this file', onSelect: () => openTool({ kind: 'search', by: 'file', text: path }) },
  { label: 'Who wrote each line', hint: 'Blame', onSelect: () => openTool({ kind: 'blame', path, rev }) },
  { label: 'Open in your editor', onSelect: () => openFile(path) },
  { label: 'Copy path', onSelect: () => void copyText(path, 'Path copied.') },
];

export function commitFileEntries(f: FileChange, hash: string, parent: string | null): MenuEntry[] {
  const blocked = held();
  return [
    f.path,
    ...fileTools(f.path, f.status === 'deleted' ? parent : hash),
    null,
    { label: 'Restore this version…', disabled: blocked || (f.status === 'deleted' && 'This commit deletes the file'), onSelect: () => openForm(form.restoreFileForm(f.path, hash, `of ${shortHash(hash)}`)) },
    { label: 'Restore the version before…', disabled: blocked || ((f.status === 'added' || !parent) && 'The file did not exist before'), onSelect: () => openForm(form.restoreFileForm(f.oldPath ?? f.path, parent!, `from before ${shortHash(hash)}`)) },
  ];
}

export function workingFileEntries(f: GitFileStatus): MenuEntry[] {
  const { state } = page();
  const blocked = state?.blocked;
  const sides = sideWords(state?.operation ?? null);
  const isNew = f.unstaged === '?';
  return [
    f.path,
    ...(f.conflict
      ? ([
          { label: sides.ours, disabled: blocked, onSelect: () => run({ kind: 'resolve', paths: [f.path], side: 'ours' }) },
          { label: sides.theirs, disabled: blocked, onSelect: () => run({ kind: 'resolve', paths: [f.path], side: 'theirs' }) },
          { label: 'Mark as resolved', hint: 'After you edited the file', disabled: blocked, onSelect: () => run({ kind: 'resolve', paths: [f.path], side: 'as-is' }) },
        ] as MenuEntry[])
      : ([
          ...(f.unstaged ? [{ label: 'Stage', disabled: blocked, onSelect: () => run({ kind: 'stage', paths: [f.path] }) }] : []),
          ...(f.staged ? [{ label: 'Unstage', disabled: blocked, onSelect: () => run({ kind: 'unstage', paths: [f.path] }) }] : []),
          { label: 'Stash this file…', disabled: held(), onSelect: () => openForm(form.stashForm([f.path])) },
          ...(isNew ? [{ label: 'Ignore…', disabled: blocked, onSelect: () => openForm(form.ignoreForm(f.path)) }] : []),
        ] as MenuEntry[])),
    null,
    ...(isNew ? fileTools(f.path, null).slice(2) : fileTools(f.path, null)),
    null,
    ...(f.unstaged && !f.conflict ? [{ label: isNew ? 'Delete this new file…' : 'Discard changes…', danger: true, disabled: blocked, onSelect: () => openForm(form.discardForm([f.path])) }] : []),
  ];
}

export function moreEntries(): MenuEntry[] {
  const { state, marked } = page();
  if (!state) return [];
  const blocked = held();
  return [
    { label: 'Search commits…', onSelect: () => openTool({ kind: 'search', by: 'message', text: '' }) },
    { label: 'Compare two versions…', onSelect: () => openTool({ kind: 'compare', from: marked ?? state.upstream ?? 'HEAD~1', to: 'HEAD' }) },
    { label: 'Find what broke…', hint: 'Bisect', disabled: blocked || (!!state.operation && 'A bisect is running'), onSelect: () => openForm(form.bisectForm('')) },
    { label: 'Apply a patch…', disabled: blocked, onSelect: () => openForm(form.patchForm()) },
    null,
    { label: 'Run a Git command…', hint: 'For anything without a button', onSelect: () => openTool({ kind: 'command' }) },
    { label: 'What was done here', hint: 'Every action, its commands, and undo', onSelect: () => openTool({ kind: 'history' }) },
    { label: 'Where HEAD has been', hint: 'Find lost commits (reflog)', onSelect: () => openTool({ kind: 'reflog', ref: 'HEAD' }) },
    null,
    { label: 'Name and email on commits…', hint: state.identity.name ? `${state.identity.name}` : 'Not set', onSelect: () => openForm(form.identityForm(state)) },
    ...(state.submodules.length
      ? [
          { label: 'Update submodules', disabled: blocked, onSelect: () => run({ kind: 'submodule-update' }, 'Updating submodules') },
          { label: 'Sync submodule addresses', onSelect: () => run({ kind: 'submodule-sync' }) },
        ]
      : []),
    { label: 'Check the repository for damage', onSelect: () => run({ kind: 'fsck' }, 'Checking the repository') },
    { label: 'Tidy the repository', hint: 'Packs it smaller and faster (gc)', onSelect: () => run({ kind: 'gc' }, 'Tidying the repository') },
  ];
}

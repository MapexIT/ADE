import type { GitBranch, GitOp, GitState } from '@ade/contracts';
import { shortHash, splitRemoteBranch } from '../../lib/git-words.ts';

/**
 * HI-18: the Git page's dialogs as data. Each names its fields and turns them into one action, so `GitFormDialog`
 * draws them all and the tests can read what a form would do.
 */
export type FormValues = Record<string, string | boolean>;

export type FormField =
  | { type: 'text' | 'area' | 'folder'; name: string; label: string; value?: string; placeholder?: string; hint?: string; optional?: boolean }
  | { type: 'check'; name: string; label: string; value: boolean; hint?: string }
  | { type: 'choice'; name: string; label: string; value: string; options: { value: string; label: string; hint?: string }[] }
  | { type: 'pick'; name: string; label: string; value: string; options: { value: string; label: string }[] };

export interface FormSpec {
  title: string;
  description?: string;
  fields: FormField[];
  confirm: string;
  danger?: boolean;
  /** Ask Git beforehand what this would bring in and which files would conflict. */
  forecast?: { action: 'merge' | 'rebase' | 'cherry-pick' | 'revert'; rev: string };
  build(v: FormValues): GitOp;
}

const str = (v: FormValues, k: string) => String(v[k] ?? '').trim();
const text = (name: string, label: string, value = '', more: { placeholder?: string; hint?: string; optional?: boolean } = {}): FormField => ({ type: 'text', name, label, value, ...more });
const check = (name: string, label: string, value = false, hint?: string): FormField => ({ type: 'check', name, label, value, ...(hint ? { hint } : {}) });

// ---------------------------------------------------------------------------------------------------- branches

export const newBranchForm = (from: string | null, current: string | null): FormSpec => ({
  title: 'New branch',
  description: `Starts at ${from ? shortHash(from) : (current ?? 'the current commit')}.`,
  fields: [text('name', 'Name', '', { placeholder: 'feature/login' }), check('checkout', 'Switch to it', true)],
  confirm: 'Create branch',
  build: (v) => ({ kind: 'branch-create', name: str(v, 'name'), from, checkout: !!v.checkout }),
});

export const renameBranchForm = (from: string): FormSpec => ({
  title: `Rename ${from}`,
  description: 'Only on this computer. A branch you already pushed keeps its old name on the remote.',
  fields: [text('to', 'New name', from)],
  confirm: 'Rename',
  build: (v) => ({ kind: 'branch-rename', from, to: str(v, 'to') }),
});

export const checkoutRemoteForm = (remoteBranch: string, name: string): FormSpec => ({
  title: `Check out ${remoteBranch}`,
  description: 'Creates a branch on this computer that follows it, and switches to it.',
  fields: [text('name', 'Name on this computer', name)],
  confirm: 'Check out',
  build: (v) => ({ kind: 'checkout-remote', remoteBranch, name: str(v, 'name') }),
});

export const upstreamForm = (branch: GitBranch, remoteBranches: string[]): FormSpec => ({
  title: `Which remote branch ${branch.name} follows`,
  description: 'Pull and push use it, and ahead and behind are counted against it.',
  fields: [{ type: 'pick', name: 'upstream', label: 'Remote branch', value: branch.upstream ?? '', options: [{ value: '', label: 'None' }, ...remoteBranches.map((r) => ({ value: r, label: r }))] }],
  confirm: 'Save',
  build: (v) => ({ kind: 'set-upstream', branch: branch.name, upstream: str(v, 'upstream') || null }),
});

export const deleteBranchForm = (name: string): FormSpec => ({
  title: `Delete ${name}?`,
  description: 'Git refuses when it holds commits that are nowhere else. You can undo this.',
  fields: [check('force', 'Delete it even if its commits are nowhere else')],
  confirm: 'Delete branch',
  danger: true,
  build: (v) => ({ kind: 'branch-delete', branches: [name], force: !!v.force }),
});

export const mergeForm = (rev: string, current: string | null): FormSpec => ({
  title: `Merge ${shortHash(rev)} into ${current ?? 'the current commit'}`,
  fields: [
    {
      type: 'choice',
      name: 'mode',
      label: 'How',
      value: 'auto',
      options: [
        { value: 'auto', label: 'Merge', hint: 'Moves the branch forward when that is enough, otherwise makes a merge commit.' },
        { value: 'no-ff', label: 'Always make a merge commit' },
        { value: 'ff-only', label: 'Only move forward', hint: 'Refuses when a merge commit would be needed.' },
        { value: 'squash', label: 'Squash', hint: 'Stages all its changes as one; you write the commit.' },
      ],
    },
    { type: 'area', name: 'message', label: 'Message of the merge commit', placeholder: 'Git writes one when this is empty', optional: true },
  ],
  confirm: 'Merge',
  forecast: { action: 'merge', rev },
  build: (v) => ({ kind: 'merge', rev, mode: str(v, 'mode') as 'auto', message: str(v, 'message') || null }),
});

export const rebaseForm = (onto: string, current: string | null): FormSpec => ({
  title: `Rebase ${current ?? 'the current commit'} onto ${shortHash(onto)}`,
  description: 'Your commits are made again on top of it, with new hashes. Commits that others already have are better merged.',
  fields: [check('autostash', 'Set uncommitted changes aside and put them back after', true)],
  confirm: 'Rebase',
  forecast: { action: 'rebase', rev: onto },
  build: (v) => ({ kind: 'rebase', onto, autostash: !!v.autostash }),
});

// ----------------------------------------------------------------------------------------------------- commits

export const cherryPickForm = (hash: string, subject: string, current: string | null): FormSpec => ({
  title: `Cherry-pick ${shortHash(hash)} onto ${current ?? 'the current commit'}`,
  description: subject,
  fields: [check('recordOrigin', 'Name the original commit in the message'), check('noCommit', 'Only stage the changes, do not commit')],
  confirm: 'Cherry-pick',
  forecast: { action: 'cherry-pick', rev: hash },
  build: (v) => ({ kind: 'cherry-pick', hashes: [hash], recordOrigin: !!v.recordOrigin, noCommit: !!v.noCommit }),
});

export const revertForm = (hash: string, subject: string): FormSpec => ({
  title: `Revert ${shortHash(hash)}`,
  description: `Makes a new commit that takes back: ${subject}`,
  fields: [check('noCommit', 'Only stage the changes, do not commit')],
  confirm: 'Revert',
  forecast: { action: 'revert', rev: hash },
  build: (v) => ({ kind: 'revert', hashes: [hash], noCommit: !!v.noCommit }),
});

export const resetForm = (rev: string, current: string | null): FormSpec => ({
  title: `Reset ${current ?? 'HEAD'} to ${shortHash(rev)}`,
  description: 'Moves the branch to that commit. You can undo this, uncommitted changes included.',
  fields: [
    {
      type: 'choice',
      name: 'mode',
      label: 'What happens to the changes since then',
      value: 'mixed',
      options: [
        { value: 'soft', label: 'Keep them, staged (soft)' },
        { value: 'mixed', label: 'Keep them, not staged (mixed)' },
        { value: 'hard', label: 'Throw them away, uncommitted changes too (hard)' },
      ],
    },
  ],
  confirm: 'Reset',
  danger: true,
  build: (v) => ({ kind: 'reset', rev, mode: str(v, 'mode') as 'mixed' }),
});

export const undoCommitForm = (subject: string): FormSpec => ({ title: 'Take back the last commit?', description: `"${subject}" goes; its changes stay, staged.`, fields: [], confirm: 'Take it back', build: () => ({ kind: 'undo-commit' }) });

export const restoreFileForm = (path: string, rev: string, when: string): FormSpec => ({
  title: `Restore ${path}?`,
  description: `Your copy becomes the one ${when}. Uncommitted edits to it are replaced; you can undo this.`,
  fields: [],
  confirm: 'Restore',
  danger: true,
  build: () => ({ kind: 'restore-file', rev, path }),
});

export const bisectForm = (good: string): FormSpec => ({
  title: 'Find the commit that broke it',
  description: 'Git checks out versions between a good and a bad one. You say which each is, until the first bad one is found.',
  fields: [text('bad', 'A version that is broken', 'HEAD'), text('good', 'An older version that works', good)],
  confirm: 'Start',
  build: (v) => ({ kind: 'bisect-start', bad: str(v, 'bad'), good: str(v, 'good') }),
});

export const patchForm = (): FormSpec => ({
  title: 'Apply a patch',
  fields: [{ type: 'area', name: 'patch', label: 'Patch', placeholder: 'Paste the text of a .patch or .diff file' }, check('staged', 'Stage the changes too')],
  confirm: 'Apply',
  build: (v) => ({ kind: 'apply-patch', patch: `${String(v.patch ?? '').replace(/\r\n/g, '\n').replace(/\n*$/, '')}\n`, staged: !!v.staged }),
});

export const abortForm = (what: string): FormSpec => ({
  title: `Abort ${what}?`,
  description: 'Everything goes back to how it was before it started. Conflicts you resolved are lost.',
  fields: [],
  confirm: 'Abort',
  danger: true,
  build: () => ({ kind: 'abort' }),
});

// ------------------------------------------------------------------------------------------------ tags, stashes

export const tagForm = (rev: string): FormSpec => ({
  title: `Tag ${shortHash(rev)}`,
  fields: [text('name', 'Name', '', { placeholder: 'v1.2.0' }), { type: 'area', name: 'message', label: 'Message', optional: true, hint: 'With a message, the tag also records who made it and when.' }],
  confirm: 'Create tag',
  build: (v) => ({ kind: 'tag-create', name: str(v, 'name'), rev, message: str(v, 'message') || null }),
});

export const deleteTagForm = (name: string): FormSpec => ({ title: `Delete the tag ${name}?`, description: 'On this computer only. You can undo this.', fields: [], confirm: 'Delete tag', danger: true, build: () => ({ kind: 'tag-delete', name }) });

export const stashForm = (paths: string[]): FormSpec => ({
  title: paths.length ? `Stash ${paths.length === 1 ? paths[0]! : `${paths.length} files`}` : 'Stash changes',
  description: 'Sets your changes aside. They wait in the Stashes list until you apply them.',
  fields: [text('message', 'Name', '', { optional: true, placeholder: 'Half of the login form' }), check('untracked', 'Include new files', true), check('keepIndex', 'Leave staged changes in place')],
  confirm: 'Stash',
  build: (v) => ({ kind: 'stash-push', message: str(v, 'message'), untracked: !!v.untracked, keepIndex: !!v.keepIndex, paths }),
});

export const stashBranchForm = (sha: string): FormSpec => ({
  title: 'New branch from this stash',
  description: 'Starts where the stash was made, so it applies without conflicts, and removes the stash from the list.',
  fields: [text('name', 'Name')],
  confirm: 'Create branch',
  build: (v) => ({ kind: 'stash-branch', sha, name: str(v, 'name') }),
});

export const dropStashForm = (sha: string, message: string): FormSpec => ({ title: 'Delete this stash?', description: `${message}. You can undo this.`, fields: [], confirm: 'Delete stash', danger: true, build: () => ({ kind: 'stash-drop', sha }) });

// ----------------------------------------------------------------------------------------------------- remotes

export const pushForm = (state: GitState, branch: string, upstream: string | null): FormSpec => {
  const remotes = state.remotes.map((r) => r.name);
  const at = upstream ? splitRemoteBranch(upstream, remotes) : { remote: remotes.includes('origin') ? 'origin' : (remotes[0] ?? ''), branch };
  return {
    title: `Push ${branch}`,
    fields: [
      { type: 'pick', name: 'remote', label: 'Remote', value: at.remote, options: remotes.map((r) => ({ value: r, label: r })) },
      text('remoteBranch', 'Branch on the remote', at.branch),
      check('setUpstream', 'Follow it from now on', !upstream),
      check('tags', 'Push tags too'),
      check('force', 'Overwrite the remote branch', false, 'Needed after a rebase or an amend. Git still refuses when the remote has commits you have not seen.'),
    ],
    confirm: 'Push',
    build: (v) => ({ kind: 'push', remote: str(v, 'remote'), branch, remoteBranch: str(v, 'remoteBranch'), setUpstream: !!v.setUpstream, force: !!v.force, tags: !!v.tags }),
  };
};

export const fetchForm = (remotes: string[]): FormSpec => ({
  title: 'Fetch',
  description: 'Gets new commits from the remote. Your branches and files stay as they are.',
  fields: [
    { type: 'pick', name: 'remote', label: 'From', value: '', options: [{ value: '', label: 'Every remote' }, ...remotes.map((r) => ({ value: r, label: r }))] },
    check('prune', 'Forget remote branches that were deleted there', true),
    check('tags', 'Get every tag'),
  ],
  confirm: 'Fetch',
  build: (v) => ({ kind: 'fetch', remote: str(v, 'remote') || null, prune: !!v.prune, tags: !!v.tags }),
});

export const addRemoteForm = (first: boolean): FormSpec => ({
  title: 'Add a remote',
  fields: [text('name', 'Name', first ? 'origin' : ''), text('url', 'Address', '', { placeholder: 'https://github.com/owner/repository.git', hint: 'Leave passwords out of it: Git asks your credential manager.' })],
  confirm: 'Add remote',
  build: (v) => ({ kind: 'remote-add', name: str(v, 'name'), url: str(v, 'url') }),
});

export const remoteUrlForm = (name: string, url: string): FormSpec => ({ title: `Address of ${name}`, fields: [text('url', 'Address', url, { hint: 'A user name or token in the saved address is not shown. Saving the address as it is here keeps it.' })], confirm: 'Save', build: (v) => ({ kind: 'remote-url', name, url: str(v, 'url') }) });

export const renameRemoteForm = (from: string): FormSpec => ({ title: `Rename ${from}`, fields: [text('to', 'New name', from)], confirm: 'Rename', build: (v) => ({ kind: 'remote-rename', from, to: str(v, 'to') }) });

export const removeRemoteForm = (name: string): FormSpec => ({
  title: `Remove ${name}?`,
  description: 'This computer forgets the remote and its branches. Nothing on the remote itself changes. Undo cannot bring it back; you can add it again.',
  fields: [],
  confirm: 'Remove remote',
  danger: true,
  build: () => ({ kind: 'remote-remove', name }),
});

export const deleteOnRemoteForm = (what: 'branch' | 'tag', remote: string, name: string): FormSpec => ({
  title: `Delete ${name} on ${remote}?`,
  description: `Everyone who uses ${remote} loses this ${what}. This cannot be undone from here.`,
  fields: [],
  confirm: `Delete on ${remote}`,
  danger: true,
  build: () => (what === 'branch' ? { kind: 'remote-branch-delete', remote, branch: name } : { kind: 'remote-tag-delete', remote, tag: name }),
});

// --------------------------------------------------------------------------------------------------- worktrees

export const worktreeForm = (root: string, start: { branch: string | null; from: string | null }): FormSpec => ({
  title: 'New worktree',
  description: start.branch ? `Checks out ${start.branch} in a folder of its own, beside what you have open.` : `A folder of its own${start.from ? `, starting at ${shortHash(start.from)}` : ''}, beside what you have open.`,
  fields: [
    { type: 'folder', name: 'path', label: 'New folder', value: `${root}-${(start.branch ?? 'worktree').replace(/[^\w.-]+/g, '-')}`, hint: 'It must not exist yet, or be empty.' },
    ...(start.branch ? [] : [text('branch', 'New branch', '', { optional: true, hint: 'Leave empty to work without a branch.' })]),
  ],
  confirm: 'Create worktree',
  build: (v) => ({ kind: 'worktree-add', path: str(v, 'path'), branch: start.branch ?? (str(v, 'branch') || null), newBranch: !start.branch && !!str(v, 'branch'), from: start.branch ? null : start.from }),
});

export const moveWorktreeForm = (path: string): FormSpec => ({ title: 'Move the worktree', description: path, fields: [{ type: 'folder', name: 'to', label: 'New place', value: path }], confirm: 'Move', build: (v) => ({ kind: 'worktree-move', path, to: str(v, 'to') }) });

export const lockWorktreeForm = (path: string): FormSpec => ({
  title: 'Lock the worktree',
  description: 'Git will not remove or prune it, for example when it is on a drive that is not always there.',
  fields: [text('reason', 'Reason', '', { optional: true })],
  confirm: 'Lock',
  build: (v) => ({ kind: 'worktree-lock', path, reason: str(v, 'reason') }),
});

export const removeWorktreeForm = (path: string): FormSpec => ({
  title: 'Remove the worktree?',
  description: `Deletes the folder ${path}, files Git ignores in it included. Its branch and commits stay.`,
  fields: [check('force', 'Remove it even if it has uncommitted changes', false, 'ADE keeps those files as a commit and tells you its hash. Ignored files are lost.')],
  confirm: 'Remove worktree',
  danger: true,
  build: (v) => ({ kind: 'worktree-remove', path, force: !!v.force }),
});

// ----------------------------------------------------------------------------------------------- files, settings

export const identityForm = (state: GitState): FormSpec => ({
  title: 'Name and email on commits',
  description: 'For this repository only.',
  fields: [text('name', 'Name', state.identity.name), text('email', 'Email', state.identity.email)],
  confirm: 'Save',
  build: (v) => ({ kind: 'identity', name: str(v, 'name'), email: str(v, 'email') }),
});

export const ignoreForm = (path: string): FormSpec => {
  const name = path.split('/').at(-1)!;
  const folder = path.slice(0, path.length - name.length);
  const ext = /.\.[^.]+$/.exec(name)?.[0].slice(1);
  const literal = (p: string) => `/${p.replace(/([*?[\]\\!#])/g, '\\$1')}`;
  return {
    title: 'Ignore',
    description: 'Git stops showing new files that match. Files it already tracks are still shown.',
    fields: [
      {
        type: 'choice',
        name: 'pattern',
        label: 'What',
        value: literal(path),
        options: [{ value: literal(path), label: path }, ...(ext ? [{ value: `*${ext}`, label: `Every ${ext} file` }] : []), ...(folder ? [{ value: literal(folder), label: `Everything in ${folder}` }] : [])],
      },
      {
        type: 'choice',
        name: 'where',
        label: 'For whom',
        value: 'gitignore',
        options: [
          { value: 'gitignore', label: 'Everyone (.gitignore)' },
          { value: 'exclude', label: 'Only me (.git/info/exclude)' },
        ],
      },
    ],
    confirm: 'Ignore',
    build: (v) => ({ kind: 'ignore', pattern: str(v, 'pattern'), where: str(v, 'where') as 'gitignore' }),
  };
};

export const discardForm = (paths: string[]): FormSpec => ({
  title: paths.length === 1 ? `Discard the changes in ${paths[0]}?` : `Discard the changes in ${paths.length} files?`,
  description: 'New files are deleted; changed files go back to what is staged or committed. You can undo this.',
  fields: [],
  confirm: 'Discard',
  danger: true,
  build: () => ({ kind: 'discard', paths }),
});

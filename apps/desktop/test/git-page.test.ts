import { GitOp, type GitBranch, type GitGraph, type GitOpResult, type GitState } from '@ade/contracts';
import { parseDiff, partialPatch, parseStatus, parseWorktreeList, splitArgs, showCommand, withoutCredentials, firstReason } from '@ade/git';
import { describe, expect, it } from 'vitest';
import * as forms from '../src/renderer/src/components/git/forms.ts';
import { mergedBranches, nextSteps, sideWords, splitRemoteBranch } from '../src/renderer/src/lib/git-words.ts';

const result = (message: string, output = ''): GitOpResult => ({ status: 'failed', message, output, commands: [], conflicts: [], undoId: null });
const branch = (name: string, over: Partial<GitBranch> = {}): GitBranch => ({ name, kind: 'local', head: 'a'.repeat(40), current: false, upstream: null, ahead: 0, behind: 0, worktree: null, session: null, ...over });
const state = { remotes: [{ name: 'origin', fetchUrl: '', pushUrl: '' }], identity: { name: 'A', email: 'a@example.invalid' } } as unknown as GitState;
const HASH = 'b'.repeat(40);

describe('HI-18 page', () => {
  it('turns every form into an action the host accepts', () => {
    const specs: [forms.FormSpec, forms.FormValues?][] = [
      [forms.newBranchForm(HASH, 'main'), { name: 'x' }],
      [forms.renameBranchForm('a'), { to: 'b' }],
      [forms.checkoutRemoteForm('origin/a', 'a')],
      [forms.upstreamForm(branch('a'), ['origin/a'])],
      [forms.deleteBranchForm('a')],
      [forms.mergeForm('a', 'main')],
      [forms.rebaseForm('a', 'main')],
      [forms.cherryPickForm(HASH, 's', 'main')],
      [forms.revertForm(HASH, 's')],
      [forms.resetForm(HASH, 'main')],
      [forms.undoCommitForm('s')],
      [forms.restoreFileForm('a.txt', HASH, 'then')],
      [forms.bisectForm('HEAD~3')],
      [forms.patchForm(), { patch: 'diff' }],
      [forms.abortForm('the merge')],
      [forms.tagForm('HEAD'), { name: 'v1' }],
      [forms.deleteTagForm('v1')],
      [forms.stashForm([])],
      [forms.stashBranchForm(HASH), { name: 'x' }],
      [forms.dropStashForm(HASH, 'm')],
      [forms.pushForm(state, 'a', null)],
      [forms.fetchForm(['origin'])],
      [forms.addRemoteForm(true), { url: 'https://example.invalid/x.git' }],
      [forms.remoteUrlForm('origin', 'https://example.invalid/x.git')],
      [forms.renameRemoteForm('origin')],
      [forms.removeRemoteForm('origin')],
      [forms.deleteOnRemoteForm('branch', 'origin', 'a')],
      [forms.deleteOnRemoteForm('tag', 'origin', 'v1')],
      [forms.worktreeForm('/repo', { branch: 'a', from: null })],
      [forms.worktreeForm('/repo', { branch: null, from: HASH })],
      [forms.moveWorktreeForm('/wt')],
      [forms.lockWorktreeForm('/wt')],
      [forms.removeWorktreeForm('/wt')],
      [forms.identityForm(state)],
      [forms.ignoreForm('logs/a[1].log')],
      [forms.discardForm(['a'])],
    ];
    for (const [spec, typed] of specs) {
      const values = { ...Object.fromEntries(spec.fields.map((f) => [f.name, f.value ?? ''])), ...typed };
      const parsed = GitOp.safeParse(spec.build(values));
      expect(parsed.success, `${spec.title}: ${parsed.error?.message}`).toBe(true);
    }
    expect(forms.ignoreForm('logs/a[1].log').fields[0]).toMatchObject({ options: [{ value: '/logs/a\\[1\\].log' }, { value: '*.log' }, { value: '/logs/' }] });
    // A dotfile has no extension to ignore by.
    expect(forms.ignoreForm('.env').fields[0]).toMatchObject({ options: [{ value: '/.env' }] });
  });

  it('offers what people do next when Git refuses', () => {
    const labels = (op: GitOp, message: string) => nextSteps({ op, result: result(message) }).map((s) => s.label);
    expect(labels({ kind: 'branch-delete', branches: ['a'], force: false }, "the branch 'a' is not fully merged")).toEqual(['Delete anyway']);
    expect(labels({ kind: 'switch', branch: 'a' }, 'Your local changes to the following files would be overwritten by checkout:')).toEqual(['Stash my changes and try again']);
    expect(labels({ kind: 'push', remote: 'origin', branch: 'a', remoteBranch: 'a', setUpstream: false, force: false, tags: false }, '! [rejected] a -> a (fetch first)')).toHaveLength(2);
    expect(labels({ kind: 'pull', mode: 'ff-only', autostash: false }, 'Not possible to fast-forward, aborting.')).toEqual(['Rebase my commits on top', 'Merge instead']);
    expect(labels({ kind: 'branch-delete', branches: ['a'], force: true }, 'not fully merged')).toEqual([]);
    expect(nextSteps(null)).toEqual([]);
  });

  it('splits remote branches, finds merged ones, and names the sides of a rebase the right way round', () => {
    expect(splitRemoteBranch('origin/feature/x', ['origin'])).toEqual({ remote: 'origin', branch: 'feature/x' });
    expect(splitRemoteBranch('team/fork/x', ['team', 'team/fork'])).toEqual({ remote: 'team/fork', branch: 'x' });
    const graph = { branches: [branch('main', { current: true }), branch('done'), branch('ahead', { ahead: 1 }), branch('out', { worktree: '/w' }), branch('origin/done', { kind: 'remote' }), branch('unknown', { ahead: null })] } as GitGraph;
    expect(mergedBranches(graph, 'main').map((b) => b.name)).toEqual(['done']);
    expect(sideWords({ kind: 'rebase', step: 1, total: 2 }).theirs).toContain('your commit');
    expect(sideWords({ kind: 'merge', step: null, total: null }).ours).toContain('this branch');
  });
});

describe('HI-18 parsers', () => {
  it('reads status with renames, conflicts, spaces and new files', () => {
    const o = '0'.repeat(40);
    const out = ['# branch.oid ' + HASH, '# branch.head main', '# branch.upstream origin/main', '# branch.ab +2 -1', `1 .M N... 100644 100644 100644 ${o} ${o} a b.txt`, `2 R. N... 100644 100644 100644 ${o} ${o} R100 new.txt`, 'old.txt', `u UU N... 100644 100644 100644 100644 ${o} ${o} ${o} c.txt`, '? d.txt', ''].join('\0');
    expect(parseStatus(out)).toMatchObject({ branch: 'main', head: HASH, upstream: 'origin/main', ahead: 2, behind: 1, files: [{ path: 'a b.txt', staged: null, unstaged: 'M' }, { path: 'new.txt', oldPath: 'old.txt', staged: 'R' }, { path: 'c.txt', conflict: 'Changed on both sides' }, { path: 'd.txt', unstaged: '?' }] });
    expect(parseStatus('# branch.oid (initial)\0# branch.head (detached)\0')).toMatchObject({ head: null, branch: null });
  });

  it('reads the worktree list', () => {
    const out = `worktree /r\0HEAD ${HASH}\0branch refs/heads/main\0\0worktree /w\0HEAD ${HASH}\0detached\0locked on a drive\0\0worktree /g\0HEAD ${HASH}\0branch refs/heads/x\0prunable gone\0\0`;
    expect(parseWorktreeList(out)).toMatchObject([{ path: '/r', branch: 'main', locked: null }, { path: '/w', branch: null, locked: 'on a drive' }, { path: '/g', missing: true }]);
  });

  it('splits a typed command without a shell, and never shows a password', () => {
    expect(splitArgs(`git commit -m "a \\"b\\" $HOME" 'c d' C:\\x ''`)).toEqual(['commit', '-m', 'a "b" $HOME', 'c d', 'C:\\x', '']);
    expect(() => splitArgs('log "x')).toThrow(/quote/);
    expect(() => splitArgs('git')).toThrow(/Type a Git command/);
    expect(showCommand(['push', 'https://u:p@h/x.git', 'a b'])).toBe('git push https://h/x.git "a b"');
    expect(withoutCredentials('see https://tok@h/x and ssh://git@h/y')).toBe('see https://h/x and ssh://h/y');
    expect(firstReason('hint: x\nfatal: no such branch\nmore')).toBe('no such branch');
  });

  it('cuts patches to the chosen lines in both directions', () => {
    const patch = 'diff --git a/f b/f\nindex 1..2 100644\n--- a/f\n+++ b/f\n@@ -1,3 +1,4 @@ head\n-one\n+ONE\n two\n three\n+four\n\\ No newline at end of file\n';
    expect(parseDiff(patch).hunks[0]).toMatchObject({ oldStart: 1, newStart: 1, header: 'head' });
    const at = (l: string) => patch.split('\n').indexOf(l);
    expect(partialPatch(patch, new Set([at('+four')]), false)).toContain('@@ -1,3 +1,4 @@\n one\n two\n three\n+four\n\\ No newline');
    // Backwards, Git matches the new side: the other added line is context, the removed one is not there.
    expect(partialPatch(patch, new Set([at('+four')]), true)).toContain('@@ -1,3 +1,4 @@\n ONE\n two\n three\n+four\n');
    expect(partialPatch(patch, new Set([at(' two')]), false)).toBeNull();
  });
});

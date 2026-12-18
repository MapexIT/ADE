import type { GitOp, RebaseStep } from '@ade/contracts';
import { dirname, join, resolve, sep } from 'node:path';
import { mkdir, outputPath, readFile, rm, stat, tempDir, writeFile } from './fs.ts';
import { partialPatch } from './lines.ts';
import { git, GitError, gitOutput } from './runner.ts';
import { currentOperation, listStashes, listWorktrees, withoutCredentials, workingStatus } from './state.ts';

/** A refusal ADE words itself, before or instead of Git. */
export class GitRefused extends Error {}

/**
 * Splits what the user typed after `git` into arguments. Quotes group words; a backslash is an ordinary character
 * (Windows paths) except before a quote inside double quotes. Nothing is expanded: no shell ever sees the line. Pure.
 */
export function splitArgs(line: string): string[] {
  const out: string[] = [];
  let word = '';
  let inWord = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote) {
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"' && line[i + 1] === '"') word += line[++i];
      else word += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      inWord = true;
    } else if (/\s/.test(c)) {
      if (inWord) out.push(word);
      word = '';
      inWord = false;
    } else {
      word += c;
      inWord = true;
    }
  }
  if (quote) throw new GitRefused('A quote is not closed.');
  if (inWord) out.push(word);
  if (out[0] === 'git') out.shift();
  if (!out.length) throw new GitRefused('Type a Git command, for example: log --oneline -5');
  return out;
}

/** A command as it would be typed, with any password in an address left out. Pure. */
export const showCommand = (args: readonly string[]) =>
  ['git', ...args].map((a) => withoutCredentials(a)).map((a) => (/^[\w@%+=:,./\\{}^~-]+$/.test(a) ? a : `"${a.replace(/"/g, '\\"')}"`)).join(' ');

export interface OpContext {
  cwd: string;
  signal?: AbortSignal;
  /** Ends a process and everything it started. */
  kill?: (pid: number) => Promise<void>;
  timeoutMs?: number;
}

export interface OpDone {
  message: string;
  commands: string[];
  output: string;
}

/** Thrown when a command of an action failed; carries what had run and everything Git printed. */
export class OpFailed extends Error {
  readonly commands: string[];
  readonly output: string;
  constructor(message: string, commands: string[], output: string) {
    super(message);
    this.commands = commands;
    this.output = output;
  }
}

/** Git never waits for an editor: messages come from ADE, and what Git prepared (a merge message) is taken as it is. */
const NO_EDITOR = { GIT_EDITOR: ':', GIT_SEQUENCE_EDITOR: ':', GIT_MERGE_AUTOEDIT: 'no', GIT_PAGER: 'cat' };
const REBASE_DIR = 'ade-rebase';
const s = (n: number) => (n === 1 ? '' : 's');
const short = (rev: string) => (/^[0-9a-f]{40,64}$/.test(rev) ? rev.slice(0, 7) : rev.replace(/^refs\/(heads|tags)\//, ''));
const shortRef = (ref: string) => ref.replace(/^refs\/(remotes|heads)\//, '');

/** Runs Git for one action, keeping the commands and what they printed. */
class Run {
  readonly commands: string[] = [];
  readonly printed: string[] = [];
  readonly ctx: OpContext;
  constructor(ctx: OpContext) {
    this.ctx = ctx;
  }

  async git(args: string[], opts: { input?: string | Buffer; env?: Record<string, string>; show?: string[] } = {}): Promise<string> {
    this.commands.push(showCommand(opts.show ?? args));
    const lock = outputPath(this.ctx.cwd, (await this.ask(['rev-parse', '--git-path', 'index.lock'])).trim());
    const locked = () => stat(lock).then(() => true, () => false);
    const wasLocked = await locked();
    const r = await gitOutput(args, {
      cwd: this.ctx.cwd,
      env: { ...NO_EDITOR, ...opts.env },
      ...(opts.input !== undefined ? { input: opts.input } : {}),
      ...(this.ctx.signal ? { signal: this.ctx.signal } : {}),
      ...(this.ctx.kill ? { kill: this.ctx.kill } : {}),
      timeoutMs: this.ctx.timeoutMs ?? 15 * 60_000,
    });
    // A Git that was stopped cannot tidy up, and its lock would refuse every action after it.
    if (r.code === null && !wasLocked && (await locked())) await rm(lock, { force: true });
    const text = [r.stdout.trimEnd(), r.stderr.trimEnd()].filter(Boolean).join('\n');
    if (text) this.printed.push(withoutCredentials(text));
    if (r.code !== 0) throw this.failed(firstReason(`${r.stderr}\n${r.stdout}`) || `git ${args[0]} did not finish.`);
    return r.stdout;
  }

  /** A read-only question, not shown to the user. */
  async ask(args: string[], okCodes: number[] = []): Promise<string> {
    const r = await gitOutput(args, { cwd: this.ctx.cwd, timeoutMs: 60_000 });
    if (r.code !== 0 && !(r.code !== null && okCodes.includes(r.code))) throw new GitError(args, r.stderr, r.code);
    return r.stdout;
  }

  /** Runs a command on paths given through stdin, taken literally. */
  onPaths(args: string[], paths: readonly string[]): Promise<string> {
    const shown = paths.length > 8 ? [...paths.slice(0, 8), `(and ${paths.length - 8} more)`] : paths;
    return this.git(['--literal-pathspecs', ...args, '--pathspec-from-file=-', '--pathspec-file-nul'], { input: paths.join('\0'), show: [...args, '--', ...shown] });
  }

  onPath(args: string[], path: string): Promise<string> {
    return this.git(['--literal-pathspecs', ...args, '--', path], { show: [...args, '--', path] });
  }

  exists = (rev: string) => this.ask(['rev-parse', '--verify', '--quiet', `${rev}^{commit}`], [1]).then((o) => !!o.trim());
  failed = (message: string) => new OpFailed(message, this.commands, this.printed.join('\n'));
  done = (message: string): OpDone => ({ message, commands: this.commands, output: this.printed.join('\n') });
}

/**
 * Runs one action of the Git page in `cwd` (a checkout or worktree, at its top folder). Commands are argument arrays.
 * Throws `GitRefused` (nothing ran), or `OpFailed` (Git stopped; maybe on conflicts, which the caller checks).
 */
export async function runGitOp(op: GitOp, ctx: OpContext): Promise<OpDone> {
  const r = new Run(ctx);
  const { cwd } = ctx;
  switch (op.kind) {
    // ------------------------------------------------------------------------------------------- working files
    case 'stage':
      if (!op.paths.length) await r.git(['add', '-A']);
      else await r.onPaths(['add', '-A'], op.paths);
      return r.done(op.paths.length ? `Staged ${op.paths.length} file${s(op.paths.length)}.` : 'Staged every change.');
    case 'unstage': {
      // Never a plain `git reset`: it would also forget a merge in progress.
      const staged = (await workingStatus(cwd)).files.filter((f) => f.staged);
      const wanted = op.paths.length ? staged.filter((f) => op.paths.includes(f.path)) : staged;
      const paths = wanted.flatMap((f) => (f.staged === 'R' && f.oldPath ? [f.path, f.oldPath] : [f.path]));
      if (!paths.length) return r.done('Nothing was staged.');
      await r.onPaths((await r.exists('HEAD')) ? ['restore', '--staged'] : ['rm', '--cached', '-q', '-f'], paths);
      return r.done(`Unstaged ${wanted.length} file${s(wanted.length)}.`);
    }
    case 'discard':
      return discard(r, op.paths);
    case 'lines': {
      const diff = await workingDiff(cwd, op.path, op.action === 'unstage');
      if (diffId(diff.toString('utf8')) !== op.diffId) throw new GitRefused('The file changed since this diff was shown. Look again, then retry.');
      const reverse = op.action !== 'stage';
      const patch = partialPatch(diff.toString('latin1'), new Set(op.lines), reverse);
      if (!patch) throw new GitRefused('None of the chosen lines is a change.');
      await r.git(['apply', '--whitespace=nowarn', ...(op.action === 'discard' ? [] : ['--cached']), ...(reverse ? ['-R'] : []), '-'], { input: Buffer.from(patch, 'latin1') });
      return r.done(`${{ stage: 'Staged', unstage: 'Unstaged', discard: 'Discarded' }[op.action]} the chosen lines of ${op.path}.`);
    }
    case 'ignore': {
      const file = op.where === 'gitignore' ? join(cwd, '.gitignore') : outputPath(cwd, (await r.ask(['rev-parse', '--git-path', 'info/exclude'])).trim());
      // Added as bytes: the file may be in another encoding.
      const bytes = await readFile(file).catch(() => Buffer.alloc(0));
      const before = bytes.toString('utf8');
      const eol = before.includes('\r\n') ? '\r\n' : '\n';
      if (before.split(/\r?\n/).includes(op.pattern)) return r.done('It was ignored already.');
      if (op.where === 'exclude') await mkdir(dirname(file), { recursive: true });
      await writeFile(file, Buffer.concat([bytes, Buffer.from(`${before && !before.endsWith('\n') ? eol : ''}${op.pattern}${eol}`)]));
      r.commands.push(`(added ${op.pattern} to ${op.where === 'gitignore' ? '.gitignore' : '.git/info/exclude'})`);
      return r.done(`Git ignores ${op.pattern} now.`);
    }
    case 'commit': {
      const message = op.message.trim();
      if (!message && !op.amend) throw new GitRefused('Write a commit message first.');
      const flags = [...(op.amend ? ['--amend'] : []), ...(op.all ? ['--all'] : []), ...(op.signoff ? ['--signoff'] : []), ...(op.allowEmpty ? ['--allow-empty'] : []), ...(op.noVerify ? ['--no-verify'] : [])];
      if (message) await r.git(['commit', ...flags, '-F', '-'], { input: `${message}\n`, show: ['commit', ...flags, '-m', message.split('\n')[0]!] });
      else await r.git(['commit', ...flags, '--no-edit']);
      return r.done(op.amend ? 'Changed the last commit.' : `Committed as ${(await r.ask(['rev-parse', '--short', 'HEAD'])).trim()}.`);
    }
    case 'undo-commit': {
      if (await r.exists('HEAD~1')) {
        await r.git(['reset', '--soft', 'HEAD~1']);
        return r.done('Took the last commit back. Its changes are staged.');
      }
      // The first commit: only a branch can go back to having none. Deleting a detached HEAD would break the repository.
      const branch = (await r.ask(['symbolic-ref', '-q', 'HEAD'], [1])).trim();
      if (!branch) throw new GitRefused('This commit has no parent and HEAD is not on a branch, so there is nothing to take it back to.');
      await r.git(['update-ref', '-d', branch]);
      return r.done('Took the last commit back. Its changes are staged.');
    }
    case 'restore-file':
      await r.onPath(['restore', `--source=${op.rev}`, '--worktree'], op.path);
      return r.done(`${op.path} is as it was in ${short(op.rev)}.`);
    case 'apply-patch':
      await r.git(['apply', '--whitespace=nowarn', ...(op.staged ? ['--index'] : []), '-'], { input: op.patch });
      return r.done('Applied the patch.');

    // ------------------------------------------------------------------------------------------------ branches
    case 'branch-create':
      await r.git([...(op.checkout ? ['switch', ...(await ownBranch(r, op.name, op.from)), '-c'] : ['branch', ...(await ownBranch(r, op.name, op.from))]), op.name, ...(op.from ? [op.from] : [])]);
      return r.done(op.checkout ? `Created ${op.name} and switched to it.` : `Created ${op.name}.`);
    case 'switch':
      await r.git(['switch', op.branch]);
      return r.done(`Switched to ${op.branch}.`);
    case 'checkout-remote':
      await r.git(['switch', '-c', op.name, '--track', op.remoteBranch]);
      return r.done(`Created ${op.name}, which follows ${op.remoteBranch}, and switched to it.`);
    case 'detach':
      await r.git(['switch', '--detach', op.rev]);
      return r.done(`Checked out ${short(op.rev)} without a branch.`);
    case 'branch-rename':
      await r.git(['branch', '-m', op.from, op.to]);
      return r.done(`Renamed ${op.from} to ${op.to}.`);
    case 'branch-delete':
      await r.git(['branch', op.force ? '-D' : '-d', '--', ...op.branches]);
      return r.done(op.branches.length === 1 ? `Deleted ${op.branches[0]}.` : `Deleted ${op.branches.length} branches.`);
    case 'set-upstream':
      await r.git(op.upstream ? ['branch', `--set-upstream-to=${op.upstream}`, op.branch] : ['branch', '--unset-upstream', op.branch]);
      return r.done(op.upstream ? `${op.branch} follows ${op.upstream}.` : `${op.branch} follows nothing now.`);
    case 'fast-forward': {
      const upstream = (await r.ask(['for-each-ref', '--format=%(upstream)', `refs/heads/${op.branch}`])).trim();
      if (!upstream) throw new GitRefused(`${op.branch} follows no remote branch.`);
      const here = (await r.ask(['symbolic-ref', '--short', '-q', 'HEAD'], [1])).trim();
      if (here === op.branch) await r.git(['merge', '--ff-only', shortRef(upstream)]);
      else await r.git(['fetch', '--no-tags', '.', `${upstream}:refs/heads/${op.branch}`]);
      return r.done(`${op.branch} is up to date with ${shortRef(upstream)}.`);
    }
    case 'merge': {
      const mode = { auto: [], 'no-ff': ['--no-ff'], 'ff-only': ['--ff-only'], squash: ['--squash'] }[op.mode];
      const message = op.mode === 'squash' ? [] : op.message?.trim() ? ['-m', op.message.trim()] : ['--no-edit'];
      await r.git(['merge', ...mode, ...message, op.rev]);
      return r.done(op.mode === 'squash' ? `The changes of ${short(op.rev)} are staged. Commit them when ready.` : `Merged ${short(op.rev)}.`);
    }
    case 'rebase':
      await r.git(['rebase', ...(op.autostash ? ['--autostash'] : []), op.onto]);
      return r.done(`Moved this branch onto ${short(op.onto)}.`);
    case 'rebase-plan':
      if ((await r.ask(['rev-parse', 'HEAD'])).trim() !== op.head) throw new GitRefused('There are newer commits than this list shows. Open it again, so they are not lost.');
      await rebasePlan(r, op.base, op.steps);
      return r.done('Rewrote the commits.');

    // ------------------------------------------------------------------------------------------------- commits
    case 'cherry-pick':
      await r.git(['cherry-pick', ...(op.recordOrigin ? ['-x'] : []), ...(op.noCommit ? ['--no-commit'] : []), ...(await mainline(r, op.hashes)), ...op.hashes]);
      return r.done(op.noCommit ? 'The changes are staged. Commit them when ready.' : `Copied ${op.hashes.length} commit${s(op.hashes.length)} here.`);
    case 'revert':
      await r.git(['revert', ...(op.noCommit ? ['--no-commit'] : ['--no-edit']), ...(await mainline(r, op.hashes)), ...op.hashes]);
      return r.done(op.noCommit ? 'The opposite changes are staged. Commit them when ready.' : `Reverted ${op.hashes.length} commit${s(op.hashes.length)}.`);
    case 'reset':
      await r.git(['reset', `--${op.mode}`, op.rev]);
      return r.done(`Moved to ${short(op.rev)}. ${{ soft: 'The changes since then are staged.', mixed: 'The changes since then are kept, not staged.', hard: 'Files match that commit.' }[op.mode]}`);

    // ---------------------------------------------------------------------------------------------------- tags
    case 'tag-create': {
      const message = op.message?.trim();
      if (message) await r.git(['tag', '-a', '-F', '-', op.name, op.rev], { input: `${message}\n`, show: ['tag', '-a', '-m', message.split('\n')[0]!, op.name, op.rev] });
      else await r.git(['tag', op.name, op.rev]);
      return r.done(`Tagged ${short(op.rev)} as ${op.name}.`);
    }
    case 'tag-delete':
      await r.git(['tag', '-d', op.name]);
      return r.done(`Deleted the tag ${op.name} on this computer.`);

    // ------------------------------------------------------------------------------------------------- remotes
    case 'fetch':
      await r.git(['fetch', ...(op.prune ? ['--prune'] : []), ...(op.tags ? ['--tags'] : []), op.remote ?? '--all']);
      return r.done(`Fetched from ${op.remote ?? 'every remote'}.`);
    case 'pull': {
      const mode = { 'ff-only': ['--ff-only'], merge: ['--no-rebase', '--no-edit'], rebase: ['--rebase'] }[op.mode];
      await r.git(['pull', ...mode, ...(op.autostash ? ['--autostash'] : [])]);
      return r.done('Pulled.');
    }
    case 'push':
      await r.git([
        'push',
        ...(op.setUpstream ? ['--set-upstream'] : []),
        ...(op.force ? ['--force-with-lease', '--force-if-includes'] : []),
        ...(op.tags ? ['--tags'] : []),
        op.remote,
        `refs/heads/${op.branch}:refs/heads/${op.remoteBranch}`,
      ]);
      return r.done(`Pushed ${op.branch} to ${op.remote}${op.branch === op.remoteBranch ? '' : ` as ${op.remoteBranch}`}.`);
    case 'push-tag':
      await r.git(['push', op.remote, `refs/tags/${op.tag}`]);
      return r.done(`Pushed the tag ${op.tag} to ${op.remote}.`);
    case 'remote-branch-delete':
      await r.git(['push', op.remote, '--delete', `refs/heads/${op.branch}`]);
      return r.done(`Deleted ${op.branch} on ${op.remote}.`);
    case 'remote-tag-delete':
      await r.git(['push', op.remote, '--delete', `refs/tags/${op.tag}`]);
      return r.done(`Deleted the tag ${op.tag} on ${op.remote}.`);
    case 'remote-add':
      await r.git(['remote', 'add', op.name, op.url]);
      return r.done(`Added ${op.name}. Fetch to see its branches.`);
    case 'remote-rename':
      await r.git(['remote', 'rename', op.from, op.to]);
      return r.done(`Renamed ${op.from} to ${op.to}.`);
    case 'remote-url': {
      // The page shows the address without its password, so saving it unchanged must not take the password away.
      const now = (await r.ask(['config', '--get', `remote.${op.name}.url`], [1])).trim();
      if (now !== op.url && withoutCredentials(now) === op.url) return r.done(`The address of ${op.name} is the same as before.`);
      await r.git(['remote', 'set-url', op.name, op.url]);
      return r.done(`Changed the address of ${op.name}.`);
    }
    case 'remote-remove':
      await r.git(['remote', 'remove', op.name]);
      return r.done(`Removed ${op.name}. Nothing on the remote itself changed.`);

    // ------------------------------------------------------------------------------------------------- stashes
    case 'stash-push': {
      const before = (await listStashes(cwd)).length;
      const message = op.message.trim();
      const args = ['stash', 'push', ...(op.untracked ? ['--include-untracked'] : []), ...(op.keepIndex ? ['--keep-index'] : []), ...(message ? ['-m', message] : [])];
      if (op.paths.length) await r.onPaths(args, op.paths);
      else await r.git(args);
      return r.done((await listStashes(cwd)).length === before ? 'There was nothing to stash.' : 'Stashed your changes.');
    }
    case 'stash-apply': {
      const name = await stashName(cwd, op.sha);
      // Git puts the tracked files back before it finds an untracked one in the way, and then stops half done.
      const there = await untrackedInTheWay(r, name);
      if (there.length) throw new GitRefused(`${there.length === 1 ? 'This file is' : 'These files are'} in the stash and in the folder too: ${there.slice(0, 5).join(', ')}${there.length > 5 ? ` and ${there.length - 5} more` : ''}. Move ${there.length === 1 ? 'it' : 'them'} away first. Nothing was changed.`);
      // With the index first, so what was staged is staged again; when that does not fit, Git changes nothing.
      const args = ['stash', 'apply', '--index', name];
      const first = await gitOutput(args, { cwd, env: NO_EDITOR });
      if (first.code === 0) {
        r.commands.push(showCommand(args));
        r.printed.push(first.stdout.trimEnd());
      } else if ((await workingStatus(cwd)).files.some((f) => f.conflict)) {
        r.commands.push(showCommand(args));
        r.printed.push([first.stdout, first.stderr].join('\n').trim());
        throw r.failed('The stash conflicts with your files. The stash was kept.');
      } else await r.git(['stash', 'apply', name]);
      if (op.pop) await r.git(['stash', 'drop', await stashName(cwd, op.sha)]); // looked up again: another worktree may have stashed
      return r.done(op.pop ? 'Applied the stash and removed it from the list.' : 'Applied the stash. It is still in the list.');
    }
    case 'stash-drop':
      await r.git(['stash', 'drop', await stashName(cwd, op.sha)]);
      return r.done('Deleted the stash.');
    case 'stash-branch':
      await r.git(['stash', 'branch', op.name, await stashName(cwd, op.sha)]);
      return r.done(`Created ${op.name} with the stashed changes.`);

    // ----------------------------------------------------------------------------------------------- worktrees
    case 'worktree-add': {
      if (op.newBranch && !op.branch) throw new GitRefused('Name the new branch.');
      const from = op.from ? [op.from] : [];
      const args = op.newBranch ? [...(await ownBranch(r, op.branch!, op.from)), '-b', op.branch!, op.path, ...from] : op.branch ? [op.path, op.branch] : ['--detach', op.path, ...from];
      await r.git(['worktree', 'add', ...args]);
      return r.done(`Added a worktree at ${op.path}.`);
    }
    case 'worktree-remove': {
      const branch = (await listWorktrees(cwd)).find((w) => samePath(outputPath(cwd, w.path), op.path))?.branch;
      await r.git(['worktree', 'remove', ...(op.force ? ['--force'] : []), op.path]);
      return r.done(`Removed the worktree.${branch ? ` Its branch ${branch} stays.` : ''}`);
    }
    case 'worktree-move':
      await r.git(['worktree', 'move', op.path, op.to]);
      return r.done(`Moved the worktree to ${op.to}.`);
    case 'worktree-lock':
      await r.git(['worktree', 'lock', ...(op.reason ? ['--reason', op.reason] : []), op.path]);
      return r.done('Locked the worktree: Git will not remove or prune it.');
    case 'worktree-unlock':
      await r.git(['worktree', 'unlock', op.path]);
      return r.done('Unlocked the worktree.');
    case 'worktree-prune':
      await r.git(['worktree', 'prune', '--verbose']);
      return r.done('Forgot the worktrees whose folder is gone.');
    case 'worktree-repair':
      await r.git(['worktree', 'repair']);
      return r.done('Repaired the links between the repository and its worktrees.');

    // --------------------------------------------------------------------------------------------- in progress
    case 'continue':
    case 'skip':
    case 'abort': {
      const now = await currentOperation(cwd);
      if (!now) throw new GitRefused('No operation is in progress any more.');
      if (now.kind === 'bisect') throw new GitRefused('Use Good, Bad or Skip, or end the bisect.');
      const name = now.kind === 'apply' ? 'am' : now.kind;
      if (op.kind === 'skip' && name === 'merge') throw new GitRefused('A merge has nothing to skip. Continue or abort it.');
      if (op.kind === 'skip' && name === 'rebase') await forgetMessage(r);
      await r.git([name, `--${op.kind}`]);
      const label = now.kind === 'apply' ? 'patch' : now.kind;
      const left = await currentOperation(cwd);
      return r.done(op.kind === 'abort' ? `Stopped the ${label}. Everything is as it was before it.` : left ? `The ${label} goes on.` : `Finished the ${label}.`);
    }
    case 'resolve':
      for (const p of op.paths) await resolveFile(r, p, op.side);
      return r.done(`Marked ${op.paths.length} file${s(op.paths.length)} as resolved.`);

    // ------------------------------------------------------------------------------------------------- the rest
    case 'bisect-start':
      return r.done(bisectWords(await r.git(['bisect', 'start', op.bad, op.good])));
    case 'bisect-mark':
      return r.done(bisectWords(await r.git(['bisect', op.as])));
    case 'bisect-reset':
      await r.git(['bisect', 'reset']);
      return r.done('Ended the bisect and went back to where you were.');
    case 'submodule-update':
      await r.git(['submodule', 'update', '--init', '--recursive']);
      return r.done('Updated the submodules.');
    case 'submodule-sync':
      await r.git(['submodule', 'sync', '--recursive']);
      return r.done('Took the submodule addresses from .gitmodules.');
    case 'identity':
      await r.git(['config', '--local', 'user.name', op.name]);
      await r.git(['config', '--local', 'user.email', op.email]);
      return r.done('Commits in this repository use this name and email.');
    case 'gc':
      await r.git(['gc', '--quiet']);
      return r.done('Tidied the repository.');
    case 'fsck': {
      const out = await r.git(['fsck', '--no-progress', '--no-dangling']);
      return r.done(out.trim() ? 'Git checked the repository. See what it printed.' : 'Git found no problem in the repository.');
    }
    case 'command': {
      const args = splitArgs(op.line);
      await r.git(args);
      return r.done(`git ${args[0]} finished.`);
    }
  }
}

async function discard(r: Run, paths: readonly string[]): Promise<OpDone> {
  const { cwd } = r.ctx;
  const files = new Map((await workingStatus(cwd)).files.map((f) => [f.path, f]));
  const wanted = paths.flatMap((p) => files.get(p) ?? []);
  const conflict = wanted.find((f) => f.conflict);
  if (conflict) throw new GitRefused(`${conflict.path} has a conflict. Resolve it, or abort the operation.`);
  const submodule = wanted.find((f) => f.submodule);
  if (submodule) throw new GitRefused(`${submodule.path} is a submodule. Use Update submodules, or discard inside that folder.`);
  const tracked = wanted.filter((f) => f.unstaged && f.unstaged !== '?').map((f) => f.path);
  const untracked = wanted.filter((f) => f.unstaged === '?').map((f) => f.path);
  const root = resolve(cwd);
  for (const p of untracked) {
    if (!resolve(root, p).startsWith(root + sep)) throw new GitRefused(`${p} is not inside this folder.`);
    // An untracked folder listed with a slash is a repository of its own; it is never deleted from here.
    if (p.endsWith('/')) throw new GitRefused(`${p} is a Git repository of its own. Delete it yourself if you mean to.`);
  }
  if (tracked.length) await r.onPaths(['restore', '--worktree'], tracked);
  for (const p of untracked) await rm(resolve(root, p), { force: true });
  if (untracked.length) r.commands.push(`(deleted ${untracked.length} untracked file${s(untracked.length)})`);
  const n = tracked.length + untracked.length;
  return r.done(n ? `Discarded the changes in ${n} file${s(n)}.` : 'There was nothing to discard.');
}

async function resolveFile(r: Run, path: string, side: 'ours' | 'theirs' | 'as-is'): Promise<void> {
  if (side === 'as-is') {
    const text = await readFile(join(r.ctx.cwd, path)).then((b) => b.toString('latin1'), () => '');
    if (/^<{7} /m.test(text) && /^>{7} /m.test(text)) throw new GitRefused(`${path} still has conflict markers. Edit the file first, or choose a side.`);
    await r.onPath(['add', '-A'], path);
    return;
  }
  const stage = side === 'ours' ? ' 2' : ' 3';
  const there = (await r.ask(['--literal-pathspecs', 'ls-files', '-u', '--', path])).split('\n').some((l) => l.split('\t')[0]!.endsWith(stage));
  if (!there) return void (await r.onPath(['rm', '-q', '-f'], path)); // that side deleted it
  await r.onPath(['checkout', `--${side}`], path);
  await r.onPath(['add'], path);
}

/**
 * Git makes a new branch follow the remote branch it starts from, so "fix" made from origin/main would be pushed to the
 * remote's main. It may only follow a remote branch of its own name.
 */
async function ownBranch(r: Run, name: string, from: string | null | undefined): Promise<string[]> {
  const ref = from ? (await r.ask(['rev-parse', '--symbolic-full-name', from, '--'], [128]).catch(() => '')).split('\n')[0]!.trim() : '';
  return ref.startsWith('refs/remotes/') && !ref.endsWith(`/${name}`) ? ['--no-track'] : [];
}

/** The untracked files a stash holds that the folder has too. */
async function untrackedInTheWay(r: Run, stash: string): Promise<string[]> {
  const files = (await r.ask(['ls-tree', '-r', '--name-only', '-z', '--full-tree', `${stash}^3`], [128]).catch(() => '')).split('\0').filter(Boolean);
  if (!files.length) return [];
  const top = outputPath(r.ctx.cwd, (await r.ask(['rev-parse', '--show-toplevel'])).trim());
  const found = await Promise.all(files.map((f) => stat(join(top, f)).then(() => f, () => null)));
  return found.filter((f): f is string => f !== null);
}

/** In an "Edit commits" rebase, the step after a skipped commit gives it its new message: without it the commit before would get that one. */
async function forgetMessage(r: Run): Promise<void> {
  const list = outputPath(r.ctx.cwd, (await r.ask(['rev-parse', '--git-path', 'rebase-merge/git-rebase-todo'])).trim());
  const todo = await readFile(list).then((b) => b.toString('utf8'), () => null);
  if (!todo) return;
  const lines = todo.split('\n');
  const next = lines.findIndex((l) => l.trim() && !l.startsWith('#'));
  if (next === -1 || !lines[next]!.startsWith('exec ') || !lines[next]!.includes(`${REBASE_DIR}/`)) return;
  lines.splice(next, 1);
  await writeFile(list, lines.join('\n'));
}

async function stashName(cwd: string, sha: string): Promise<string> {
  const at = (await listStashes(cwd)).findIndex((x) => x.sha.startsWith(sha));
  if (at === -1) throw new GitRefused('That stash is gone.');
  return `stash@{${at}}`;
}

/** `-m 1` when the one commit is a merge; Git needs to be told which side to compare with. */
async function mainline(r: Run, hashes: readonly string[]): Promise<string[]> {
  const parents = await Promise.all(hashes.map(async (h) => (await r.ask(['rev-list', '--parents', '-n', '1', h])).trim().split(' ').length - 1));
  if (!parents.some((n) => n > 1)) return [];
  if (hashes.length > 1) throw new GitRefused('One of these commits is a merge. Do merges one at a time.');
  return ['-m', '1'];
}

/**
 * An interactive rebase without an editor. Git asks its "sequence editor" for the list of steps; ADE's is a fixed
 * command that copies the list it wrote. New messages are files in the repository's own Git folder, so the rebase
 * can stop on a conflict and still find them when it continues, also after ADE was closed.
 */
async function rebasePlan(r: Run, base: string | null, steps: readonly RebaseStep[]): Promise<void> {
  const { cwd } = r.ctx;
  const first = steps.find((x) => x.action !== 'drop');
  if (!first) throw new GitRefused('Keep at least one commit. To remove them all, reset the branch instead.');
  if (first.action === 'squash' || first.action === 'fixup') throw new GitRefused('The first commit has nothing before it to join. Move it, or choose another action.');
  const dir = outputPath(cwd, (await r.ask(['rev-parse', '--git-path', REBASE_DIR])).trim());
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const todo: string[] = [];
  for (const [i, step] of steps.entries()) {
    const full = (await r.ask(['rev-parse', '--verify', `${step.hash}^{commit}`])).trim();
    if (step.action === 'drop') {
      todo.push(`drop ${full}`);
      continue;
    }
    todo.push(`${step.action === 'squash' || step.action === 'fixup' ? 'fixup' : 'pick'} ${full}`);
    if (step.action === 'fixup' || step.message === null) continue;
    await writeFile(join(dir, `${i}.txt`), `${step.message.trim()}\n`);
    // A constant line with a number in it: the shell Git starts here sees no text of the user's.
    todo.push(`exec git commit --amend --quiet --no-verify --allow-empty --cleanup=whitespace -F "$(git rev-parse --git-path ${REBASE_DIR}/${i}.txt)"`);
  }
  const tmp = await tempDir(cwd, 'ade-rebase-');
  try {
    const list = join(tmp, 'todo');
    await writeFile(list, `${todo.join('\n')}\n`);
    await r.git(['rebase', '-i', '--autostash', '--no-autosquash', '--no-rebase-merges', '--empty=keep', ...(base ? [base] : ['--root'])], {
      env: { GIT_SEQUENCE_EDITOR: 'cat "$ADE_REBASE_TODO" >', ADE_REBASE_TODO: process.platform === 'win32' ? list.replace(/\\/g, '/') : list },
    });
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

function bisectWords(out: string): string {
  const found = /^([0-9a-f]{40,64}) is the first '?(?:bad|new)'? commit/m.exec(out);
  if (found) return `Found it: ${found[1]!.slice(0, 7)} is the first bad commit.`;
  const left = /roughly (\d+) steps?/.exec(out);
  return `Test this version, then say Good or Bad.${left ? ` About ${left[1]} step${s(Number(left[1]))} left.` : ''}`;
}

/** Git's own reason: its first `fatal:` or `error:` line without that word, else a conflict, else the last line. Pure. */
export function firstReason(text: string): string {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const line = lines.find((l) => /^(fatal|error): /.test(l)) ?? lines.find((l) => l.startsWith('CONFLICT')) ?? lines.at(-1) ?? '';
  return withoutCredentials(line.replace(/^(fatal|error): /, '')).slice(0, 500);
}

/**
 * Git's diff of one working file: the index against HEAD, or the file against the index (all of it when untracked). A
 * file in conflict is compared with this side (`--ours`), so the markers and the other side show as added lines.
 */
export const workingDiffText = async (cwd: string, path: string, staged: boolean, oldPath: string | null = null) => (await workingDiff(cwd, path, staged, oldPath)).toString('utf8');

/** The same diff as bytes: a file need not be UTF-8, and a patch made from decoded text would not match it. */
async function workingDiff(cwd: string, path: string, staged: boolean, oldPath: string | null = null): Promise<Buffer> {
  const base = ['--literal-pathspecs', 'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/'];
  const diff = await git([...base, ...(staged ? ['--cached', '-M'] : ['--ours']), '--', ...(oldPath ? [oldPath] : []), path], { cwd, binary: true });
  if (diff.length || staged) return diff;
  const tracked = (await gitOutput(['--literal-pathspecs', 'ls-files', '--', path], { cwd })).stdout.trim();
  if (tracked || !(await stat(join(cwd, path)).catch(() => null))?.isFile()) return Buffer.alloc(0);
  return git([...base, '--no-index', '--', '/dev/null', path], { cwd, binary: true, okCodes: [1] });
}

/** Changes whenever the diff does (FNV-1a over its text, and its length). Pure. */
export function diffId(diff: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < diff.length; i++) h = Math.imul(h ^ diff.charCodeAt(i), 0x01000193);
  return `${diff.length.toString(36)}-${(h >>> 0).toString(36)}`;
}

const samePath = (a: string, b: string) => (process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b));

/** The folder `path` names among the repository's worktrees, as a host path; null when it is none of them. */
export async function worktreeAt(root: string, path: string): Promise<string | null> {
  return (await listWorktrees(root)).map((w) => outputPath(root, w.path)).find((p) => samePath(p, path)) ?? null;
}

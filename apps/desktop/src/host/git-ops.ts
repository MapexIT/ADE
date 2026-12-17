import {
  RpcError,
  type DiffText,
  type GitBlameLine,
  type GitComparison,
  type GitForecast,
  type GitHistoryEntry,
  type GitListedCommit,
  type GitOp,
  type GitOpKind,
  type GitOpResult,
  type GitRebasePlan,
  type GitReflogEntry,
  type GitState,
  type GitWorkingDiff,
  type GitWorktree,
  type Session,
} from '@ade/contracts';
import {
  changedFiles,
  currentBranch,
  currentOperation,
  deleteRefs,
  diffId,
  fileAt,
  filesOf,
  git,
  GitError,
  gitOutput,
  GitRefused,
  ignoredByGit,
  ignoredInTheWay,
  listStashes,
  listSubmodules,
  listTags,
  listWorktrees,
  looksBinary,
  OpFailed,
  operationMark,
  outputPath,
  parseRemotes,
  runGitOp,
  snapshot,
  withoutCredentials,
  workingDiffText,
  workingStatus,
  worktreeAt,
  type OpDone,
} from '@ade/git';
import { givenTitle, isTerminal } from '@ade/session-core';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { branchConfig, canGoBack, changedSomething, changeOf, checkedOutElsewhere, joinChanges, keepChange, movedSomething, onlyFiles, takeSnap, UNDO_REFS, undoChange, type Change } from './git-undo.ts';
import type { Repositories } from './repositories.ts';

const SEP = '\x1f';
const MAX_FILES = 5000;
const MAX_HISTORY = 60;
const MAX_DIFF = 2_000_000;
/** What removed worktrees held that nothing else has. Never cleared: it is the only copy. */
const REMOVED_REFS = 'refs/ade/removed-worktrees';

/** Actions that leave the folder's files, index and HEAD alone, so a busy session or a trial there does not matter. */
const OUTSIDE: ReadonlySet<GitOpKind> = new Set<GitOpKind>([
  'fetch', 'push', 'push-tag', 'remote-branch-delete', 'remote-tag-delete', 'remote-add', 'remote-rename', 'remote-url', 'remote-remove',
  'tag-create', 'tag-delete', 'branch-delete', 'set-upstream', 'identity', 'gc', 'fsck', 'stash-drop',
  'worktree-add', 'worktree-remove', 'worktree-move', 'worktree-lock', 'worktree-unlock', 'worktree-prune', 'worktree-repair', 'submodule-sync',
]);
/** Actions that would take a session's worktree off its branch or its base commit, which Review and Land measure from. */
const MOVES_SESSION: ReadonlySet<GitOpKind> = new Set<GitOpKind>(['switch', 'checkout-remote', 'detach', 'rebase', 'rebase-plan', 'reset', 'stash-branch', 'bisect-start']);
/** Nothing here changes a branch, tag, stash or file of the user's that ADE could put back. */
const NOT_RECORDED: ReadonlySet<GitOpKind> = new Set<GitOpKind>([
  'fetch', 'push', 'push-tag', 'remote-branch-delete', 'remote-tag-delete', 'remote-add', 'remote-rename', 'remote-url', 'remote-remove',
  'set-upstream', 'identity', 'gc', 'fsck', 'worktree-add', 'worktree-remove', 'worktree-move', 'worktree-lock', 'worktree-unlock', 'worktree-prune', 'worktree-repair',
  'submodule-update', 'submodule-sync', 'bisect-start', 'bisect-mark', 'bisect-reset', 'abort',
  'resolve', // Git forgets the conflict itself, which undo could not bring back
]);

interface HistoryRecord {
  id: string;
  time: string;
  label: string;
  kind: GitOpKind | 'undo';
  commands: string[];
  worktree: string;
  status: GitHistoryEntry['status'];
  /** What it did, when that can be undone. */
  change: Change | null;
  /** While it has stopped: the operation in progress, so the steps that finish it are undone together with it. */
  mark?: string | null;
}

export interface GitOpsDeps {
  repos: Repositories;
  /** One small JSON file per workspace: what was done, so it can be undone after a restart. No file content. */
  dir: string;
  hasActiveTurn(sessionId: string): boolean;
  /** Ends a process and everything it started. */
  kill?(pid: number): Promise<void>;
  /** Why the checkout must not change now (a trial shows in it, RV-26); null when it may. */
  trialReason(workspaceId: string): string | null;
  changed(workspaceId: string): void;
}

const conflicted = async (cwd: string): Promise<string[]> => (await workingStatus(cwd).catch(() => null))?.files.filter((f) => f.conflict).map((f) => f.path) ?? [];

/** HI-18: the Git page's actions, over the user's checkout or any worktree of the repository. */
export class GitOpsService {
  /** One action at a time per repository: Git locks its refs and index anyway, and undo needs a clean before and after. */
  private readonly running = new Map<string, { label: string; abort: AbortController }>();
  private readonly records = new Map<string, HistoryRecord[]>();
  private readonly deps: GitOpsDeps;

  constructor(deps: GitOpsDeps) {
    this.deps = deps;
  }

  dispose(): void {
    for (const r of this.running.values()) r.abort.abort();
  }

  // ------------------------------------------------------------------------------------------------ where

  private root(workspaceId: string): string {
    const ws = this.deps.repos.workspaces.get(workspaceId);
    if (!ws) throw new RpcError('not_found', 'Unknown workspace.');
    return ws.rootPath;
  }

  /** The folder to act on. Only the checkout and the repository's own worktrees are accepted. */
  private async folder(workspaceId: string, worktree: string | null): Promise<string> {
    const root = this.root(workspaceId);
    if (!worktree || resolve(worktree) === resolve(root)) return root;
    const found = await worktreeAt(root, worktree);
    if (!found) throw new RpcError('not_a_worktree', 'That folder is not a worktree of this repository any more.');
    return found;
  }

  private liveSessions(workspaceId: string): Session[] {
    return this.deps.repos.sessions.list(workspaceId).filter((s) => !isTerminal(s.state));
  }

  private sessionAt(workspaceId: string, folder: string): Session | undefined {
    const root = resolve(this.root(workspaceId));
    const at = samePath(folder, root) ? null : folder;
    return this.liveSessions(workspaceId).find((s) => (at === null ? s.inPlace : !s.inPlace && !!s.worktreePath && samePath(s.worktreePath, at)));
  }

  private busy(s: Session): boolean {
    return s.state === 'working' || s.state === 'starting' || s.state === 'waiting-on-user' || this.deps.hasActiveTurn(s.id);
  }

  private blocked(workspaceId: string, folder: string): string | null {
    const s = this.sessionAt(workspaceId, folder);
    if (s && this.busy(s)) return `An agent is working in this folder ("${givenTitle(s)}"). Wait for its turn to end, or cancel it.`;
    return samePath(folder, this.root(workspaceId)) ? this.deps.trialReason(workspaceId) : null;
  }

  /** Refuses, in words, what would damage a session or a trial. */
  private guard(workspaceId: string, folder: string, op: GitOp): void {
    const refuse = (message: string) => {
      throw new RpcError('refused', message);
    };
    if (!outside(op)) {
      const why = this.blocked(workspaceId, folder);
      if (why) refuse(why);
    }
    const here = this.sessionAt(workspaceId, folder);
    if (here && !here.inPlace && (MOVES_SESSION.has(op.kind) || (op.kind === 'branch-create' && op.checkout) || (op.kind === 'pull' && op.mode === 'rebase')))
      refuse(`This worktree belongs to the session "${givenTitle(here)}", and its review is measured from the commit it started at. Do this in your checkout, or land or discard the session first.`);
    const owner = (branch: string) => this.liveSessions(workspaceId).find((s) => s.branch === branch && !s.inPlace);
    const names = op.kind === 'branch-delete' ? op.branches : op.kind === 'branch-rename' ? [op.from] : [];
    for (const b of names) {
      const s = owner(b);
      if (s) refuse(`${b} belongs to the session "${givenTitle(s)}". Land or discard the session instead.`);
    }
    if (op.kind === 'worktree-remove' || op.kind === 'worktree-move') {
      const s = this.sessionAt(workspaceId, op.path);
      if (s) refuse(`That worktree belongs to the session "${givenTitle(s)}". Land or discard the session instead.`);
    }
  }

  // ------------------------------------------------------------------------------------------------ state

  async state(workspaceId: string, worktree: string | null): Promise<GitState> {
    const cwd = await this.folder(workspaceId, worktree);
    const [status, operation, remotes, tags, stashes, worktrees, submodules, name, email] = await Promise.all([
      workingStatus(cwd),
      currentOperation(cwd),
      git(['remote', '-v'], { cwd }).then(parseRemotes),
      listTags(cwd),
      listStashes(cwd),
      this.worktrees(workspaceId, cwd),
      listSubmodules(cwd),
      git(['config', 'user.name'], { cwd, okCodes: [1] }),
      git(['config', 'user.email'], { cwd, okCodes: [1] }),
    ]);
    const history = this.history(workspaceId).filter((r) => samePath(r.worktree, cwd));
    // What changed nothing ADE could put back (a fetch, a push, `git log`) does not stand in the way of undoing what came before it.
    const open = history.filter(canUndo);
    // In the middle of a merge or rebase only files can be put back.
    const now = (r: HistoryRecord | undefined) => (r && (!operation || onlyFiles(r.change!)) ? r : undefined);
    const undo = now(open.find((r) => r.kind !== 'undo'));
    // After one redo, the undo before it can be redone too.
    const redo = now(open.find((r) => !r.label.startsWith('Redo: ')));
    return {
      ...status,
      worktree: cwd,
      files: status.files.slice(0, MAX_FILES),
      filesTruncated: status.files.length > MAX_FILES,
      operation,
      remotes,
      tags,
      stashes,
      worktrees,
      submodules,
      identity: { name: name.trim(), email: email.trim() },
      blocked: this.blocked(workspaceId, cwd),
      undo: undo ? { id: undo.id, label: undo.label } : null,
      redo: redo?.kind === 'undo' ? { id: redo.id, label: redo.label.replace(/^Undo: /, '') } : null,
    };
  }

  private async worktrees(workspaceId: string, cwd: string): Promise<GitWorktree[]> {
    return (await listWorktrees(cwd)).map((w, i) => {
      const path = outputPath(cwd, w.path);
      const s = this.sessionAt(workspaceId, path);
      return { path, branch: w.branch, head: w.head, main: i === 0, locked: w.locked, missing: w.missing, session: s ? { id: s.id, title: givenTitle(s), state: s.state } : null };
    });
  }

  // ------------------------------------------------------------------------------------------------ actions

  cancel(workspaceId: string): { cancelled: boolean } {
    const r = this.running.get(this.root(workspaceId));
    r?.abort.abort();
    return { cancelled: !!r };
  }

  private async exclusively<T>(workspaceId: string, label: string, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const key = this.root(workspaceId);
    const now = this.running.get(key);
    if (now) throw new RpcError('busy', `Git is still busy: ${now.label}. Wait for it, or press Stop.`);
    const abort = new AbortController();
    this.running.set(key, { label, abort });
    try {
      return await fn(abort.signal);
    } finally {
      this.running.delete(key);
      this.deps.changed(workspaceId);
    }
  }

  async run(workspaceId: string, worktree: string | null, op: GitOp): Promise<GitOpResult> {
    const cwd = await this.folder(workspaceId, worktree);
    await checkNames(cwd, op);
    this.guard(workspaceId, cwd, op);
    const label = labelOf(op);
    const here = this.sessionAt(workspaceId, cwd);
    return this.exclusively(workspaceId, label, async (signal) => {
      const id = randomUUID();
      const own = here && !here.inPlace ? here : null;
      const operation = await currentOperation(cwd);
      const clashing = new Set(await conflicted(cwd));
      const mark = operation && (await operationMark(cwd));
      // One that ended in another tool: what it did since is not ADE's to undo.
      for (const r of this.history(workspaceId)) if (r.mark && r.mark !== mark && samePath(r.worktree, cwd)) Object.assign(r, { mark: null, change: null });
      const started = mark ? this.history(workspaceId).find((r) => r.mark === mark && samePath(r.worktree, cwd)) : undefined;
      if (own && (op.kind === 'undo-commit' || (op.kind === 'commit' && op.amend)) && own.baseCommit === (await headOf(cwd))) throw new RpcError('refused', `The last commit here is where the session "${givenTitle(own)}" started, and its review is measured from it.`);
      await this.guardIgnored(cwd, op, signal);
      const kept = op.kind === 'worktree-remove' ? await this.keepRemoved(cwd, op.path, op.force, id) : '';
      const folder = !outside(op);
      const before = NOT_RECORDED.has(op.kind) ? null : await takeSnap(cwd, folder, !indexOnly(op));
      const elsewhere = before ? await checkedOutElsewhere(cwd) : new Set<string>();
      const config = before && (op.kind === 'branch-delete' || op.kind === 'command') ? await branchConfig(cwd, Object.keys(before.refs).filter((x) => x.startsWith('refs/heads/')).map((x) => x.slice(11))) : [];

      let done: OpDone;
      let status: GitOpResult['status'] = 'done';
      try {
        done = await runGitOp(op, { cwd, signal, ...(this.deps.kill ? { kill: this.deps.kill } : {}) });
      } catch (err) {
        if (kept) await deleteRefs(cwd, `${REMOVED_REFS}/${id}/`).catch(() => undefined);
        if (err instanceof GitRefused) throw new RpcError('refused', err.message);
        if (!(err instanceof OpFailed)) throw err;
        done = { message: err.message, commands: err.commands, output: err.output };
        status = 'failed';
      }
      const conflicts = await conflicted(cwd);
      const left = await currentOperation(cwd).catch(() => null);
      const step = op.kind === 'continue' || op.kind === 'skip';
      if (op.kind !== 'resolve' && op.kind !== 'stage' && folder) {
        // Conflicts that were there before are not this action's: discarding another file during a merge is just done.
        if (step ? conflicts.length && (status === 'done' || left) : conflicts.some((p) => !clashing.has(p))) status = 'conflicts';
        else if (status === 'failed' && left && left.kind !== 'bisect' && !operation) status = 'conflicts';
      }
      const [have, them] = conflicts.length === 1 ? ['file has', 'it'] : ['files have', 'them'];
      let message =
        status !== 'conflicts'
          ? `${done.message}${status === 'done' ? kept : ''}`
          : !conflicts.length
            ? `Git stopped: ${done.message}`
            : left
              ? `Git stopped: ${conflicts.length} ${have} conflicts. Resolve ${them}, then continue, or abort.`
              : `${conflicts.length} ${have} conflicts. Resolve ${them}; there is nothing to continue afterwards.`;

      let change = before && (await changeOf(cwd, op, operation, folder, before, await takeSnap(cwd, folder, !indexOnly(op)), elsewhere, config));
      if (own && (await movedSession(cwd, own))) {
        // A typed command can do what the buttons refuse. The session's review would no longer mean anything.
        const back = await this.putSessionBack(cwd, change, !!left && !operation);
        message = `This worktree belongs to the session "${givenTitle(own)}" and must stay on its branch and after the commit it started at. ${back ? 'ADE put it back.' : 'ADE could not put it back: use the reflog.'}`;
        status = 'failed';
        change = null;
      }

      let undoId: string | null = null;
      const record = (more: Partial<HistoryRecord>): HistoryRecord => ({ id, time: new Date().toISOString(), label, kind: op.kind, commands: done.commands, worktree: cwd, status, change: null, ...more });
      const finishes = step || (op.kind === 'commit' && !op.amend);
      if (finishes && started?.change && change) {
        const whole = joinChanges(started.change, change);
        if (status === 'done' && !left) {
          await keepChange(cwd, id, whole);
          this.drop(workspaceId, started.id);
          this.add(workspaceId, record({ label: started.label, kind: started.kind, change: whole }));
          undoId = canGoBack(whole) ? id : null;
        } else {
          await keepChange(cwd, started.id, whole);
          Object.assign(started, { change: whole, mark: left && (await operationMark(cwd)) });
          this.add(workspaceId, record({}));
        }
      } else {
        // A step of an operation ADE did not see begin cannot be undone by itself: Git has forgotten the rest of it.
        const worth = change && (status === 'failed' ? movedSomething(change) : changedSomething(change)) && (!operation || onlyFiles(change));
        if (change && worth) {
          await keepChange(cwd, id, change);
          if (status === 'failed') message += ' Part of it was done; Undo takes that back.';
          if (canGoBack(change)) undoId = id;
        }
        if (op.kind === 'abort' && status === 'done') for (const r of this.history(workspaceId)) if (r.mark && samePath(r.worktree, cwd)) Object.assign(r, { status: 'undone', change: null, mark: null });
        this.add(workspaceId, record(change && worth ? { change, mark: status === 'conflicts' && left && (!operation || step) ? await operationMark(cwd) : null } : {}));
      }
      this.deps.repos.audit.append({ workspaceId, sessionId: null, actor: 'user', action: `git.${op.kind}`, detail: { commands: done.commands, worktree: cwd, status } });
      return { status, message, commands: done.commands, output: done.output, conflicts, undoId };
    });
  }

  /** Git writes over a file it ignores without a word when the other side has one, and no snapshot holds it. */
  private async guardIgnored(cwd: string, op: GitOp, signal: AbortSignal): Promise<void> {
    const rev =
      op.kind === 'switch' ? `refs/heads/${op.branch}`
      : op.kind === 'checkout-remote' ? op.remoteBranch
      : op.kind === 'branch-create' && op.checkout ? op.from
      : op.kind === 'detach' || op.kind === 'merge' || op.kind === 'restore-file' || (op.kind === 'reset' && op.mode === 'hard') ? op.rev
      : op.kind === 'rebase' ? op.onto
      : op.kind === 'fast-forward' && (await currentBranch(cwd)) === op.branch ? `${op.branch}@{upstream}`
      : op.kind === 'pull' ? '@{upstream}'
      : null;
    // What a pull brings is known only once it is fetched. When that fails, the pull itself says why.
    if (op.kind === 'pull' && (await ignoredByGit(cwd)).length) await gitOutput(['fetch'], { cwd, env: { GIT_TERMINAL_PROMPT: '0' }, timeoutMs: 15 * 60_000, signal, ...(this.deps.kill ? { kill: this.deps.kill } : {}) });
    let path = rev && (await ignoredInTheWay(cwd, rev, op.kind === 'restore-file' ? [op.path] : null));
    let from = rev ?? '';
    // These bring only what one commit changed, not all of its files.
    for (const commit of op.kind === 'cherry-pick' ? op.hashes : op.kind === 'stash-apply' || op.kind === 'stash-branch' ? [op.sha] : []) {
      path ||= await ignoredInTheWay(cwd, commit, await filesOf(cwd, commit));
      if (path && !from) from = commit.slice(0, 7);
    }
    if (path) throw new RpcError('refused', `Git ignores ${path} here, but ${from === '@{upstream}' ? 'the remote branch' : from.replace(/^refs\/heads\//, '').replace('@{upstream}', ' on the remote')} has its own version, which would replace yours for good. Move or rename your file first.`);
  }

  /** Keeps, under a ref that stays, what only the worktree has: changed files, and commits on no branch. Refuses when it cannot. */
  private async keepRemoved(cwd: string, path: string, force: boolean, id: string): Promise<string> {
    const w = (await listWorktrees(cwd)).find((x) => samePath(outputPath(cwd, x.path), path));
    if (!w) return '';
    let said = '';
    if (force && !w.missing) {
      const { files } = await workingStatus(path);
      const own = files.find((f) => f.path.endsWith('/') || f.submodule);
      if (own) throw new RpcError('refused', `${own.path} in that worktree is a Git repository of its own with work in it. Move it out first: ADE cannot keep a copy.`);
      if (files.length) {
        const kept = await snapshot(path, `${REMOVED_REFS}/${id}/files`, 'ADE: a worktree that was removed with changes').catch((err: unknown) => {
          throw new RpcError('refused', `ADE could not keep a copy of the changed files, so the worktree stays: ${err instanceof GitError ? err.stderr.trim() : (err as Error).message}`);
        });
        said += ` Its files were kept as commit ${kept.slice(0, 7)}.`;
      }
    }
    if (!w.branch && w.head && !(await git(['for-each-ref', '--count=1', `--contains=${w.head}`, 'refs/heads', 'refs/tags', 'refs/remotes'], { cwd })).trim()) {
      await git(['update-ref', `${REMOVED_REFS}/${id}/head`, w.head], { cwd });
      said += ` Its commits are on no branch; they were kept up to ${w.head.slice(0, 7)}.`;
    }
    return said;
  }

  private async putSessionBack(cwd: string, change: Change | null, abort: boolean): Promise<boolean> {
    try {
      if (abort) await runGitOp({ kind: 'abort' }, { cwd });
      else if (change) await undoChange(cwd, change, true);
      return abort || !!change;
    } catch {
      return false;
    }
  }

  // ------------------------------------------------------------------------------------------------ undo

  async undo(workspaceId: string, worktree: string | null, id: string): Promise<GitOpResult> {
    const record = this.history(workspaceId).find((r) => r.id === id);
    if (!record || !canUndo(record)) throw new RpcError('refused', 'That action cannot be undone any more.');
    const change = record.change!;
    const cwd = await this.folder(workspaceId, worktree);
    if (!samePath(cwd, record.worktree)) throw new RpcError('refused', `That happened in ${record.worktree}. Choose that folder first.`);
    const why = change.folder ? this.blocked(workspaceId, cwd) : null;
    if (why) throw new RpcError('refused', why);
    return this.exclusively(workspaceId, 'undo', async () => {
      const typed = record.kind === 'command' && !record.label.startsWith('Redo: ');
      const { back, commands, failed, leftAlone } = await undoChange(cwd, change, typed);
      this.update(workspaceId, id, { status: 'undone', mark: null });
      const undone: HistoryRecord = {
        id: randomUUID(),
        time: new Date().toISOString(),
        label: record.kind === 'undo' ? record.label.replace(/^Undo: /, 'Redo: ') : `Undo: ${record.label.replace(/^Redo: /, '')}`,
        kind: record.kind === 'undo' ? 'command' : 'undo',
        commands,
        worktree: cwd,
        status: 'done',
        change: back,
      };
      await keepChange(cwd, undone.id, back);
      this.add(workspaceId, undone);
      this.deps.repos.audit.append({ workspaceId, sessionId: null, actor: 'user', action: 'git.undo', detail: { of: record.label, commands, worktree: cwd } });
      const what = record.label.replace(/^(Undo|Redo): /, '');
      const notes = [
        ...(leftAlone.length ? [`${leftAlone.slice(0, 3).join(', ')}${leftAlone.length > 3 ? ` and ${leftAlone.length - 3} more` : ''} stayed as ${leftAlone.length === 1 ? 'it is' : 'they are'}, because Git ignores ${leftAlone.length === 1 ? 'it' : 'them'}.`] : []),
        ...(typed && change.stashes.added.length ? ['The stash it made is still in the list.'] : []),
      ];
      return {
        status: failed.length ? 'failed' : 'done',
        message: [failed.length ? 'Undone, but some files could not be put back.' : record.kind === 'undo' ? `Did it again: ${what}.` : `Undone: ${what}.`, ...notes].join(' '),
        commands,
        output: failed.join('\n'),
        conflicts: [],
        undoId: undone.id,
      };
    });
  }

  // ------------------------------------------------------------------------------------------------ journal

  private file = (workspaceId: string) => join(this.deps.dir, `${workspaceId.replace(/[^\w-]/g, '_')}.json`);

  /** Newest first. */
  private history(workspaceId: string): HistoryRecord[] {
    let list = this.records.get(workspaceId);
    if (!list) {
      try {
        const read = JSON.parse(readFileSync(this.file(workspaceId), 'utf8')) as unknown;
        list = Array.isArray(read) ? (read as HistoryRecord[]).filter((r) => typeof r?.id === 'string' && typeof r.worktree === 'string' && Array.isArray(r.commands)) : [];
      } catch {
        list = []; // none yet, or not readable: undo starts again from here
      }
      this.records.set(workspaceId, list);
    }
    return list;
  }

  private save(workspaceId: string): void {
    mkdirSync(this.deps.dir, { recursive: true });
    const file = this.file(workspaceId);
    writeFileSync(`${file}.tmp`, JSON.stringify(this.history(workspaceId)));
    renameSync(`${file}.tmp`, file);
  }

  private add(workspaceId: string, record: HistoryRecord): void {
    const list = this.history(workspaceId);
    list.unshift(record);
    const root = this.root(workspaceId);
    for (const old of list.splice(MAX_HISTORY)) void deleteRefs(root, `${UNDO_REFS}/${old.id}/`).catch(() => undefined);
    this.save(workspaceId);
  }

  private drop(workspaceId: string, id: string): void {
    const list = this.history(workspaceId);
    const at = list.findIndex((x) => x.id === id);
    if (at !== -1) list.splice(at, 1);
    void deleteRefs(this.root(workspaceId), `${UNDO_REFS}/${id}/`).catch(() => undefined);
  }

  private update(workspaceId: string, id: string, patch: Partial<HistoryRecord>): void {
    const r = this.history(workspaceId).find((x) => x.id === id);
    if (r) Object.assign(r, patch);
    this.save(workspaceId);
  }

  listHistory(workspaceId: string): GitHistoryEntry[] {
    return this.history(workspaceId).map((r) => ({ id: r.id, time: r.time, label: r.label, commands: r.commands, worktree: r.worktree, status: r.status, canUndo: canUndo(r) }));
  }

  // ------------------------------------------------------------------------------------------------ questions

  async workingDiff(workspaceId: string, worktree: string | null, path: string, oldPath: string | null, staged: boolean): Promise<GitWorkingDiff> {
    const cwd = await this.folder(workspaceId, worktree);
    const patch = await workingDiffText(cwd, path, staged, oldPath);
    const tooLarge = patch.length > MAX_DIFF;
    return { id: diffId(patch), patch: tooLarge ? '' : patch, binary: /^Binary files .* differ$/m.test(patch.slice(0, 4000)), tooLarge };
  }

  /** What an action would bring in and which files would conflict, from `git merge-tree`: no file is touched. */
  async forecast(workspaceId: string, worktree: string | null, action: 'merge' | 'rebase' | 'cherry-pick' | 'revert', rev: string): Promise<GitForecast> {
    const cwd = await this.folder(workspaceId, worktree);
    const none: GitForecast = { commits: 0, fastForward: false, upToDate: false, conflicts: [], unknown: null };
    const resolved = (r: string) => git(['rev-parse', '--verify', '--quiet', `${r}^{commit}`], { cwd, okCodes: [1] }).then((o) => o.trim(), () => '');
    const [head, target] = await Promise.all([resolved('HEAD'), resolved(rev)]);
    if (!head || !target) return { ...none, unknown: head ? `Git does not know ${rev}.` : 'There is no commit here yet.' };
    const count = async (range: string) => Number((await git(['rev-list', '--count', range], { cwd })).trim()) || 0;
    const tree = async (args: string[]): Promise<string[]> => {
      const out = await git(['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', ...args], { cwd, okCodes: [1], timeoutMs: 30_000 });
      return [...new Set(out.split('\0').slice(1).filter(Boolean))];
    };
    try {
      if (action === 'cherry-pick' || action === 'revert') {
        const parent = await resolved(`${target}^1`);
        if (!parent) return { ...none, commits: 1, unknown: 'ADE cannot tell for the first commit of a repository.' };
        const conflicts = action === 'cherry-pick' ? await tree([`--merge-base=${parent}`, head, target]) : await tree([`--merge-base=${target}`, head, parent]);
        return { ...none, commits: 1, conflicts };
      }
      const base = (await git(['merge-base', head, target], { cwd, okCodes: [1] })).trim();
      const upToDate = base === target;
      const fastForward = base === head && !upToDate;
      const commits = await count(action === 'merge' ? `${head}..${target}` : `${target}..${head}`);
      if (!base) return { ...none, commits, unknown: 'These have no commit in common.' };
      return { commits, fastForward, upToDate, conflicts: upToDate || fastForward ? [] : await tree([head, target]), unknown: null };
    } catch (err) {
      return { ...none, unknown: err instanceof GitError ? 'ADE could not work out whether this conflicts.' : (err as Error).message };
    }
  }

  async rebasePlan(workspaceId: string, worktree: string | null, from: string): Promise<GitRebasePlan> {
    const cwd = await this.folder(workspaceId, worktree);
    const head = await headOf(cwd);
    const refuse = (refused: string): GitRebasePlan => ({ base: null, head, commits: [], refused });
    if ((await gitOutput(['merge-base', '--is-ancestor', from, 'HEAD'], { cwd })).code !== 0) return refuse('This commit is not part of the branch you are on. Switch to its branch first.');
    const base = (await git(['rev-parse', '--verify', '--quiet', `${from}^1`], { cwd, okCodes: [1] })).trim() || null;
    const range = base ? [`${base}..HEAD`] : ['HEAD'];
    if ((await git(['rev-list', '--merges', '--max-count=1', ...range], { cwd })).trim()) return refuse('There is a merge between this commit and the newest one. Editing would flatten it, so ADE does not offer it.');
    const [log, local] = await Promise.all([
      git(['log', '--reverse', '--topo-order', '-z', `--format=%H${SEP}%an${SEP}%at${SEP}%s${SEP}%B`, '--max-count=501', ...range], { cwd }),
      git(['rev-list', ...range, '--not', '--remotes'], { cwd }).then((o) => new Set(o.split(/\r?\n/))),
    ]);
    const commits = log.split('\0').filter(Boolean).map((l) => {
      const [hash = '', author = '', time = '0', subject = '', ...message] = l.split(SEP);
      return { hash: hash.trim(), author, time: Number(time) || 0, subject, message: message.join(SEP).trim(), pushed: !local.has(hash.trim()) };
    });
    if (commits.length > 500) return refuse('That is more than 500 commits. Choose a newer one.');
    return { base, head, commits, refused: null };
  }

  async reflog(workspaceId: string, worktree: string | null, ref: string): Promise<GitReflogEntry[]> {
    const cwd = await this.folder(workspaceId, worktree);
    const out = await git(['log', '-g', '-z', '--max-count=300', `--format=%H${SEP}%gD${SEP}%gs${SEP}%ct`, ref, '--'], { cwd, okCodes: [128] }).catch(() => '');
    return out.split('\0').map((l) => l.trim()).filter(Boolean).map((l) => {
      const [hash = '', selector = '', action = '', time = '0'] = l.split(SEP);
      return { hash, selector, action, time: Number(time) || 0 };
    });
  }

  private async list(cwd: string, args: string[], timeoutMs = 30_000): Promise<GitListedCommit[]> {
    const out = await git(['log', '-z', `--format=%H${SEP}%an${SEP}%at${SEP}%s`, ...args], { cwd, timeoutMs });
    return out.split('\0').map((l) => l.trim()).filter(Boolean).map((l) => {
      const [hash = '', author = '', time = '0', ...subject] = l.split(SEP);
      return { hash, author, time: Number(time) || 0, subject: subject.join(SEP) };
    });
  }

  async search(workspaceId: string, worktree: string | null, text: string, by: 'message' | 'author' | 'content' | 'file' | 'hash'): Promise<GitListedCommit[]> {
    const cwd = await this.folder(workspaceId, worktree);
    const q = text.trim();
    if (!q) return [];
    const where = ['--max-count=200', '--branches', '--remotes', '--tags', 'HEAD'];
    if (by === 'hash') return /^[0-9a-f]{4,64}$/i.test(q) ? this.list(cwd, ['--no-walk', q.toLowerCase(), '--']).catch(() => []) : [];
    if (by === 'file') return this.list(cwd, [...where, '--', `:(icase,glob)**/*${q.replace(/[*?[\]\\]/g, '\\$&')}*`, `:(icase,glob)${q.replace(/[*?[\]\\]/g, '\\$&')}`]);
    const filter = by === 'content' ? [`-S${q}`] : ['--fixed-strings', '--regexp-ignore-case', `--${by === 'author' ? 'author' : 'grep'}=${q}`];
    return this.list(cwd, [...filter, ...where, '--']);
  }

  async compare(workspaceId: string, worktree: string | null, from: string, to: string): Promise<GitComparison> {
    const cwd = await this.folder(workspaceId, worktree);
    const hash = async (r: string) => {
      const h = (await git(['rev-parse', '--verify', '--quiet', `${r}^{commit}`], { cwd, okCodes: [1] })).trim();
      if (!h) throw new RpcError('not_found', `Git does not know ${r}.`);
      return h;
    };
    const [a, b] = [await hash(from), await hash(to)];
    const mergeBase = (await git(['merge-base', a, b], { cwd, okCodes: [1] })).trim() || null;
    const [onlyFrom, onlyTo, files] = await Promise.all([this.list(cwd, ['--max-count=300', `${b}..${a}`, '--']), this.list(cwd, ['--max-count=300', `${a}..${b}`, '--']), changedFiles(cwd, mergeBase ?? a, b)]);
    return { from: mergeBase ?? a, to: b, mergeBase, onlyFrom, onlyTo, files };
  }

  async rangeDiff(workspaceId: string, worktree: string | null, from: string, to: string, path: string, oldPath: string | null): Promise<DiffText> {
    const cwd = await this.folder(workspaceId, worktree);
    const [before, after] = await Promise.all([fileAt(cwd, from, oldPath ?? path), fileAt(cwd, to, path)]);
    const binary = looksBinary(before) || looksBinary(after) || Math.max(before?.length ?? 0, after?.length ?? 0) > MAX_DIFF;
    return { path, oldText: binary ? '' : (before?.toString('utf8') ?? ''), newText: binary ? '' : (after?.toString('utf8') ?? ''), binary };
  }

  async blame(workspaceId: string, worktree: string | null, rev: string | null, path: string): Promise<GitBlameLine[]> {
    const cwd = await this.folder(workspaceId, worktree);
    const r = await gitOutput(['blame', '--porcelain', ...(rev ? [rev] : []), '--', path], { cwd, timeoutMs: 60_000 });
    if (r.code !== 0) throw new RpcError('failed', `Git cannot show who wrote ${path}: ${r.stderr.replace(/^fatal: /, '')}`);
    return parseBlame(r.stdout);
  }

  /** A commit as a patch file's text, to share or apply elsewhere. */
  async patch(workspaceId: string, worktree: string | null, hash: string): Promise<{ patch: string }> {
    const cwd = await this.folder(workspaceId, worktree);
    const patch = await git(['format-patch', '-1', '--stdout', '--binary', hash], { cwd });
    return { patch: patch || (await git(['show', '--first-parent', '--binary', '--format=email', hash, '--'], { cwd })) };
  }
}

// -------------------------------------------------------------------------------------------------- pure parts

const samePath = (a: string, b: string) => (process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b));
const canUndo = (r: HistoryRecord) => !!r.change && r.status !== 'undone' && canGoBack(r.change);
/** Whether an action leaves the folder itself alone. */
const outside = (op: GitOp) => OUTSIDE.has(op.kind) || op.kind === 'branch-rename' || (op.kind === 'branch-create' && !op.checkout);

/** Staging changes the index and no file, so it needs no snapshot of the files and stays quick. */
const indexOnly = (op: GitOp) => op.kind === 'stage' || op.kind === 'unstage' || (op.kind === 'lines' && op.action !== 'discard');

const headOf = (cwd: string) => git(['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd, okCodes: [1] }).then((o) => o.trim());

/** Whether a session's worktree has left its branch, or the commit its review is measured from. */
async function movedSession(cwd: string, s: Session): Promise<boolean> {
  if (s.branch && (await git(['symbolic-ref', '-q', 'HEAD'], { cwd, okCodes: [1] })).trim() !== `refs/heads/${s.branch}`) return true;
  return !!s.baseCommit && (await gitOutput(['merge-base', '--is-ancestor', s.baseCommit, 'HEAD'], { cwd })).code === 1;
}

/** New names are checked by Git itself before anything runs. */
async function checkNames(cwd: string, op: GitOp): Promise<void> {
  const branch = { 'branch-create': 'name', 'checkout-remote': 'name', 'branch-rename': 'to', 'stash-branch': 'name' }[op.kind as string];
  const names = branch ? [(op as unknown as Record<string, string>)[branch]!] : op.kind === 'worktree-add' && op.newBranch && op.branch ? [op.branch] : [];
  for (const n of names) if ((await gitOutput(['check-ref-format', '--branch', n], { cwd })).code !== 0) throw new RpcError('invalid_name', `"${n}" is not a name Git allows for a branch.`);
}

/** Reads `git blame --porcelain`. Pure. */
export function parseBlame(out: string): GitBlameLine[] {
  const seen = new Map<string, { author: string; time: number; summary: string }>();
  const lines: GitBlameLine[] = [];
  let hash = '';
  let line = 0;
  for (const l of out.split('\n')) {
    const m = /^([0-9a-f]{40,64}) \d+ (\d+)/.exec(l);
    if (m && !l.startsWith('\t')) {
      hash = m[1]!;
      line = Number(m[2]);
      if (!seen.has(hash)) seen.set(hash, { author: '', time: 0, summary: '' });
      continue;
    }
    const info = seen.get(hash);
    if (!info) continue;
    if (l.startsWith('author ')) info.author = l.slice(7);
    else if (l.startsWith('author-time ')) info.time = Number(l.slice(12)) || 0;
    else if (l.startsWith('summary ')) info.summary = l.slice(8);
    else if (l.startsWith('\t')) lines.push({ line, hash, ...info, text: l.slice(1).replace(/\r$/, '') });
  }
  return lines;
}

/** An action in a few words, for the Undo button and the history. Pure. */
export function labelOf(op: GitOp): string {
  const short = (r: string) => (/^[0-9a-f]{12,64}$/.test(r) ? r.slice(0, 7) : r.replace(/^refs\/(heads|tags)\//, ''));
  const files = (n: number) => (n === 0 ? 'everything' : n === 1 ? '1 file' : `${n} files`);
  switch (op.kind) {
    case 'stage': return `Stage ${files(op.paths.length)}`;
    case 'unstage': return `Unstage ${files(op.paths.length)}`;
    case 'discard': return `Discard changes in ${files(op.paths.length)}`;
    case 'lines': return `${{ stage: 'Stage', unstage: 'Unstage', discard: 'Discard' }[op.action]} lines of ${op.path}`;
    case 'ignore': return `Ignore ${op.pattern}`;
    case 'commit': return op.amend ? 'Amend the last commit' : `Commit "${op.message.trim().split('\n')[0]!.slice(0, 60)}"`;
    case 'undo-commit': return 'Take back the last commit';
    case 'restore-file': return `Restore ${op.path} from ${short(op.rev)}`;
    case 'apply-patch': return 'Apply a patch';
    case 'branch-create': return `Create ${op.name}`;
    case 'switch': return `Switch to ${op.branch}`;
    case 'checkout-remote': return `Check out ${op.remoteBranch}`;
    case 'detach': return `Check out ${short(op.rev)}`;
    case 'branch-rename': return `Rename ${op.from} to ${op.to}`;
    case 'branch-delete': return op.branches.length === 1 ? `Delete ${op.branches[0]}` : `Delete ${op.branches.length} branches`;
    case 'set-upstream': return op.upstream ? `${op.branch} follows ${op.upstream}` : `${op.branch} follows nothing`;
    case 'fast-forward': return `Update ${op.branch}`;
    case 'merge': return `Merge ${short(op.rev)}`;
    case 'rebase': return `Rebase onto ${short(op.onto)}`;
    case 'rebase-plan': return `Edit ${op.steps.length} commit${op.steps.length === 1 ? '' : 's'}`;
    case 'cherry-pick': return `Cherry-pick ${op.hashes.length === 1 ? short(op.hashes[0]!) : `${op.hashes.length} commits`}`;
    case 'revert': return `Revert ${op.hashes.length === 1 ? short(op.hashes[0]!) : `${op.hashes.length} commits`}`;
    case 'reset': return `Reset to ${short(op.rev)} (${op.mode})`;
    case 'tag-create': return `Tag ${short(op.rev)} as ${op.name}`;
    case 'tag-delete': return `Delete tag ${op.name}`;
    case 'fetch': return `Fetch from ${op.remote ?? 'every remote'}`;
    case 'pull': return 'Pull';
    case 'push': return `${op.force ? 'Force push' : 'Push'} ${op.branch} to ${op.remote}`;
    case 'push-tag': return `Push tag ${op.tag} to ${op.remote}`;
    case 'remote-branch-delete': return `Delete ${op.branch} on ${op.remote}`;
    case 'remote-tag-delete': return `Delete tag ${op.tag} on ${op.remote}`;
    case 'remote-add': return `Add remote ${op.name}`;
    case 'remote-rename': return `Rename remote ${op.from} to ${op.to}`;
    case 'remote-url': return `Change the address of ${op.name}`;
    case 'remote-remove': return `Remove remote ${op.name}`;
    case 'stash-push': return op.message.trim() ? `Stash "${op.message.trim().slice(0, 60)}"` : 'Stash changes';
    case 'stash-apply': return op.pop ? 'Pop a stash' : 'Apply a stash';
    case 'stash-drop': return 'Delete a stash';
    case 'stash-branch': return `Create ${op.name} from a stash`;
    case 'worktree-add': return `Add worktree ${op.branch ?? short(op.from ?? 'HEAD')}`;
    case 'worktree-remove': return 'Remove a worktree';
    case 'worktree-move': return 'Move a worktree';
    case 'worktree-lock': return 'Lock a worktree';
    case 'worktree-unlock': return 'Unlock a worktree';
    case 'worktree-prune': return 'Forget missing worktrees';
    case 'worktree-repair': return 'Repair worktrees';
    case 'continue': return 'Continue';
    case 'skip': return 'Skip this commit';
    case 'abort': return 'Abort';
    case 'resolve': return `Resolve ${files(op.paths.length)}`;
    case 'bisect-start': return `Bisect ${short(op.good)} to ${short(op.bad)}`;
    case 'bisect-mark': return `Bisect: ${op.as}`;
    case 'bisect-reset': return 'End the bisect';
    case 'submodule-update': return 'Update submodules';
    case 'submodule-sync': return 'Sync submodule addresses';
    case 'identity': return 'Change name and email';
    case 'gc': return 'Tidy the repository';
    case 'fsck': return 'Check the repository';
    case 'command': return `git ${withoutCredentials(op.line).trim().replace(/^git\s+/, '').slice(0, 80)}`;
  }
}

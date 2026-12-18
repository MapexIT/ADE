import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { RpcError, WarmCount, WarmRecord, type Session, type WarmSpare, type WarmView, type Workspace } from '@ade/contracts';
import { forgetWorktrees, git, revParse } from '@ade/git';
import { canonicalInputs, inputsChange, refillDecision, setupInputs, spareStateText, WARM_MAX, type SetupInputs } from '@ade/session-core';
import { z } from 'zod';
import { removeWorktree } from './baseline.ts';
import type { Repositories } from './repositories.ts';
import { runArgv, type ResolveCommand } from './run-command.ts';
import type { SandboxProvider } from './session-service.ts';
import { readWorkspaceConfig, toArgv } from './workspace-config.ts';
import { listIgnored, measureFolder } from './worktrees.ts';

/**
 * CN-14 Warm worktrees: up to three spare worktrees per workspace with the workspace setup (CN-02) already run, so a
 * session, or one of ADE's own checks, starts without waiting for `git worktree add` and the install. Spares are made
 * only while no agent is starting or working and the computer is not on battery. The copy list (`.env` and the like)
 * is never kept in a spare: it is copied when a spare is claimed. Spares are not sessions and are never counted as one.
 */

export interface WarmDeps {
  repos: Repositories;
  /** `<userData>/worktrees`: spares live in its `.warm` folder, on the same drive as session worktrees. */
  worktreesRoot: string;
  resolveCommand: ResolveCommand;
  sandbox: () => SandboxProvider | null;
  /** A session is starting or working. */
  busy: () => boolean;
  emit: (workspaceId: string) => void;
  /** How often ADE looks whether a spare is missing (default 30 s). */
  tickMs?: number;
}

/** What a claim found: whether the setup in the spare could be reused, and if not, why. */
export interface WarmClaim {
  reused: boolean;
  /** Words that finish "setup rerun because ..."; null when reused. */
  change: string | null;
}

const countKey = (workspaceId: string) => `warm.count.${workspaceId}`;
const sparesKey = (workspaceId: string) => `warm.spares.${workspaceId}`;
const failedKey = (workspaceId: string) => `warm.failed.${workspaceId}`;
const Failed = z.object({ fingerprint: z.string(), message: z.string().max(400) });
const fingerprintOf = (inputs: SetupInputs) => createHash('sha256').update(canonicalInputs(inputs)).digest('hex').slice(0, 32);

class Cancelled extends Error {}

export class WarmWorktrees {
  private onBattery: boolean | null = null;
  /** The spare being made now (one at a time over all workspaces). */
  private making: { workspaceId: string; id: string; path: string; commit: string; createdAt: string; ac: AbortController } | null = null;
  private pass: Promise<void> | null = null;
  private again = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;
  private readonly pending = new Set<Promise<unknown>>();

  constructor(private readonly deps: WarmDeps) {}

  get folder(): string {
    return join(this.deps.worktreesRoot, '.warm');
  }

  /** Removes what a quit left half made, forgets spares whose folder is gone, then looks every `tickMs`. */
  start(): void {
    this.track(this.reconcile().then(() => this.kick()));
    this.timer = setInterval(() => this.kick(), this.deps.tickMs ?? 30_000);
    this.timer.unref?.();
  }

  /** Main says whether the computer runs on battery. Going on battery stops a spare being made. */
  setOnBattery(onBattery: boolean): void {
    this.onBattery = onBattery;
    if (onBattery) this.making?.ac.abort();
    else this.kick();
  }

  /** A session changed state: a start or a turn stops the spare being made; the end of work may let one be made. */
  sessionsChanged(): void {
    if (this.deps.busy()) this.making?.ac.abort();
    else this.kick();
  }

  // ------------------------------------------------------------------ settings

  count(workspaceId: string): number {
    const parsed = WarmCount.safeParse(this.deps.repos.settings.raw(countKey(workspaceId)));
    return parsed.success ? parsed.data : 0;
  }

  private records(workspaceId: string): WarmRecord[] {
    const parsed = z.array(WarmRecord).safeParse(this.deps.repos.settings.raw(sparesKey(workspaceId)) ?? []);
    return parsed.success ? parsed.data : [];
  }

  private save(workspaceId: string, list: WarmRecord[]): void {
    if (list.length) this.deps.repos.settings.set(sparesKey(workspaceId), list);
    else this.deps.repos.settings.delete(sparesKey(workspaceId));
  }

  private failed(workspaceId: string): z.infer<typeof Failed> | null {
    const parsed = Failed.safeParse(this.deps.repos.settings.raw(failedKey(workspaceId)));
    return parsed.success ? parsed.data : null;
  }

  private workspace(workspaceId: string): Workspace {
    const ws = this.deps.repos.workspaces.get(workspaceId);
    if (!ws) throw new RpcError('not_found', 'Unknown workspace');
    return ws;
  }

  /** The user's choice: 0 to 3 spares. Spares beyond the number are removed now, the newest first. */
  async set(workspaceId: string, count: number): Promise<WarmView> {
    const ws = this.workspace(workspaceId);
    if (ws.remote && count > 0) throw new RpcError('remote_unsupported', 'Warm worktrees are off for remote workspaces in this version.');
    const value = WarmCount.parse(count);
    this.deps.repos.settings.set(countKey(workspaceId), value);
    // A new choice is a new try after a failed setup.
    this.deps.repos.settings.delete(failedKey(workspaceId));
    if (this.making?.workspaceId === workspaceId && this.records(workspaceId).length >= value) this.making.ac.abort();
    const list = this.records(workspaceId);
    for (const extra of list.slice(value).reverse()) await this.drop(ws, extra);
    this.save(workspaceId, list.slice(0, value));
    this.deps.repos.audit.append({ workspaceId, sessionId: null, actor: 'user', action: 'worktrees.warm.set', detail: { count: value } });
    this.deps.emit(workspaceId);
    this.kick();
    return this.view(workspaceId);
  }

  /** Remove one spare (or stop the one being made). Nothing in a spare is anyone's work. */
  async remove(workspaceId: string, id: string): Promise<void> {
    const ws = this.workspace(workspaceId);
    if (this.making?.workspaceId === workspaceId && this.making.id === id) {
      this.making.ac.abort();
      await this.pass;
    } else {
      const list = this.records(workspaceId);
      const rec = list.find((r) => r.id === id);
      if (!rec) throw new RpcError('not_found', 'That spare worktree is gone already.');
      this.save(workspaceId, list.filter((r) => r !== rec));
      await this.drop(ws, rec);
    }
    this.deps.repos.audit.append({ workspaceId, sessionId: null, actor: 'user', action: 'worktrees.warm.remove', detail: { id } });
    this.deps.emit(workspaceId);
  }

  // ------------------------------------------------------------------ view

  async view(workspaceId: string): Promise<WarmView> {
    const ws = this.workspace(workspaceId);
    const count = this.count(workspaceId);
    if (ws.remote) return { count: 0, available: false, note: 'Warm worktrees are off for remote workspaces in this version.', spares: [] };
    const current = await this.inputsAt(ws.rootPath, 'HEAD').catch(() => null);
    const spares: WarmSpare[] = this.records(workspaceId).map((r) => {
      const change = current ? inputsChange(r.inputs, current) : null;
      return { id: r.id, path: r.path, commit: r.commit, createdAt: r.createdAt, bytes: r.bytes, state: 'ready', stateText: spareStateText('ready', change), stale: change !== null };
    });
    const m = this.making?.workspaceId === workspaceId ? this.making : null;
    if (m) spares.push({ id: m.id, path: m.path, commit: m.commit, createdAt: m.createdAt, bytes: null, state: 'preparing', stateText: spareStateText('preparing', null), stale: false });
    const failed = this.failed(workspaceId);
    const failedForCurrent = !!failed && !!current && failed.fingerprint === fingerprintOf(current);
    const decision = refillDecision({ wanted: count, have: spares.length, remote: false, busy: this.deps.busy(), onBattery: this.onBattery, failedForCurrent });
    let note = decision.make ? 'A spare is made when ADE next looks, in under a minute.' : decision.why;
    if (!decision.make && failedForCurrent && failed) note = `${note} ${failed.message}`;
    if (count > 0 && !current) note = 'The repository needs a commit before a spare can be made.';
    return { count, available: true, note, spares };
  }

  // ------------------------------------------------------------------ claim

  /**
   * CN-14: a session's worktree from a spare. The spare is moved to `session.worktreePath`, the session's branch is
   * made at its base commit there, and the caller then copies the copy list and runs the setup commands only when
   * `reused` is false. Null when there is no spare to use; the caller makes the worktree as before.
   */
  async claimForSession(session: Session, ws: Workspace): Promise<WarmClaim | null> {
    if (ws.remote || session.containment === 'wsl' || !session.worktreePath || !session.branch || !session.baseCommit) return null;
    return this.take(ws, session.baseCommit, session.worktreePath, ['checkout', '-q', '-b', session.branch, session.baseCommit]);
  }

  /** CN-14 for ADE's own checks (RV-20, RV-21, PL-06, RV-22): a detached worktree at `commit` at `path`. */
  async borrow(workspaceId: string, commit: string, path: string): Promise<WarmClaim | null> {
    const ws = this.deps.repos.workspaces.get(workspaceId);
    if (!ws || ws.remote) return null;
    return this.take(ws, commit, path, ['checkout', '-q', '--detach', commit]);
  }

  private async take(ws: Workspace, commit: string, target: string, checkout: string[]): Promise<WarmClaim | null> {
    if (this.disposed) return null;
    const list = this.records(ws.id);
    const rec = list.find((r) => existsSync(join(r.path, '.git')));
    // Spares whose folder is gone are forgotten on the way.
    const rest = list.filter((r) => r !== rec && existsSync(join(r.path, '.git')));
    this.save(ws.id, rest);
    if (!rec) return null;
    this.deps.emit(ws.id);
    const root = ws.rootPath;
    try {
      const { error } = await readWorkspaceConfig(root);
      if (error) throw new Error('invalid workspace file');
      const wanted = await this.inputsAt(root, commit);
      const change = inputsChange(rec.inputs, wanted);
      await mkdir(dirname(target), { recursive: true });
      await git(['worktree', 'move', rec.path, target], { cwd: root });
      try {
        await git(checkout, { cwd: target });
      } catch (err) {
        await removeWorktree(root, target);
        throw err;
      }
      this.deps.repos.audit.append({ workspaceId: ws.id, sessionId: null, actor: 'ade', action: 'worktrees.warm.claimed', detail: { id: rec.id, reused: change === null } });
      return { reused: change === null, change };
    } catch {
      if (existsSync(rec.path)) await this.drop(ws, rec);
      return null;
    } finally {
      this.kick();
    }
  }

  // ------------------------------------------------------------------ refill

  /** Looks once whether a spare is missing or out of date. Calls while a pass runs ask for one more pass. */
  kick(): void {
    if (this.disposed) return;
    if (this.pass) {
      this.again = true;
      return;
    }
    this.pass = this.refill()
      .catch((err: Error) => console.error('[host] warm worktrees', err.message))
      .finally(() => {
        this.pass = null;
        if (this.again && !this.disposed) {
          this.again = false;
          this.kick();
        }
      });
    this.track(this.pass);
  }

  private async refill(): Promise<void> {
    for (const ws of this.deps.repos.workspaces.list()) {
      if (this.disposed) return;
      if (ws.remote) continue;
      const wanted = this.count(ws.id);
      if (!wanted && !this.records(ws.id).length) continue;
      let commit: string;
      let current: SetupInputs;
      try {
        commit = await revParse(ws.rootPath, 'HEAD');
        current = await this.inputsAt(ws.rootPath, commit);
      } catch {
        continue;
      }
      const fingerprint = fingerprintOf(current);
      const free = () => !this.deps.busy() && this.onBattery !== true;
      // A spare whose setup no longer matches the checkout is rebuilt, one per pass, only while ADE is free.
      const stale = this.records(ws.id).find((r) => inputsChange(r.inputs, current) !== null);
      if (stale && free()) {
        this.save(ws.id, this.records(ws.id).filter((r) => r.id !== stale.id));
        await this.drop(ws, stale);
        this.deps.emit(ws.id);
      }
      for (let i = 0; i < WARM_MAX; i++) {
        const failed = this.failed(ws.id);
        const decision = refillDecision({ wanted, have: this.records(ws.id).length, remote: false, busy: this.deps.busy(), onBattery: this.onBattery, failedForCurrent: failed?.fingerprint === fingerprint });
        if (!decision.make || this.disposed) break;
        if (!(await this.make(ws, commit, fingerprint))) break;
      }
    }
  }

  /** One spare: a detached worktree at HEAD, then each setup command. True when it is ready. */
  private async make(ws: Workspace, commit: string, fingerprint: string): Promise<boolean> {
    const id = randomUUID().replace(/-/g, '').slice(0, 8);
    // Short, for Windows path lengths: six characters of the workspace and the spare's id.
    const path = join(this.folder, `${ws.id.replace(/[^A-Za-z0-9]/g, '').slice(0, 6)}-${id}`);
    const ac = new AbortController();
    const createdAt = new Date().toISOString();
    this.making = { workspaceId: ws.id, id, path, commit, createdAt, ac };
    this.deps.emit(ws.id);
    const root = ws.rootPath;
    let ok = false;
    try {
      await mkdir(this.folder, { recursive: true });
      await git(['worktree', 'add', '--detach', path, commit], { cwd: root });
      const { config, error, exists } = await readWorkspaceConfig(root);
      if (error) {
        this.deps.repos.settings.set(failedKey(ws.id), { fingerprint, message: `.ade/workspace.yaml is invalid: ${error}`.slice(0, 400) });
        return false;
      }
      const inputs = await this.inputsAt(root, commit);
      const wrapper = await this.wrapperFor(id, path, root);
      for (const raw of exists ? config.setup : []) {
        const argv = toArgv(raw);
        if (!argv.length) continue;
        const res = await runArgv(argv, { cwd: path, resolve: this.deps.resolveCommand, wrapper, env: {}, signal: AbortSignal.any([ac.signal, AbortSignal.timeout(config.setupTimeoutSeconds * 1000)]) });
        if (ac.signal.aborted) throw new Cancelled();
        if (!res || res.code !== 0) {
          const message = !res ? `Setup could not start: ${argv[0]} was not found on the PATH.` : `Setup failed (exit ${res.code ?? 'none'}): ${argv.join(' ')}.`;
          this.deps.repos.settings.set(failedKey(ws.id), { fingerprint, message: message.slice(0, 400) });
          return false;
        }
      }
      const size = await measureFolder(path, await listIgnored(path).catch(() => [])).catch(() => null);
      if (ac.signal.aborted || this.disposed) throw new Cancelled();
      this.save(ws.id, [...this.records(ws.id), { id, path, commit, createdAt, bytes: size && !size.unavailable ? size.total : null, inputs }]);
      this.deps.repos.settings.delete(failedKey(ws.id));
      ok = true;
      return true;
    } catch (err) {
      if (!(err instanceof Cancelled)) console.error('[host] making a warm worktree failed', (err as Error).message);
      return false;
    } finally {
      if (!ok) await removeWorktree(root, path).catch(() => undefined);
      await this.deps.sandbox()?.release(`warm-${id}`).catch(() => undefined);
      if (this.making?.id === id) this.making = null;
      this.deps.emit(ws.id);
    }
  }

  /** The sandbox a new session would get by default (bubblewrap on Linux when on), else none, as a session's setup. */
  private async wrapperFor(id: string, path: string, root: string) {
    const sandbox = this.deps.sandbox();
    if (!sandbox?.mayDefaultOn) return null;
    const status = await sandbox.status();
    if (!status.available || !status.defaultOn || status.kind === 'none') return null;
    return sandbox.wrapperFor({ id: `warm-${id}`, containment: status.kind, worktreePath: path } as Session, root);
  }

  /** The setup inputs at `commit`: the files an install reads, and the setup commands of the checkout's workspace file. */
  private async inputsAt(root: string, commit: string): Promise<SetupInputs> {
    const [tree, { config, exists, error }] = await Promise.all([git(['ls-tree', '-r', '-z', '--full-tree', commit], { cwd: root }), readWorkspaceConfig(root)]);
    return setupInputs(tree, exists && !error ? config.setup : []);
  }

  private async drop(ws: Workspace, rec: WarmRecord): Promise<void> {
    await removeWorktree(ws.rootPath, rec.path).catch(() => undefined);
    if (existsSync(rec.path)) await rm(rec.path, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined);
  }

  /** At start-up: folders no record names (a spare being made when ADE quit) go, and Git forgets them. */
  private async reconcile(): Promise<void> {
    const known = new Set<string>();
    const workspaces = this.deps.repos.workspaces.list();
    for (const ws of workspaces) {
      const list = this.records(ws.id);
      const kept = ws.remote ? [] : list.filter((r) => existsSync(join(r.path, '.git')));
      if (kept.length !== list.length) this.save(ws.id, kept);
      for (const r of kept) known.add(r.path);
    }
    const names = await readdir(this.folder).catch(() => [] as string[]);
    let removed = false;
    for (const name of names) {
      const p = join(this.folder, name);
      if (known.has(p)) continue;
      await rm(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined);
      removed = true;
    }
    if (removed) for (const ws of workspaces) if (!ws.remote) await forgetWorktrees(ws.rootPath, [this.folder]);
  }

  private track(p: Promise<unknown>) {
    this.pending.add(p);
    void p.finally(() => this.pending.delete(p));
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    if (this.timer) clearInterval(this.timer);
    this.making?.ac.abort();
    await Promise.all([...this.pending]).catch(() => undefined);
  }
}

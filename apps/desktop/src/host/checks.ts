import { isAbsolute, join, relative } from 'node:path';
import { RpcError, type CheckResult, type CheckSettings, type RunConfig } from '@ade/contracts';
import type { Repositories } from './repositories.ts';
import { runArgv, type ResolveCommand } from './run-command.ts';
import type { SandboxProvider, SessionService } from './session-service.ts';

const OUTPUT_TAIL = 20_000;
/** RV-10: the longest one check may run; then its process tree is killed and it counts as failed. */
export const CHECK_TIMEOUT_MS = 30 * 60_000;
export const checksKey = (workspaceId: string) => `checks.${workspaceId}`;

/**
 * RV-10: run configurations used as checks, in the session's worktree (and its sandbox), on demand or after
 * each turn. Every check is a normal run in the history; failures can go to the agent in one prompt.
 */
export class ChecksService {
  private readonly results = new Map<string, CheckResult[]>();
  private readonly running = new Set<string>();
  /** Sessions whose agent ended another turn while their checks ran. */
  private readonly again = new Set<string>();
  /** TM-06: what runs for each session; aborting one kills its process tree (see `runArgv`). */
  private readonly active = new Map<string, Set<AbortController>>();

  constructor(
    private readonly repos: Repositories,
    private readonly sessions: SessionService,
    private readonly resolve: ResolveCommand,
    private readonly sandbox: () => SandboxProvider | null,
    private readonly timeoutMs = CHECK_TIMEOUT_MS,
  ) {}

  private track(sessionId: string): { signal: AbortSignal; abort(): void; done(): void } {
    const controller = new AbortController();
    const set = this.active.get(sessionId) ?? new Set<AbortController>();
    set.add(controller);
    this.active.set(sessionId, set);
    return {
      signal: controller.signal,
      abort: () => controller.abort(),
      done: () => {
        set.delete(controller);
        if (!set.size && this.active.get(sessionId) === set) this.active.delete(sessionId);
      },
    };
  }

  /** TM-06: the session ends; its running checks are stopped (process trees killed) and no further one starts. */
  cancel(sessionId: string): void {
    for (const c of this.active.get(sessionId) ?? []) c.abort();
  }

  dispose(): void {
    for (const id of [...this.active.keys()]) this.cancel(id);
  }

  settings(workspaceId: string): CheckSettings {
    return this.repos.settings.get<CheckSettings>(checksKey(workspaceId), { configIds: [], afterTurn: false });
  }

  save(workspaceId: string, settings: CheckSettings) {
    this.repos.settings.set(checksKey(workspaceId), settings);
  }

  /** RV-16: told about every finished run of the checks. Set by the composition root. */
  onResults: ((sessionId: string, results: CheckResult[]) => void) | null = null;

  last(sessionId: string): CheckResult[] {
    return this.results.get(sessionId) ?? [];
  }

  /** Called after every turn; runs the checks only when the workspace asked for that. */
  async afterTurn(sessionId: string): Promise<void> {
    const session = this.repos.sessions.get(sessionId);
    if (!session || !this.settings(session.workspaceId).afterTurn) return;
    // What runs now checks older files: the newest turn gets its own run as soon as it is done.
    if (this.running.has(sessionId)) return void this.again.add(sessionId);
    await this.run(sessionId);
  }

  /** The folder inside the session's worktree where a configuration runs, relative to the worktree ('' for its root). */
  configFolder(sessionId: string, config: RunConfig): string {
    const session = this.repos.sessions.require(sessionId);
    const workspace = this.repos.workspaces.get(session.workspaceId)!;
    const rel = isAbsolute(config.cwd) ? relative(workspace.rootPath, config.cwd) : config.cwd;
    return rel && !rel.startsWith('..') ? rel : '';
  }

  /**
   * Runs one configuration in the session's worktree (and its sandbox) as a normal run in the history, and records
   * `run.finished`. `argv` replaces the configured command (RV-24 runs a configuration narrowed to cited tests).
   */
  async runConfig(sessionId: string, config: RunConfig, argv: readonly string[] = config.command): Promise<CheckResult> {
    const session = this.repos.sessions.require(sessionId);
    if (!session.worktreePath) throw new RpcError('no_worktree', 'This session has no worktree.');
    const workspace = this.repos.workspaces.get(session.workspaceId)!;
    const wrapper = session.containment !== 'none' ? ((await this.sandbox()?.wrapperFor(session, workspace.rootPath)) ?? null) : null;
    // Configurations are stored for the checkout; run them at the same place inside the worktree.
    const cwd = join(session.worktreePath, this.configFolder(sessionId, config));
    const command = [...argv];
    const startedAt = new Date().toISOString();
    const tracked = this.track(sessionId);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      tracked.abort();
    }, this.timeoutMs);
    let res: { code: number | null; output: string };
    try {
      res = (await runArgv(command, { cwd, resolve: this.resolve, wrapper, signal: tracked.signal })) ?? { code: null, output: `${command[0]} was not found on the PATH.` };
    } finally {
      clearTimeout(timer);
      tracked.done();
    }
    if (timedOut) res = { code: null, output: `${res.output}\nStopped after ${Math.round(this.timeoutMs / 60_000)} minutes, the time limit for a check.` };
    else if (tracked.signal.aborted) res = { code: null, output: `${res.output}\nStopped because the session ended.` };
    const finishedAt = new Date().toISOString();
    const run = this.repos.runs.record(
      { runConfigId: config.id, sessionId, worktreePath: session.worktreePath, command, startedAt, endedAt: finishedAt, exitCode: res.code, output: res.output },
      session.workspaceId,
    );
    this.sessions.record(sessionId, { type: 'run.finished', runId: run.id, exitCode: res.code });
    return { configId: config.id, name: config.name, command, exitCode: res.code, output: res.output.slice(-OUTPUT_TAIL), runId: run.id, finishedAt };
  }

  async run(sessionId: string): Promise<CheckResult[]> {
    const session = this.repos.sessions.require(sessionId);
    if (!session.worktreePath) throw new RpcError('no_worktree', 'This session has no worktree.');
    if (this.running.has(sessionId)) throw new RpcError('busy', 'The checks are already running.');
    const { configIds } = this.settings(session.workspaceId);
    const configs = this.repos.runs.configs(session.workspaceId).filter((c) => configIds.includes(c.id));
    if (!configs.length) throw new RpcError('no_checks', 'Choose which run configurations are checks first.');
    this.running.add(sessionId);
    const tracked = this.track(sessionId);
    try {
      const out: CheckResult[] = [];
      for (const config of configs) {
        if (tracked.signal.aborted) return out;
        out.push(await this.runConfig(sessionId, config));
      }
      if (tracked.signal.aborted) return out;
      const failed = out.filter((r) => r.exitCode !== 0);
      this.sessions.record(sessionId, {
        type: 'notice',
        level: failed.length ? 'warning' : 'info',
        text: failed.length ? `Checks: ${failed.length} of ${out.length} failed (${failed.map((f) => f.name).join(', ')}).` : `Checks: all ${out.length} passed.`,
      });
      this.results.set(sessionId, out);
      this.onResults?.(sessionId, out);
      return out;
    } finally {
      tracked.done();
      this.running.delete(sessionId);
      if (this.again.delete(sessionId) && !tracked.signal.aborted) void this.afterTurn(sessionId).catch(() => undefined);
    }
  }
}

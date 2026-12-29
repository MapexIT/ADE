import { existsSync, type Dirent } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { lstat, readdir, realpath, rm, stat, statfs } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import {
  RpcError,
  redactSecrets,
  WORKTREE_LIMITS,
  WorktreeSettings,
  type LossVerdict,
  type Session,
  type SessionEvent,
  type SlimPreview,
  type WorktreeLeftover,
  type WorktreePort,
  type WorktreeProcess,
  type WorktreeRow,
  type WorktreeSize,
  type WorktreesLive,
  type WorktreesView,
} from '@ade/contracts';
import { discardWorktree, git, listWorktrees, removeWorktree, slugify, type WorktreeEntry } from '@ade/git';
import { REMOVED_REFS } from './git-ops.ts';
import { purgeLater, trashDir } from './trash.ts';
import {
  givenTitle,
  attribute,
  bytesText,
  ignoredFolders,
  insidePath,
  isTerminal,
  lossSentence,
  lossVerdict,
  mentionsPath,
  slimCandidates,
  slimNotice,
  wrongServer,
  type Attributed,
  type ProbePort,
  type ProbeProcess,
  type SessionCommands,
  type WorktreeRoot,
} from '@ade/session-core';
import { linkedReposOf } from '@ade/session-core'; // ST-12
import type { Repositories } from './repositories.ts';
import type { SystemProbe } from './system-probe.ts';

/**
 * CN-11 Worktrees: what each session's worktree costs on disk, what runs in it, which ports it holds, and what
 * removing it would lose. Nothing here acts by itself: measuring, slimming, removing and stopping each follow a
 * press in the page. Command lines are redacted, cut, and never stored.
 */

export interface WorktreesDeps {
  repos: Repositories;
  probe: SystemProbe;
  /** `<userData>/worktrees`, `<userData>/baseline-tmp`, `<userData>/integrate-tmp`, `<userData>/patches`. */
  /** `landingsTmp`: RV-22 Try without's temporary worktrees. */
  paths: { worktrees: string; baselineTmp: string; integrateTmp: string; patches: string; landingsTmp?: string };
  hasActiveTurn: (sessionId: string) => boolean;
  agentPids: (sessionId: string) => { agent: number | null; commands: number[] };
  /** RV-08 Discard for a live session (stops the agent, keeps the patch 30 days). */
  discard: (sessionId: string) => Promise<string | null>;
  /** TM-06: ends the session's terminals (and waits for them) before its worktree is removed. */
  releaseTerminals?: (sessionId: string) => Promise<void>;
  record: (sessionId: string, event: { type: 'notice'; level: 'info' | 'warning' | 'error'; text: string }) => void;
  pullRequest: (sessionId: string) => number | null;
  kill: (pid: number) => Promise<void>;
  emit: (workspaceId: string) => void;
  platform?: NodeJS.Platform;
  /** ADE's own processes, never listed. */
  ownPids?: number[];
  now?: () => number;
}

export const SETTINGS_KEY = 'worktrees.settings';
export const slimmedKey = (sessionId: string) => `worktrees.slimmed.${sessionId}`;
const sizesKey = (workspaceId: string) => `worktrees.sizes.${workspaceId}`;
const TEMP_IDLE_MS = 30 * 60_000;
const ATTENTION_FRESH_MS = 60_000;
const WINDOWS_SLOW_MS = 2_000;

class Cancelled extends Error {}

/** One measurement of a folder. Exported for the host test. */
export async function measureFolder(root: string, ignored: readonly string[], cancelled: () => boolean = () => false): Promise<NonNullable<WorktreeSize>> {
  const dirs = new Set(ignored.filter((p) => p.endsWith('/')).map((p) => p.slice(0, -1)));
  const seen = new Set<string>();
  const buckets = new Map<string, number>();
  let total = 0;
  let rebuildable = 0;
  let sinceYield = 0;
  const stack: { abs: string; rel: string; bucket: string | null }[] = [{ abs: root, rel: '', bucket: null }];
  const unavailable = (): NonNullable<WorktreeSize> => ({ total: 0, work: 0, rebuildable: 0, measuredAt: new Date().toISOString(), folders: [], unavailable: true });
  while (stack.length) {
    if (cancelled()) throw new Cancelled();
    const dir = stack.pop()!;
    let entries: Dirent[];
    try {
      entries = await readdir(dir.abs, { withFileTypes: true });
    } catch {
      if (dir.rel === '') return unavailable();
      continue; // a sub-folder vanished or cannot be read: skip it
    }
    const files: { abs: string; bucket: string | null }[] = [];
    for (const e of entries) {
      if (dir.rel === '' && e.name === '.git') continue;
      const rel = dir.rel ? `${dir.rel}/${e.name}` : e.name;
      const abs = join(dir.abs, e.name);
      const bucket = dir.bucket ?? (dirs.has(rel) ? rel : null);
      // Symbolic links (and Windows junctions, which Node reports as links) are never followed.
      if (e.isDirectory() && !e.isSymbolicLink()) stack.push({ abs, rel, bucket });
      else files.push({ abs, bucket });
    }
    for (let i = 0; i < files.length; i += 64) {
      const stats = await Promise.all(files.slice(i, i + 64).map((f) => lstat(f.abs, { bigint: true }).catch(() => null)));
      stats.forEach((st, j) => {
        if (!st) return;
        if (st.nlink > 1n) {
          const id = `${st.dev}:${st.ino}`;
          if (seen.has(id)) return;
          seen.add(id);
        }
        const size = Number(st.size);
        total += size;
        const bucket = files[i + j]!.bucket;
        if (bucket) {
          rebuildable += size;
          buckets.set(bucket, (buckets.get(bucket) ?? 0) + size);
        }
      });
    }
    sinceYield += entries.length;
    if (sinceYield >= 500) {
      sinceYield = 0;
      await new Promise((r) => setImmediate(r));
    }
  }
  if (!existsSync(root)) return unavailable();
  const folders = [...buckets]
    .map(([path, bytes]) => ({ path, bytes }))
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, WORKTREE_LIMITS.folders);
  return { total, work: total - rebuildable, rebuildable, measuredAt: new Date().toISOString(), folders, unavailable: false };
}

/** Ignored paths as Git prints them (folders end with `/`). */
export async function listIgnored(cwd: string): Promise<string[]> {
  return ignoredFolders(await git(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'], { cwd }));
}

/**
 * Where agents other than ADE keep worktrees for this repository: Claude Code's `.claude/worktrees` in the repository
 * and in the folder the repository is in (Claude Code started one level up). Pure.
 */
export function agentWorktreeDirs(repoRoot: string): { dir: string; label: string }[] {
  const root = resolve(repoRoot);
  const parent = dirname(root);
  const dirs = [{ dir: join(root, '.claude', 'worktrees'), label: 'In the repository' }];
  if (parent !== root) dirs.push({ dir: join(parent, '.claude', 'worktrees'), label: 'In the folder above' });
  return dirs;
}

/** `git status --porcelain -z`: changed tracked files and untracked files. */
async function statusOf(cwd: string): Promise<{ uncommitted: string[]; untracked: string[] }> {
  const out = await git(['status', '--porcelain=v1', '-z', '--untracked-files=all'], { cwd });
  const parts = out.split('\0');
  const uncommitted: string[] = [];
  const untracked: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]!;
    if (entry.length < 4) continue;
    const code = entry.slice(0, 2);
    const path = entry.slice(3);
    if (code === '??') untracked.push(path);
    else {
      uncommitted.push(path);
      if (code[0] === 'R' || code[0] === 'C') i++; // the original path follows
    }
  }
  return { uncommitted, untracked };
}

interface LiveState {
  at: number;
  attributed: Map<string, Attributed[]>;
  processesOk: boolean;
  processesReason: string | null;
  portsOk: boolean;
  portsReason: string | null;
  ports: WorktreePort[];
  stray: WorktreePort[];
  probeMs: number;
  /** Every process the system listed, for Left behind. Never stored. */
  processes: ProbeProcess[];
}

type Target = { key: string; path: string; session: Session | null; title: string };

export class WorktreesService {
  private readonly platform: NodeJS.Platform;
  private readonly caseInsensitive: boolean;
  private readonly now: () => number;
  /** One measurement at a time: the current one and the ones waiting, per workspace. */
  private readonly queue: { workspaceId: string; path: string }[] = [];
  private current: { workspaceId: string; path: string; cancelled: boolean } | null = null;
  private readonly lastLive = new Map<string, LiveState>();
  private readonly commands = new Map<string, { seq: number; list: { at: number; text: string }[] }>();
  private readonly previews = new Map<string, Map<string, number>>();
  private slowWindows = false;
  private disposed = false;

  constructor(private readonly deps: WorktreesDeps) {
    this.platform = deps.platform ?? process.platform;
    this.caseInsensitive = this.platform === 'win32';
    this.now = deps.now ?? Date.now;
  }

  // ------------------------------------------------------------------ settings and marks

  settings(): WorktreeSettings {
    const parsed = WorktreeSettings.safeParse(this.deps.repos.settings.raw(SETTINGS_KEY) ?? {});
    return parsed.success ? parsed.data : WorktreeSettings.parse({});
  }

  saveSettings(value: WorktreeSettings): WorktreeSettings {
    this.deps.repos.settings.set(SETTINGS_KEY, value);
    return this.settings();
  }

  needsSetup(sessionId: string): boolean {
    return this.deps.repos.settings.get<boolean>(slimmedKey(sessionId), false);
  }

  setupDone(sessionId: string): void {
    if (this.needsSetup(sessionId)) this.deps.repos.settings.set(slimmedKey(sessionId), false);
  }

  // ------------------------------------------------------------------ rows

  private workspace(workspaceId: string) {
    const ws = this.deps.repos.workspaces.get(workspaceId);
    if (!ws) throw new RpcError('not_found', 'Unknown workspace');
    return ws;
  }

  private targets(workspaceId: string): Target[] {
    const ws = this.workspace(workspaceId);
    const rows: Target[] = [{ key: ws.rootPath, path: ws.rootPath, session: null, title: 'Your checkout' }];
    for (const s of this.deps.repos.sessions.list(workspaceId)) {
      if (s.inPlace || !s.worktreePath || !existsSync(s.worktreePath)) continue;
      rows.push({ key: s.worktreePath, path: s.worktreePath, session: s, title: givenTitle(s) });
    }
    return rows;
  }

  private sizes(workspaceId: string): Record<string, NonNullable<WorktreeSize>> {
    return this.deps.repos.settings.get<Record<string, NonNullable<WorktreeSize>>>(sizesKey(workspaceId), {});
  }

  private lastEventAt(sessionId: string): string | null {
    return this.deps.repos.db.get<{ ts: string | null }>('SELECT MAX(ts) AS ts FROM events WHERE session_id = ?', sessionId)?.ts ?? null;
  }

  private async verdictFor(t: Target): Promise<LossVerdict> {
    try {
      const status = await statusOf(t.path);
      const s = t.session;
      const branch = s?.branch ?? null;
      const base = s?.baseCommit ?? null;
      // CN-11: Remove keeps the branch of a landed session that has commits, so those commits are not lost.
      const keptBranch = s && branch && isTerminal(s.state) && (await this.keepsBranch(t.path, s)) ? branch : null;
      const args = ['rev-list', '--count', 'HEAD', '--not', ...(branch && !keptBranch ? [`--exclude=${branch}`] : []), '--branches', '--remotes'];
      const onlyHere = Number((await git(args, { cwd: t.path })).trim()) || 0;
      const ahead = base ? Number((await git(['rev-list', '--count', `${base}..HEAD`], { cwd: t.path }).catch(() => '0')).trim()) || 0 : 0;
      let remoteRef: string | null = null;
      if (ahead > 0) {
        const refs = await git(['for-each-ref', '--contains', 'HEAD', '--format=%(refname:short)', 'refs/remotes'], { cwd: t.path }).catch(() => '');
        remoteRef = refs.split(/\r?\n/).find((r) => r && !r.endsWith('/HEAD')) ?? null;
      }
      const landed = s ? this.deps.repos.events.listOfTypes(s.id, ['session.landed']) : [];
      const landedFiles = landed.length ? landed.flatMap((e) => (e.type === 'session.landed' ? e.files : [])) : null;
      return lossVerdict({ status, commitsOnlyHere: onlyHere, landedFiles, remoteRef, pullRequest: s && ahead > 0 ? this.deps.pullRequest(s.id) : null, keptBranch: ahead > 0 ? keptBranch : null });
    } catch (err) {
      return lossVerdict({ status: null, commitsOnlyHere: null, landedFiles: null, remoteRef: null, pullRequest: null, error: (err as Error).message.split('\n')[0]!.slice(0, 200) });
    }
  }

  // ------------------------------------------------------------------ processes and ports

  private commandsOf(sessionId: string): { at: number; text: string }[] {
    const seq = this.deps.repos.events.lastSeq(sessionId);
    const cached = this.commands.get(sessionId);
    if (cached && cached.seq === seq) return cached.list;
    const list: { at: number; text: string }[] = [];
    for (const e of this.deps.repos.events.listOfTypes(sessionId, ['command.started', 'tool.call']) as SessionEvent[]) {
      if (e.type === 'command.started') list.push({ at: Date.parse(e.ts), text: e.command });
      else if (e.type === 'tool.call' && e.kind === 'execute') {
        const body = e.content.flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('\n');
        list.push({ at: Date.parse(e.ts), text: `${e.title}\n${body}` });
      }
    }
    this.commands.set(sessionId, { seq, list });
    return list;
  }

  private async probeLive(workspaceId: string, terminals: readonly { sessionId: string; pid: number }[]): Promise<LiveState> {
    const targets = this.targets(workspaceId);
    const [procs, ports] = await Promise.all([this.deps.probe.processes(), this.deps.probe.listeningPorts()]);
    if (procs.ok && this.platform === 'win32') this.slowWindows = procs.ms > WINDOWS_SLOW_MS;
    const roots: WorktreeRoot[] = targets.map((t) => {
      const pids = t.session ? this.deps.agentPids(t.session.id) : { agent: null, commands: [] };
      return {
        key: t.key,
        path: t.path,
        agentPid: pids.agent,
        startedPids: [...pids.commands, ...(t.session ? terminals.filter((x) => x.sessionId === t.session!.id).map((x) => x.pid) : [])],
      };
    });
    const list: ProbeProcess[] = procs.ok ? procs.items : [];
    const own = new Set(this.deps.ownPids ?? []);
    const tracked = new Set(roots.flatMap((r) => [...r.startedPids, ...(r.agentPid ? [r.agentPid] : [])]));
    // ADE itself, and its short-lived children (the Git calls of this page), are never listed.
    const exclude = new Set(list.filter((p) => own.has(p.pid) || (own.has(p.parentPid) && !tracked.has(p.pid))).map((p) => p.pid));
    const attributed = procs.ok ? attribute(list, roots, this.caseInsensitive, exclude) : new Map<string, Attributed[]>(roots.map((r) => [r.key, []]));
    const owner = new Map<number, Target>();
    for (const t of targets) for (const a of attributed.get(t.key) ?? []) owner.set(a.process.pid, t);
    const byPid = new Map(list.map((p) => [p.pid, p]));
    const machinePorts: (ProbePort & { pid: number })[] = [];
    const seenPort = new Set<string>();
    for (const p of ports.ok ? ports.items : []) {
      if (p.pid === null) continue;
      const k = `${p.port}:${p.pid}`;
      if (seenPort.has(k)) continue;
      seenPort.add(k);
      machinePorts.push(p as ProbePort & { pid: number });
    }
    const sessions: SessionCommands[] = this.deps.repos.sessions.list(workspaceId).map((s) => ({ sessionId: s.id, title: givenTitle(s), commands: this.commandsOf(s.id) }));
    const owners = machinePorts.map((p) => {
      const t = owner.get(p.pid) ?? null;
      const proc = byPid.get(p.pid);
      return { port: p.port, pid: p.pid, processName: proc?.name ?? `pid ${p.pid}`, startedAt: proc?.startedAt ?? null, ownerSessionId: t?.session?.id ?? null, target: t };
    });
    const calls = wrongServer(owners, sessions);
    const wports: WorktreePort[] = [];
    const stray: WorktreePort[] = [];
    for (const o of owners) {
      const port: WorktreePort = {
        port: o.port,
        pid: o.pid,
        processName: o.processName,
        startedAt: o.startedAt,
        ownerTitle: o.target ? o.target.title : null,
        ownerSessionId: o.ownerSessionId,
        calledBy: calls.get(`${o.port}:${o.pid}`) ?? [],
      };
      if (o.target) wports.push(port);
      else if (port.calledBy.length) stray.push(port);
    }
    const state: LiveState = {
      at: this.now(),
      attributed,
      processesOk: procs.ok,
      processesReason: procs.ok ? null : procs.reason,
      portsOk: ports.ok,
      portsReason: ports.ok ? null : ports.reason,
      ports: wports.sort((a, b) => a.port - b.port),
      stray: stray.sort((a, b) => a.port - b.port),
      probeMs: procs.ok ? procs.ms : 0,
      processes: list.filter((p) => !exclude.has(p.pid)),
    };
    this.lastLive.set(workspaceId, state);
    return state;
  }

  private processesOf(live: LiveState, key: string): WorktreeProcess[] {
    return (live.attributed.get(key) ?? []).map((a) => ({
      pid: a.process.pid,
      parentPid: a.process.parentPid,
      name: a.process.name.slice(0, 260),
      commandLine: redactSecrets(a.process.commandLine ?? a.process.exe ?? '').slice(0, WORKTREE_LIMITS.commandLine),
      memoryBytes: a.process.memoryBytes,
      startedAt: a.process.startedAt,
      reason: a.reason,
      isAgent: a.isAgent,
    }));
  }

  private slimState(t: Target, live: LiveState): { canSlim: boolean; slimReason: string | null } {
    if (!t.session) return { canSlim: false, slimReason: 'Your checkout is never slimmed.' };
    if (!live.processesOk) return { canSlim: false, slimReason: 'ADE cannot list processes here, so it cannot tell whether something still uses the folder.' };
    const s = t.session;
    if (this.deps.hasActiveTurn(s.id) || ['queued', 'starting', 'working', 'waiting-on-user'].includes(s.state)) return { canSlim: false, slimReason: 'The agent is working in it.' };
    const running = (live.attributed.get(t.key) ?? []).filter((a) => !a.isAgent);
    if (running.length) return { canSlim: false, slimReason: `Stop its ${running.length === 1 ? 'process' : `${running.length} processes`} first.` };
    return { canSlim: true, slimReason: null };
  }

  private attentionOf(workspaceId: string, live: LiveState | null, freeBytes: number | null): string[] {
    const out: string[] = [];
    const threshold = this.settings().lowSpaceGb * 1024 ** 3;
    if (freeBytes !== null && freeBytes < threshold) out.push(`Only ${bytesText(freeBytes)} free on the drive that holds the worktrees (the warning starts below ${this.settings().lowSpaceGb} GB).`);
    if (live) {
      const wrong = [...live.ports, ...live.stray].filter((p) => p.calledBy.length);
      if (wrong.length) out.push(`${wrong.length === 1 ? `Port ${wrong[0]!.port} answers` : `${wrong.length} ports answer`} from another worktree than the session that called ${wrong.length === 1 ? 'it' : 'them'}.`);
      const ended = this.targets(workspaceId).filter((t) => t.session && isTerminal(t.session.state) && (live.attributed.get(t.key)?.length ?? 0) > 0);
      if (ended.length) out.push(`Processes still run in the worktree of an ended session (${ended.map((t) => t.title).join(', ')}).`);
    }
    return out;
  }

  private async freeBytes(): Promise<number | null> {
    try {
      const s = await statfs(this.deps.paths.worktrees);
      return Number(s.bavail) * Number(s.bsize);
    } catch {
      return null;
    }
  }

  private pollMs(): number {
    return this.slowWindows ? 15_000 : 5_000;
  }

  // ------------------------------------------------------------------ requests

  async view(workspaceId: string, terminals: readonly { sessionId: string; pid: number }[]): Promise<WorktreesView> {
    this.workspace(workspaceId);
    const targets = this.targets(workspaceId);
    const [live, freeBytes, verdicts, leftovers] = await Promise.all([
      this.probeLive(workspaceId, terminals),
      this.freeBytes(),
      this.mapLimit(targets, 4, (t) => this.verdictFor(t)),
      this.leftovers(workspaceId),
    ]);
    const sizes = this.sizes(workspaceId);
    const rows: WorktreeRow[] = targets.map((t, i) => {
      const s = t.session;
      const landed = s ? this.deps.repos.events.listOfTypes(s.id, ['session.landed']).at(-1) : undefined;
      return {
        sessionId: s?.id ?? null,
        title: t.title,
        agentId: s?.agentId ?? null,
        path: t.path,
        branch: s?.branch ?? null,
        state: s?.state ?? null,
        endedAt: s?.endedAt ?? null,
        landedAt: landed?.ts ?? null,
        lastEventAt: s ? this.lastEventAt(s.id) : null,
        size: sizes[t.key] ?? null,
        processes: this.processesOf(live, t.key),
        ports: [...new Set(live.ports.filter((p) => (live.attributed.get(t.key) ?? []).some((a) => a.process.pid === p.pid)).map((p) => p.port))],
        verdict: verdicts[i]!,
        ...this.slimState(t, live),
        needsSetup: s ? this.needsSetup(s.id) : false,
      };
    });
    const lowSpace = freeBytes !== null && freeBytes < this.settings().lowSpaceGb * 1024 ** 3;
    return {
      workspaceId,
      rows,
      leftovers,
      freeBytes,
      lowSpace,
      strayPorts: live.stray,
      ports: live.ports,
      portsAvailable: live.portsOk,
      portsReason: live.portsReason,
      processesAvailable: live.processesOk,
      processesReason: live.processesReason,
      attention: this.attentionOf(workspaceId, live, freeBytes),
      measuring: this.measuring(workspaceId),
      pollMs: this.pollMs(),
      warm: null, // CN-14: added by the composition root
    };
  }

  async live(workspaceId: string, terminals: readonly { sessionId: string; pid: number }[]): Promise<WorktreesLive> {
    const live = await this.probeLive(workspaceId, terminals);
    const freeBytes = await this.freeBytes();
    return {
      workspaceId,
      rows: this.targets(workspaceId).map((t) => ({
        path: t.path,
        processes: this.processesOf(live, t.key),
        ports: [...new Set(live.ports.filter((p) => (live.attributed.get(t.key) ?? []).some((a) => a.process.pid === p.pid)).map((p) => p.port))],
        ...this.slimState(t, live),
      })),
      ports: live.ports,
      strayPorts: live.stray,
      portsAvailable: live.portsOk,
      portsReason: live.portsReason,
      processesAvailable: live.processesOk,
      processesReason: live.processesReason,
      attention: this.attentionOf(workspaceId, live, freeBytes),
    };
  }

  /** The top bar's dot. Reuses the page's last probe for a minute; otherwise probes once. */
  async attention(workspaceId: string): Promise<string[]> {
    this.workspace(workspaceId);
    const cached = this.lastLive.get(workspaceId);
    const live = cached && this.now() - cached.at < ATTENTION_FRESH_MS ? cached : await this.probeLive(workspaceId, []);
    return this.attentionOf(workspaceId, live, await this.freeBytes());
  }

  // ------------------------------------------------------------------ measuring

  private measuring(workspaceId: string): string[] {
    return [...(this.current?.workspaceId === workspaceId ? [this.current.path] : []), ...this.queue.filter((q) => q.workspaceId === workspaceId).map((q) => q.path)];
  }

  private measurable(workspaceId: string): Set<string> {
    const set = new Set(this.targets(workspaceId).map((t) => t.key));
    return set;
  }

  measure(workspaceId: string, paths: readonly string[]): void {
    const known = this.measurable(workspaceId);
    for (const p of paths) {
      if (!known.has(p) && !this.leftoverPaths.has(p)) throw new RpcError('invalid', 'That folder is not one of this workspace’s worktrees.');
      if (this.current?.path === p || this.queue.some((q) => q.path === p)) continue;
      this.queue.push({ workspaceId, path: p });
    }
    this.deps.emit(workspaceId);
    void this.drain();
  }

  cancelMeasure(workspaceId: string): void {
    for (let i = this.queue.length - 1; i >= 0; i--) if (this.queue[i]!.workspaceId === workspaceId) this.queue.splice(i, 1);
    if (this.current?.workspaceId === workspaceId) this.current.cancelled = true;
    this.deps.emit(workspaceId);
  }

  /** Paths of leftover folders from the last listing; they may be measured too. */
  private readonly leftoverPaths = new Set<string>();

  private async drain(): Promise<void> {
    if (this.current) return;
    while (!this.disposed) {
      const next = this.queue.shift();
      if (!next) return;
      const job = { ...next, cancelled: false };
      this.current = job;
      try {
        const ignored = await listIgnored(job.path).catch(() => [] as string[]);
        const size = await measureFolder(job.path, ignored, () => job.cancelled || this.disposed);
        if (!this.disposed) {
          const all = this.sizes(job.workspaceId);
          all[job.path] = size;
          this.deps.repos.settings.set(sizesKey(job.workspaceId), all);
        }
      } catch (err) {
        if (!(err instanceof Cancelled)) {
          // A folder that cannot be walked reads "Not available".
          if (!this.disposed) {
            const all = this.sizes(job.workspaceId);
            all[job.path] = { total: 0, work: 0, rebuildable: 0, measuredAt: new Date().toISOString(), folders: [], unavailable: true };
            this.deps.repos.settings.set(sizesKey(job.workspaceId), all);
          }
        }
      } finally {
        this.current = null;
      }
      if (!this.disposed) this.deps.emit(job.workspaceId);
    }
  }

  private forgetSize(workspaceId: string, path: string) {
    const all = this.sizes(workspaceId);
    if (all[path]) {
      delete all[path];
      this.deps.repos.settings.set(sizesKey(workspaceId), all);
    }
  }

  // ------------------------------------------------------------------ slim

  private sessionTarget(workspaceId: string, sessionId: string): Target & { session: Session } {
    const t = this.targets(workspaceId).find((x) => x.session?.id === sessionId);
    if (!t || !t.session) throw new RpcError('not_found', 'That session has no worktree in this workspace.');
    return t as Target & { session: Session };
  }

  async slimPreview(workspaceId: string, sessionIds: readonly string[], terminals: readonly { sessionId: string; pid: number }[] = []): Promise<SlimPreview[]> {
    const live = await this.probeLive(workspaceId, terminals);
    const out: SlimPreview[] = [];
    for (const id of sessionIds) {
      const t = this.sessionTarget(workspaceId, id);
      const state = this.slimState(t, live);
      if (!state.canSlim) throw new RpcError('busy', `${t.title}: ${state.slimReason}`);
      const ignored = (await listIgnored(t.path)).filter((p) => p.endsWith('/'));
      const entries: { path: string; bytes: number }[] = [];
      for (const rel of ignored) {
        const size = await measureFolder(join(t.path, rel), []);
        entries.push({ path: rel, bytes: size.total });
      }
      const c = slimCandidates(entries, WORKTREE_LIMITS.slimMinBytes);
      this.previews.set(id, new Map(c.folders.map((f) => [f.path, f.bytes])));
      out.push({ sessionId: id, folders: c.folders, totalBytes: c.totalBytes });
    }
    return out;
  }

  async slim(workspaceId: string, items: readonly { sessionId: string; folders: readonly string[] }[], terminals: readonly { sessionId: string; pid: number }[] = []): Promise<{ freedBytes: number; refused: string[] }> {
    const live = await this.probeLive(workspaceId, terminals);
    const refused: string[] = [];
    let freedAll = 0;
    for (const item of items) {
      const t = this.sessionTarget(workspaceId, item.sessionId);
      const state = this.slimState(t, live);
      if (!state.canSlim) {
        refused.push(`${t.title}: ${state.slimReason}`);
        continue;
      }
      const ignored = new Set((await listIgnored(t.path)).filter((p) => p.endsWith('/')).map((p) => p.slice(0, -1)));
      const preview = this.previews.get(item.sessionId);
      const deleted: string[] = [];
      let freed = 0;
      for (const rel of item.folders) {
        const abs = resolve(t.path, rel);
        const inside = relative(t.path, abs);
        if (!inside || inside.startsWith('..') || isAbsolute(inside) || !ignored.has(rel) || !preview?.has(rel)) {
          refused.push(`${t.title}: ${rel} is no longer an ignored folder, so it was kept.`);
          continue;
        }
        await rm(abs, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        deleted.push(rel);
        freed += preview.get(rel) ?? 0;
      }
      this.previews.delete(item.sessionId);
      if (!deleted.length) continue;
      freedAll += freed;
      this.deps.repos.settings.set(slimmedKey(item.sessionId), true);
      this.deps.repos.audit.append({ workspaceId, sessionId: item.sessionId, actor: 'user', action: 'worktree.slim', detail: { paths: deleted, bytes: freed } });
      this.deps.record(item.sessionId, { type: 'notice', level: 'info', text: slimNotice(freed) });
      this.forgetSize(workspaceId, t.path);
    }
    this.deps.emit(workspaceId);
    return { freedBytes: freedAll, refused };
  }

  // ------------------------------------------------------------------ remove and stop

  async remove(workspaceId: string, sessionId: string, terminals: readonly { sessionId: string; pid: number }[] = []): Promise<{ patchPath: string | null }> {
    const ws = this.workspace(workspaceId);
    const t = this.sessionTarget(workspaceId, sessionId);
    // TM-06: ADE's own terminals in the worktree end first (and are waited for); other programs still block removal.
    await this.deps.releaseTerminals?.(sessionId);
    const live = await this.probeLive(workspaceId, terminals);
    const running = (live.attributed.get(t.key) ?? []).filter((a) => !a.isAgent);
    if (running.length) throw new RpcError('busy', `Stop the ${running.length === 1 ? 'process' : `${running.length} processes`} in this worktree first.`);
    const verdict = await this.verdictFor(t);
    let patchPath: string | null;
    if (!isTerminal(t.session.state)) {
      // RV-08: a live session is discarded (the agent stops, the patch is kept 30 days).
      patchPath = await this.deps.discard(sessionId);
    } else {
      const s = t.session;
      // CN-11: a landed session keeps its history. A branch with commits past the base (a Commit landing, or the
      // user's own commits) stays; only an empty branch goes with the worktree.
      const branch = (await this.keepsBranch(ws.rootPath, s)) ? null : s.branch;
      patchPath = s.baseCommit
        ? await discardWorktree({ repo: ws.rootPath, worktree: t.path, branch, baseCommit: s.baseCommit, sessionId, patchPath: join(this.deps.paths.patches, `${sessionId}.patch`), trashDir: trashDir(this.deps.paths.worktrees), onTrashed: purgeLater })
        : (await removeWorktree(ws.rootPath, t.path, branch, trashDir(this.deps.paths.worktrees)).then((moved) => moved && purgeLater(moved)), null);
      // ST-12: the linked repositories' worktrees go with it, each keeping a branch that has commits past its base.
      for (const l of linkedReposOf(this.deps.repos.events.listOfTypes(sessionId, ['links.set']))) {
        if (!existsSync(l.worktreePath)) continue;
        const linkedBranch = (await this.keepsBranch(l.rootPath, { ...s, branch: l.branch, baseCommit: l.baseCommit })) ? null : l.branch;
        await discardWorktree({ repo: l.rootPath, worktree: l.worktreePath, branch: linkedBranch, baseCommit: l.baseCommit, sessionId, patchPath: join(this.deps.paths.patches, `${sessionId}-linked-${l.position}.patch`), trashDir: trashDir(this.deps.paths.worktrees), onTrashed: purgeLater }).catch((err: Error) =>
          this.deps.record(sessionId, { type: 'notice', level: 'warning', text: `The worktree of the linked repository ${l.name} was not removed: ${err.message}` }),
        );
      }
      this.deps.repos.audit.append({ workspaceId, sessionId, actor: 'user', action: 'worktree.remove', detail: { path: t.path, verdict: verdict.kind, patchPath } });
      this.deps.record(sessionId, { type: 'notice', level: 'info', text: `You removed this session's worktree. ${lossSentence(verdict)} The history stays.` });
    }
    this.deps.repos.settings.set(slimmedKey(sessionId), false);
    this.forgetSize(workspaceId, t.path);
    this.deps.emit(workspaceId);
    return { patchPath };
  }

  /**
   * True when removing a landed session's worktree must keep its branch: the branch has commits past the session's
   * base (or the base is unknown), so deleting it would lose history.
   */
  private async keepsBranch(cwd: string, s: Session): Promise<boolean> {
    if (!s.branch) return false;
    if (!s.baseCommit) return true;
    const out = await git(['rev-list', '--count', `${s.baseCommit}..refs/heads/${s.branch}`], { cwd }).catch(() => null);
    // A branch Git cannot read is kept: nothing is deleted on a guess.
    return out === null || (Number(out.trim()) || 0) > 0;
  }

  async stopProcess(workspaceId: string, path: string, wanted: readonly { pid: number; startedAt: number | null }[], terminals: readonly { sessionId: string; pid: number }[]): Promise<{ stopped: number[]; refused: string[] }> {
    const t = this.targets(workspaceId).find((x) => x.key === path);
    if (!t) throw new RpcError('not_found', 'That worktree is not in this workspace.');
    const live = await this.probeLive(workspaceId, terminals);
    const here = live.attributed.get(t.key) ?? [];
    const stopped: number[] = [];
    const refused: string[] = [];
    for (const w of wanted) {
      const a = here.find((x) => x.process.pid === w.pid);
      if (!a) {
        refused.push(`Process ${w.pid} no longer runs in this worktree.`);
        continue;
      }
      if (a.process.startedAt !== w.startedAt) {
        refused.push(`Process ${w.pid} is not the one you saw: its number now belongs to another process.`);
        continue;
      }
      if (a.isAgent) {
        refused.push(`${a.process.name} is the session's agent: end the session instead.`);
        continue;
      }
      await this.deps.kill(a.process.pid);
      stopped.push(a.process.pid);
      this.deps.repos.audit.append({ workspaceId, sessionId: t.session?.id ?? null, actor: 'user', action: 'process.stop', detail: { pid: a.process.pid, name: a.process.name, path: t.path } });
    }
    this.deps.emit(workspaceId);
    return { stopped, refused };
  }

  // ------------------------------------------------------------------ left behind

  private async ageOf(path: string): Promise<number | null> {
    try {
      let newest = (await stat(path)).mtimeMs;
      for (const name of (await readdir(path)).slice(0, 200)) {
        const st = await lstat(join(path, name)).catch(() => null);
        if (st && st.mtimeMs > newest) newest = st.mtimeMs;
      }
      return Math.max(0, this.now() - newest);
    } catch {
      return null;
    }
  }

  async leftovers(workspaceId: string): Promise<WorktreeLeftover[]> {
    const ws = this.workspace(workspaceId);
    const sizes = this.sizes(workspaceId);
    const out: WorktreeLeftover[] = [];
    const owned = new Set<string>();
    for (const w of this.deps.repos.workspaces.list()) for (const s of this.deps.repos.sessions.list(w.id)) if (s.worktreePath) owned.add(this.key(s.worktreePath));
    // ST-12: a linked repository's worktree belongs to the session that links it, not to this workspace's leftovers.
    for (const id of this.deps.repos.events.sessionsWithType('links.set')) for (const l of linkedReposOf(this.deps.repos.events.listOfTypes(id, ['links.set']))) owned.add(this.key(l.worktreePath));
    const lastLive = this.lastLive.get(workspaceId);
    const hasProcess = (p: string) =>
      !!lastLive &&
      lastLive.processes.some(
        (x) => (x.cwd && insidePath(x.cwd, p, this.caseInsensitive)) || (x.exe && mentionsPath(x.exe, p, this.caseInsensitive)) || (x.commandLine && mentionsPath(x.commandLine, p, this.caseInsensitive)),
      );
    const folder = join(this.deps.paths.worktrees, `${slugify(ws.name, 20)}-${ws.id.slice(0, 6)}`);
    for (const name of await readdir(folder).catch(() => [] as string[])) {
      const p = join(folder, name);
      if (owned.has(this.key(p))) continue;
      const st = await stat(p).catch(() => null);
      if (!st?.isDirectory()) continue;
      out.push({ kind: 'folder-without-session', path: p, bytes: sizes[p]?.total ?? null, ageMs: await this.ageOf(p), inUse: hasProcess(p), sessionId: null, label: null });
    }
    for (const s of this.deps.repos.sessions.list(workspaceId)) {
      if (s.inPlace || !s.worktreePath || isTerminal(s.state) || existsSync(s.worktreePath)) continue;
      out.push({ kind: 'session-without-folder', path: s.worktreePath, bytes: null, ageMs: null, inUse: false, sessionId: s.id, label: givenTitle(s) });
    }
    const records = await git(['worktree', 'list', '--porcelain'], { cwd: ws.rootPath }).catch(() => '');
    for (const block of records.split(/\r?\n\r?\n/)) {
      const lines = block.split(/\r?\n/);
      const path = lines.find((l) => l.startsWith('worktree '))?.slice(9);
      if (path && lines.some((l) => l.startsWith('prunable'))) out.push({ kind: 'prunable-record', path, bytes: null, ageMs: null, inUse: false, sessionId: null, label: null });
    }
    // Claude Code's own worktrees, beside ADE's: shown so their size and processes are visible too.
    for (const { dir, label } of agentWorktreeDirs(ws.rootPath)) {
      for (const name of await readdir(dir).catch(() => [] as string[])) {
        const p = join(dir, name);
        if (owned.has(this.key(p))) continue;
        const st = await stat(p).catch(() => null);
        if (!st?.isDirectory()) continue;
        const status = await statusOf(p).catch(() => null);
        out.push({ kind: 'agent-worktree', path: p, bytes: sizes[p]?.total ?? null, ageMs: await this.ageOf(p), inUse: hasProcess(p), sessionId: null, label, changes: status ? status.uncommitted.length + status.untracked.length : null });
      }
    }
    const temps: { dir: string; label: string }[] = [
      { dir: this.deps.paths.baselineTmp, label: 'Baseline' },
      { dir: this.deps.paths.integrateTmp, label: 'Integrate' },
      ...(this.deps.paths.landingsTmp ? [{ dir: this.deps.paths.landingsTmp, label: 'Landings' }] : []),
      { dir: join(this.deps.paths.worktrees, 'workflow-runs'), label: 'Workflow run' },
    ];
    for (const { dir, label } of temps) {
      for (const name of await readdir(dir).catch(() => [] as string[])) {
        const p = join(dir, name);
        const st = await stat(p).catch(() => null);
        if (!st?.isDirectory()) continue;
        const ageMs = await this.ageOf(p);
        const run = label === 'Workflow run' ? this.deps.repos.workflowRuns.get(name) : null;
        const activeRun = !!run && ['running', 'waiting-gate', 'paused'].includes(run.status);
        // A job keeps its temporary worktree for 30 minutes after its last use, then removes it itself.
        const inUse = activeRun || ageMs === null || ageMs < TEMP_IDLE_MS || hasProcess(p);
        out.push({ kind: 'temporary', path: p, bytes: sizes[p]?.total ?? null, ageMs, inUse, sessionId: null, label });
      }
    }
    this.leftoverPaths.clear();
    for (const l of out) if (l.kind === 'folder-without-session' || l.kind === 'temporary' || l.kind === 'agent-worktree') this.leftoverPaths.add(l.path);
    return out;
  }

  private key(p: string) {
    const r = resolve(p);
    return this.caseInsensitive ? r.toLowerCase() : r;
  }

  async removeLeftover(workspaceId: string, path: string): Promise<void> {
    const ws = this.workspace(workspaceId);
    const item = (await this.leftovers(workspaceId)).find((l) => l.path === path);
    if (!item || (item.kind !== 'folder-without-session' && item.kind !== 'temporary' && item.kind !== 'agent-worktree')) throw new RpcError('not_found', 'That folder is not left behind any more.');
    if (item.inUse) throw new RpcError('busy', 'That folder is in use.');
    if (item.kind === 'agent-worktree') {
      // Work that exists only in an agent's worktree is never deleted from here; its branch stays.
      if (item.changes !== 0) throw new RpcError('busy', item.changes ? `That worktree has ${item.changes} uncommitted ${item.changes === 1 ? 'file' : 'files'}. Commit or discard them in it first.` : 'Git could not say whether that worktree has uncommitted work, so it stays.');
      const common = await git(['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: item.path }).catch(() => '');
      const repo = common.trim() ? dirname(common.trim()) : ws.rootPath;
      // In a folder that is no worktree of its own, Git answers for the repository around it, and "no changes" says
      // nothing about what is in the folder.
      const real = async (p: string) => this.key(await realpath(p).catch(() => p));
      const here = await real(item.path);
      let own: WorktreeEntry | null = null;
      for (const w of await listWorktrees(repo).catch(() => [])) if ((await real(w.path)) === here) own = w;
      if (!own) throw new RpcError('refused', 'Git does not know that folder as a worktree, so ADE cannot tell whether it holds work. Look inside and delete it yourself.');
      if (own.locked !== null) throw new RpcError('busy', `That worktree is locked${own.locked ? ` (${own.locked})` : ''}: something still needs it. Unlock it on the Git page first.`);
      if (!own.branch && own.head && !(await git(['for-each-ref', '--count=1', `--contains=${own.head}`, 'refs/heads', 'refs/tags', 'refs/remotes'], { cwd: repo })).trim()) {
        // Commits on no branch go with the worktree: kept as the Git page keeps them.
        await git(['update-ref', `${REMOVED_REFS}/${randomUUID()}/head`, own.head], { cwd: repo });
      }
      await removeWorktree(repo, item.path, null);
      this.deps.repos.audit.append({ workspaceId, sessionId: null, actor: 'user', action: 'worktree.removeLeftover', detail: { path: item.path, kind: item.kind, bytes: item.bytes } });
      this.forgetSize(workspaceId, item.path);
      this.deps.emit(workspaceId);
      return;
    }
    // A folder Git still knows as a worktree is removed through Git; anything else is deleted.
    await removeWorktree(ws.rootPath, item.path, null).catch(() => rm(item.path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
    if (existsSync(item.path)) await rm(item.path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    this.deps.repos.audit.append({ workspaceId, sessionId: null, actor: 'user', action: 'worktree.removeLeftover', detail: { path: item.path, kind: item.kind, bytes: item.bytes } });
    this.forgetSize(workspaceId, item.path);
    this.deps.emit(workspaceId);
  }

  async prune(workspaceId: string): Promise<{ pruned: number }> {
    const ws = this.workspace(workspaceId);
    const before = (await this.leftovers(workspaceId)).filter((l) => l.kind === 'prunable-record').length;
    await git(['worktree', 'prune'], { cwd: ws.rootPath });
    const after = (await this.leftovers(workspaceId)).filter((l) => l.kind === 'prunable-record').length;
    this.deps.repos.audit.append({ workspaceId, sessionId: null, actor: 'user', action: 'worktree.prune', detail: { records: before - after } });
    this.deps.emit(workspaceId);
    return { pruned: Math.max(0, before - after) };
  }

  // ------------------------------------------------------------------ helpers

  private async mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
    const out: R[] = new Array(items.length);
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (next < items.length) {
          const i = next++;
          out[i] = await fn(items[i]!);
        }
      }),
    );
    return out;
  }

  dispose(): void {
    this.disposed = true;
    this.queue.length = 0;
    if (this.current) this.current.cancelled = true;
  }
}

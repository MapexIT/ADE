import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, posix } from 'node:path';
import { type AgentRuntime, type ChildLike, type Command, type LaunchWrapper } from '@ade/acp-client';
import {
  AGENT_LABELS,
  readRemoteReconnect,
  RpcError,
  type AgentStatus,
  type RemoteCheck,
  type RemoteCheckResult,
  type RemoteFolder,
  type RemoteSignInPrompt,
  type RemoteStatus,
  type RemoteTestResult,
  type Workspace,
} from '@ade/contracts';
import { isGitRepo, repoRoot } from '@ade/git';
import {
  ACTION_WORDS,
  AskpassServer,
  controlPath,
  ensureRuntimeDir,
  findSsh,
  formatDestination,
  parseDestination,
  parseSshConfigHosts,
  REMOTE_HOSTS_FOLDER,
  registerRemote,
  remoteFor,
  RemoteTarget,
  sshRuntimeDir,
  sshTransport,
  unregisterRemote,
  type ReconnectOptions,
  type RemoteProcess,
  type SignInPrompt,
  type SshProgram,
  type TransportFactory,
} from '@ade/remote';
import type { EventBus } from './bus.ts';
import { isRemoteAgent, RemoteAgents, type AdapterFile, type RemoteClis, type RemoteLaunch } from './remote-agents.ts';
import type { Repositories } from './repositories.ts';

/**
 * HI-17: remote workspaces over SSH. One `RemoteTarget` per host (one `ssh` connection running ADE's helper), the
 * Add remote workspace checks, the remote folder browser, and what sessions need: the SSH launch wrapper, where
 * worktrees go on the remote machine, and whether an agent is installed there.
 *
 * ADE uses the system OpenSSH client with the user's own `~/.ssh/config`, keys and ssh-agent. It reads only the
 * `Host` names of the config file (never a key). Automatic connections use `BatchMode=yes` and never ask; one the
 * user starts may ask for a password, passphrase, code or host key decision, and ADE shows ssh's own prompt in its
 * sign-in dialog (askpass). The answer goes from the dialog to ssh and is kept nowhere.
 */
export class RemoteService {
  readonly base: string;
  private readonly targets = new Map<string, RemoteTarget>();
  /** Hosts no workspace uses (tested or browsed in the Add dialog): closed once left alone for a while. */
  private readonly idle = new Map<string, NodeJS.Timeout>();
  /** ADE's sign-in channel for ssh (askpass), started on the first connection the user starts. */
  private askpass: AskpassServer | null = null;
  /** Sign-in prompts shown and not answered yet, by id (what was asked, never an answer). */
  private readonly prompts = new Map<string, { target: RemoteTarget; prompt: SignInPrompt }>();
  readonly runtimeDir: string;
  private readonly clis: RemoteAgents;

  constructor(
    private readonly deps: {
      userData: string;
      repos: Repositories;
      bus: EventBus;
      /** Tests only: how to reach a host instead of `ssh` (the helper run directly with a local Node). */
      transport?: (host: string) => TransportFactory;
      /** Tests only: the home folder whose `.ssh/config` lists hosts. */
      homeDir?: string;
      /** How long a host no workspace uses stays connected after Test or Browse (default a minute). */
      unusedIdleMs?: number;
      /** Tests only: a stand-in for the system `ssh` (a script run with a local Node). */
      ssh?: SshProgram;
      /** The executable the askpass program runs with (Electron as Node; Node in tests). */
      execPath?: string;
      /** The adapters ADE puts on a remote machine. */
      adapterFile?: AdapterFile;
    },
  ) {
    this.clis = new RemoteAgents(deps.adapterFile ?? (() => null));
    this.base = join(deps.userData, REMOTE_HOSTS_FOLDER);
    this.runtimeDir = sshRuntimeDir(deps.userData);
    // Every remote workspace's host is known before any Git call on its paths; nothing connects until used.
    for (const ws of deps.repos.workspaces.list()) if (ws.remote) this.target(ws.remote.host);
  }

  /** The system `ssh`: Windows' built-in OpenSSH first (it talks to the Windows ssh-agent service), then PATH. */
  sshPath(): string | null {
    return this.deps.ssh ? this.deps.ssh.command : findSsh();
  }

  private canonical(host: string): string {
    const d = parseDestination(host);
    if (!d) throw new RpcError('bad_host', 'Use an SSH config alias, a host name, user@host, or either with :port.');
    return formatDestination(d);
  }

  /** The connection for a host, created (not connected) on first use. */
  target(host: string): RemoteTarget {
    const key = this.canonical(host);
    let t = this.targets.get(key);
    const timer = this.idle.get(key);
    if (timer) clearTimeout(timer);
    this.idle.delete(key);
    if (t) return t;
    const transport = this.deps.transport?.(key) ?? this.sshTransportFor(key);
    const target = new RemoteTarget({
      destination: key,
      base: this.base,
      transport,
      reconnect: () => this.reconnectOptions(),
      askpass: this.deps.transport ? null : this.askpassServer(),
    });
    t = target;
    t.on('state', () => this.deps.bus.emit('remote.status', this.statusOf(target)));
    t.on('prompt', (prompt: SignInPrompt) => {
      this.prompts.set(prompt.id, { target, prompt });
      this.deps.bus.emit('remote.prompt', prompt);
    });
    t.on('prompt-closed', (id: string) => {
      if (this.prompts.delete(id)) this.deps.bus.emit('remote.promptClosed', { id });
    });
    registerRemote(t);
    this.targets.set(key, t);
    return t;
  }

  private askpassServer(): AskpassServer {
    this.askpass ??= new AskpassServer({ dir: this.runtimeDir, programDir: join(this.deps.userData, 'ssh-runtime'), execPath: this.deps.execPath ?? process.execPath });
    return this.askpass;
  }

  private sshTransportFor(host: string): TransportFactory {
    const destination = parseDestination(host)!;
    return (ctx) => {
      const ssh = this.deps.ssh ?? this.sshPath();
      if (!ssh) throw new Error('The OpenSSH client (ssh) was not found on this computer.');
      const control = controlPath(this.runtimeDir);
      if (control) ensureRuntimeDir(this.runtimeDir);
      return sshTransport(ssh, destination, { control })(ctx);
    };
  }

  /** The sign-in prompts waiting for the user (a window that opens late shows them too). */
  signInPrompts(): RemoteSignInPrompt[] {
    return [...this.prompts.values()].map((p) => p.prompt);
  }

  /**
   * The user's answer to a sign-in prompt, straight to ssh; null is Cancel. Nothing keeps it: not this service, not
   * the event log, the audit log or a setting.
   */
  answer(id: string, answer: string | null): { ok: boolean } {
    const open = this.prompts.get(id);
    if (!open) return { ok: false };
    return { ok: open.target.answer(id, answer) };
  }

  /** Settings: the longest wait between attempts and whether ADE retries at all, read at every step. */
  private reconnectOptions(): ReconnectOptions {
    const r = readRemoteReconnect(this.deps.repos.settings.raw('remote.maxBackoffSeconds'), this.deps.repos.settings.raw('remote.autoReconnect'));
    return { maxBackoffMs: r.maxBackoffSeconds * 1000, autoReconnect: r.autoReconnect };
  }

  /** The reconnect settings changed: every host applies them now (a longer wait is shortened). */
  settingsChanged(): void {
    for (const t of this.targets.values()) t.settingsChanged();
  }

  forWorkspace(ws: Workspace): RemoteTarget | null {
    return ws.remote ? this.target(ws.remote.host) : null;
  }

  statusOf(t: RemoteTarget): RemoteStatus {
    const s = t.state;
    return {
      host: t.destination,
      kind: s.kind,
      words: t.words,
      action: s.kind === 'failed' ? s.action : null,
      retryAt: t.retryAt,
      attempt: s.kind === 'connecting' || s.kind === 'waiting' ? s.attempt : null,
      reason: s.kind === 'waiting' ? s.reason : null,
      wasConnected: s.kind === 'waiting' ? s.wasConnected : false,
      latencyMs: t.latencyMs,
    };
  }

  /** The connection state of every host a workspace uses. */
  status(): RemoteStatus[] {
    const used = new Set(this.deps.repos.workspaces.list().flatMap((w) => (w.remote ? [this.canonical(w.remote.host)] : [])));
    return [...this.targets.values()].filter((t) => used.has(t.destination)).map((t) => this.statusOf(t));
  }

  async retry(host: string): Promise<RemoteStatus> {
    const t = this.target(host);
    await t.retry().catch(() => undefined);
    return this.statusOf(t);
  }

  /** Connect (the connection controls): connects now; also ends "disconnected by you". */
  connect(host: string): RemoteStatus {
    const t = this.target(host);
    t.connect();
    return this.statusOf(t);
  }

  /** Disconnect: ends the connection and the remote processes on it; no automatic reconnect until Connect. */
  disconnect(host: string): RemoteStatus {
    const t = this.target(host);
    t.disconnect();
    return this.statusOf(t);
  }

  /** Reconnect now: skips the wait, or drops an open connection and opens it again. */
  reconnect(host: string): RemoteStatus {
    const t = this.target(host);
    t.reconnect();
    return this.statusOf(t);
  }

  /** Check connection: a real round trip and its latency, without changing the state. */
  async check(host: string): Promise<RemoteCheckResult> {
    const t = this.target(host);
    const r = await t.check();
    return { host: t.destination, ...r, at: Date.now() };
  }

  /** Host names from `~/.ssh/config` (its `Host` lines only, wildcards left out). */
  hosts(): { hosts: string[]; sshFound: boolean } {
    let text = '';
    try {
      text = readFileSync(join(this.deps.homeDir ?? homedir(), '.ssh', 'config'), 'utf8');
    } catch {
      // no config: the user types a host
    }
    return { hosts: parseSshConfigHosts(text), sshFound: !!this.deps.transport || this.sshPath() !== null };
  }

  /**
   * The stand-in of the remote machine's `/`: a terminal there runs `ssh` interactively (the pty process does it).
   * On Linux it shares the signed-in connection; otherwise ssh asks in the terminal itself.
   */
  terminalFolder(host: string): { cwd: string } {
    return { cwd: this.target(host).root };
  }

  /** `~`, `~/x` and relative paths start at the remote home folder. */
  private expand(t: RemoteTarget, path: string | null): string {
    const home = t.info!.home;
    const p = (path ?? '~').trim();
    if (p === '~') return home;
    if (p.startsWith('~/')) return posix.join(home, p.slice(2));
    if (p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p)) return p;
    return posix.join(home, p);
  }

  /** "Test connection": every check in words, stopping where the next one cannot run. */
  async test(host: string, path: string | null, forNew = false): Promise<RemoteTestResult> {
    try {
      return await this.testNow(host, path, forNew);
    } finally {
      if (parseDestination(host)) {
        const t = this.targets.get(this.canonical(host));
        if (t) this.releaseLater(t);
      }
    }
  }

  private async testNow(host: string, path: string | null, forNew: boolean): Promise<RemoteTestResult> {
    const checks: RemoteCheck[] = [];
    const done = (ok: boolean, resolvedPath: string | null = null, action: RemoteTestResult['action'] = null): RemoteTestResult => ({ checks, ok, resolvedPath, action });
    if (!parseDestination(host)) {
      checks.push({ id: 'connection', label: 'Host', ok: false, detail: 'Use an SSH config alias, a host name, user@host, or either with :port.' });
      return done(false, null, 'check-host');
    }
    if (!this.deps.transport) {
      const ssh = this.sshPath();
      checks.push(
        ssh
          ? { id: 'ssh', label: 'SSH client', ok: true, detail: `OpenSSH found at ${ssh}.` }
          : { id: 'ssh', label: 'SSH client', ok: false, detail: 'The OpenSSH client (ssh) was not found. On Windows, add the "OpenSSH Client" optional feature; on Linux, install openssh-client.' },
      );
      if (!ssh) return done(false);
    }
    const t = this.target(host);
    try {
      await t.retry();
    } catch {
      const s = t.state;
      const action = s.kind === 'failed' ? s.action : null;
      const nodeProblem = action === 'install-node' || action === 'update-node';
      checks.push({ id: 'connection', label: 'Connection', ok: !nodeProblem ? false : true, detail: nodeProblem ? `ssh reached ${t.destination}.` : t.words });
      this.leaveAlone(t);
      if (nodeProblem) checks.push({ id: 'node', label: 'Node.js', ok: false, detail: `${s.kind === 'failed' ? s.reason : ''} ${action ? ACTION_WORDS[action] : ''}`.trim() });
      return done(false, null, action);
    }
    const info = t.info!;
    checks.push({ id: 'connection', label: 'Connection', ok: true, detail: `Connected to ${t.destination} (${info.hostname}, ${info.platform} ${info.arch}).` });
    // Tests: the stand-ins run the helper on this machine, Windows included.
    const windowsRemote = info.platform === 'win32' && !this.deps.transport && !this.deps.ssh;
    checks.push({
      id: 'node',
      label: 'Node.js',
      ok: windowsRemote ? false : true,
      detail: windowsRemote ? `Node.js ${info.node}, but the remote machine runs Windows; this version of ADE works with Linux and macOS remote machines.` : `Node.js ${info.node} runs ADE's helper.`,
    });
    if (windowsRemote) return done(false);
    const home = t.toHost(info.home);
    const gitVersion = await t.exec('git', ['--version'], { cwd: home, timeoutMs: 15_000 }).catch(() => null);
    const gitOk = !!gitVersion && gitVersion.code === 0;
    checks.push({ id: 'git', label: 'Git', ok: gitOk, detail: gitOk ? `${gitVersion.stdout.toString().trim()}.` : `Git was not found on ${t.destination}. Install it there, then test again.` });
    let resolvedPath: string | null = null;
    if (path?.trim()) {
      const remotePath = this.expand(t, path);
      const v = t.toHost(remotePath);
      const st = await t.fs.stat(v).catch(() => null);
      if (!st?.isDirectory()) checks.push({ id: 'folder', label: 'Folder', ok: false, detail: `${remotePath} does not exist on ${t.destination}, or is not a folder.` });
      else if (forNew) {
        resolvedPath = remotePath;
        checks.push({ id: 'folder', label: 'Folder', ok: true, detail: `${remotePath} is there. The new folder goes into it.` });
      } else if (!gitOk) checks.push({ id: 'folder', label: 'Folder', ok: null, detail: `${remotePath} is there. Git is needed to look further.` });
      else if (!(await isGitRepo(v))) {
        resolvedPath = remotePath;
        checks.push({ id: 'folder', label: 'Folder', ok: true, detail: `${remotePath} is not a Git repository yet. ADE asks you before it makes it one.` });
      }
      else {
        resolvedPath = t.toRemote(await repoRoot(v));
        checks.push({ id: 'folder', label: 'Folder', ok: true, detail: `${resolvedPath} is a Git repository.` });
      }
    } else checks.push({ id: 'folder', label: 'Folder', ok: null, detail: 'Choose a folder to check it.' });
    const agents = Object.values(await this.clis.find(t, true).catch(() => ({}) as Partial<RemoteClis>));
    const have = agents.filter((a) => !a.problem);
    const missing = agents.filter((a) => a.problem);
    checks.push({
      id: 'agents',
      label: 'Agents',
      ok: have.length > 0,
      detail: [
        have.length ? `Installed on ${t.destination}: ${have.map((a) => `${AGENT_LABELS[a.id]} (${a.path})`).join(', ')}.` : `No agent ADE can start was found on ${t.destination}.`,
        ...missing.map((a) => a.problem),
      ].join(' '),
    });
    const folderOk = checks.find((c) => c.id === 'folder')?.ok;
    return done(gitOk && folderOk === true, resolvedPath, null);
  }

  /** A workspace on the user's list is on this host (a removed one has no running session: removal refuses those). */
  private used(destination: string): boolean {
    return this.deps.repos.workspaces.shown().some((w) => w.remote && this.canonical(w.remote.host) === destination);
  }

  /**
   * Hunt 7: closes, unregisters and forgets the connection of a host no workspace uses: after the last workspace on it
   * is removed, or a while after Test or Browse of a host that was never added. Otherwise its ssh process and the
   * helper on the other machine would run until ADE quits.
   */
  private drop(t: RemoteTarget): void {
    const timer = this.idle.get(t.destination);
    if (timer) clearTimeout(timer);
    this.idle.delete(t.destination);
    if (this.used(t.destination) || this.targets.get(t.destination) !== t) return;
    this.targets.delete(t.destination);
    unregisterRemote(t);
    t.removeAllListeners('state');
    void t.close().catch(() => undefined);
  }

  /** Every host no workspace uses any more (called when a workspace is removed). */
  forgetUnused(): void {
    for (const t of [...this.targets.values()]) if (!this.used(t.destination)) this.drop(t);
  }

  /** Test and Browse of a host not added: kept for the next click in the dialog, then closed. */
  private releaseLater(t: RemoteTarget): void {
    if (this.used(t.destination) || this.targets.get(t.destination) !== t) return;
    const old = this.idle.get(t.destination);
    if (old) clearTimeout(old);
    const timer = setTimeout(() => this.drop(t), this.deps.unusedIdleMs ?? 60_000);
    timer.unref();
    this.idle.set(t.destination, timer);
  }

  /** A host no workspace uses that did not answer is not tried again and again behind the dialog. */
  private leaveAlone(t: RemoteTarget): void {
    const used = this.deps.repos.workspaces.list().some((w) => w.remote && this.canonical(w.remote.host) === t.destination);
    if (!used && t.state.kind === 'waiting') t.disconnect();
  }

  /** ST-13: connects, runs `work` on a folder there (its stand-in path), and lets an unused host go again. */
  async at<T>(host: string, path: string, work: (t: RemoteTarget, at: string) => Promise<T>): Promise<T> {
    const t = this.target(host);
    try {
      await t.retry().catch((err: Error) => {
        this.leaveAlone(t);
        throw new RpcError('remote_unreachable', err.message);
      });
      return await work(t, t.toHost(this.expand(t, path)));
    } finally {
      this.releaseLater(t);
    }
  }

  /** The remote folder browser: sub-folders of `path` (the home folder when null), hidden ones left out. */
  async browse(host: string, path: string | null): Promise<RemoteFolder> {
    const t = this.target(host);
    try {
      return await this.browseNow(t, path);
    } finally {
      this.releaseLater(t);
    }
  }

  private async browseNow(t: RemoteTarget, path: string | null): Promise<RemoteFolder> {
    await t.retry().catch((err: Error) => {
      this.leaveAlone(t);
      throw new RpcError('remote_unreachable', err.message);
    });
    const remotePath = this.expand(t, path);
    const v = t.toHost(remotePath);
    const entries = await t.fs.readdirTypes(v).catch((err: Error & { code?: string }) => {
      throw new RpcError('not_found', err.code === 'ENOENT' ? `${remotePath} does not exist on ${t.destination}.` : `${remotePath} cannot be read: ${err.message}`);
    });
    const dirs = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name).sort((a, b) => a.localeCompare(b));
    const isRepo = !!(await t.fs.stat(join(v, '.git')).catch(() => null));
    const parent = remotePath === '/' || /^[A-Za-z]:\/?$/.test(remotePath) ? null : posix.dirname(remotePath.replace(/\\/g, '/'));
    return { path: remotePath, parent, isRepo, folders: dirs.slice(0, 500).map((name) => ({ name, path: posix.join(remotePath.replace(/\\/g, '/'), name) })), truncated: dirs.length > 500 };
  }

  /** Adds (or reopens) a remote workspace: the folder must be a Git repository on the remote machine. */
  async open(host: string, path: string): Promise<Workspace> {
    const t = this.target(host);
    await t.retry().catch((err: Error) => {
      this.leaveAlone(t);
      throw new RpcError('remote_unreachable', err.message);
    });
    const v = t.toHost(this.expand(t, path));
    if (!(await isGitRepo(v))) throw new RpcError('not_a_repo', 'ADE works on Git repositories. Choose a folder on the remote machine that contains one.');
    const root = await repoRoot(v);
    const remoteRoot = t.toRemote(root);
    const ws = this.deps.repos.workspaces.upsert(root, posix.basename(remoteRoot.replace(/\\/g, '/')) || t.destination, { host: t.destination, path: remoteRoot });
    this.deps.repos.settings.set('lastWorkspaceId', ws.id);
    return ws;
  }

  // ------------------------------------------------------------------------------------------- sessions

  /** Where a session's worktree goes: `~/.ade-remote/worktrees/<workspace>/` on the remote machine. */
  async worktreesDir(ws: Workspace, folder: string): Promise<string> {
    const t = this.forWorkspace(ws)!;
    return join(await t.home(), '.ade-remote', 'worktrees', folder);
  }

  /** Resolves once connected; rejects in words when the user disconnected the host or it needs them. */
  ready(ws: Workspace): Promise<void> {
    return this.forWorkspace(ws)!.ready();
  }

  /** The platform of a remote workspace's machine, once connected; ADE works with Linux and macOS ones only. */
  platform(ws: Workspace): NodeJS.Platform {
    return (this.forWorkspace(ws)?.info?.platform as NodeJS.Platform | undefined) ?? 'linux';
  }

  /** Paths there and back, for a caller that starts nothing. */
  paths(ws: Workspace): LaunchWrapper {
    return new SshWrapper(this.forWorkspace(ws)!);
  }

  async wrapper(ws: Workspace, runtime: AgentRuntime): Promise<LaunchWrapper> {
    const t = this.forWorkspace(ws)!;
    return new SshWrapper(t, isRemoteAgent(runtime.id) ? await this.clis.launch(t, runtime.id) : null);
  }

  /** The agents on the workspace's machine, for the pickers and the CLIs page. */
  async agents(ws: Workspace, runtimes: readonly AgentRuntime[], refresh: boolean): Promise<AgentStatus[]> {
    const t = this.forWorkspace(ws)!;
    const wrapper = this.paths(ws);
    return this.clis.status(t, runtimes.map((r) => ({ id: r.id, runsThere: !!foreignCommand(r, wrapper), fullAccessWithoutSandbox: r.fullAccessWithoutSandbox })), refresh);
  }

  /** Refuses, in words, an agent that cannot start on the workspace's machine. */
  async checkAgent(ws: Workspace, runtime: AgentRuntime): Promise<void> {
    const t = this.forWorkspace(ws)!;
    const cmd = foreignCommand(runtime, this.paths(ws));
    if (!cmd) throw new RpcError('agent_unavailable', `${AGENT_LABELS[runtime.id]} cannot run on a remote machine.`);
    const unreachable = (err: Error) => {
      throw new RpcError('remote_unreachable', err.message);
    };
    if (isRemoteAgent(runtime.id)) {
      const found = (await this.clis.find(t).catch(unreachable))[runtime.id];
      if (found.problem) throw new RpcError('agent_unavailable', found.problem);
    } else if (!(await t.which([cmd.command]).catch(unreachable))[cmd.command]) {
      throw new RpcError('agent_unavailable', `${AGENT_LABELS[runtime.id]} is not installed on ${t.destination}: ${cmd.command} was not found there.`);
    }
  }

  /** A setup command (CN-02) in a remote worktree. */
  async exec(cwd: string, argv: string[], timeoutMs: number): Promise<{ code: number | null; output: string }> {
    const t = remoteFor(cwd);
    if (!t) throw new Error('Not a remote path');
    const r = await t.exec(argv[0]!, argv.slice(1), { cwd, timeoutMs });
    const output = `${r.stdout.toString('utf8')}${r.stderr.toString('utf8')}${r.error ? `\n${r.error.message}` : ''}`.slice(-4000);
    return { code: r.error ? (r.error.code === 'ENOENT' ? 127 : null) : r.code, output };
  }

  async dispose(): Promise<void> {
    for (const timer of this.idle.values()) clearTimeout(timer);
    this.idle.clear();
    await Promise.all(
      [...this.targets.values()].map(async (t) => {
        unregisterRemote(t);
        await t.close().catch(() => undefined);
      }),
    );
    this.targets.clear();
    this.askpass?.close();
    this.askpass = null;
  }
}

const foreignCommand = (runtime: AgentRuntime, wrapper: LaunchWrapper): Command | null =>
  (runtime as AgentRuntime & { foreignCommand?(w: LaunchWrapper): Command | null }).foreignCommand?.(wrapper) ?? null;

/**
 * Variables that cross to the remote machine. The remote side keeps its own PATH, HOME and sign-ins; nothing that
 * looks like a credential is sent (rule 2: the agent signs in in its own flow on that machine).
 */
const REMOTE_PASS = /^(ADE_|CLAUDE_CODE_|CODEX_|OPENCODE_|GEMINI_|INITIAL_AGENT_MODE$|CI$|FORCE_COLOR$|NO_COLOR$)/;
/** They name files of this computer: one that crossed would send the agent to a path that is not there. */
const LOCAL_PLACE = /^(?!ADE_).*_(PATH|HOME|DIR|EXECUTABLE)$/;
const SECRET_NAME = /(KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH)/i;

export function remoteEnv(env: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => typeof e[1] === 'string' && REMOTE_PASS.test(e[0]) && !SECRET_NAME.test(e[0]) && !LOCAL_PLACE.test(e[0])));
}

/**
 * HI-17: runs the agent and the commands it asks for on the remote machine, through the host's connection. The
 * agent sees remote paths; ADE keeps stand-in paths. Like WSL (CN-07) the agent is the one installed there.
 */
export class SshWrapper implements LaunchWrapper {
  readonly kind = 'ssh' as const;
  readonly foreign = true;
  constructor(
    private readonly target: RemoteTarget,
    private readonly agent: RemoteLaunch | null = null,
  ) {}

  toAgentPath(hostPath: string): string {
    return this.target.owns(hostPath) ? this.target.toRemote(hostPath) : hostPath;
  }

  toHostPath(agentPath: string): string {
    return agentPath.startsWith('/') || /^[A-Za-z]:[\\/]/.test(agentPath) ? this.target.toHost(agentPath) : agentPath;
  }

  wrap(cmd: { command: string; args: string[] }, opts: { cwd: string; env: Record<string, string> }) {
    return { cmd, cwd: opts.cwd, env: remoteEnv(opts.env) };
  }

  spawn(cmd: { command: string; args: string[] }, opts: { cwd: string; env: Record<string, string>; stdin: boolean }): ChildLike {
    // The agent itself; the commands it asks ADE to run come through here too.
    const own = this.agent?.replaces === cmd.command ? this.agent : null;
    return this.target.spawn(own?.command ?? cmd.command, [...(own?.args ?? []), ...cmd.args], { cwd: opts.cwd, env: { ...remoteEnv(opts.env), ...own?.env }, stdin: opts.stdin });
  }

  killTree(child: ChildLike): Promise<void> {
    return this.target.killTree(child as unknown as RemoteProcess);
  }
}

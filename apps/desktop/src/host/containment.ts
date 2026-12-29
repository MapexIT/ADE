import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import type { LaunchWrapper } from '@ade/acp-client';
import { readSetting, type AgentId, type ContainmentStatus, type Session } from '@ade/contracts';
import { gitCommonDir } from '@ade/git';
import { nodeMajor } from '@ade/remote';
import { adapterFileName, isRemoteAgent, REMOTE_CLIS, type AdapterFile, type RemoteLaunch } from './remote-agents.ts';

/**
 * CN-07: the host sandbox. On Linux every agent process runs inside bubblewrap; on Windows a session can run
 * inside WSL2, again inside bubblewrap there. What it enforces (verified by `probe*` before any session is
 * labelled sandboxed): the whole file system is read-only except the worktree, the repository's Git folder,
 * a private /tmp and the agent's own state folders. Reads and the network are not limited.
 */

/** Where agents keep their own state (sign-in, history, caches), relative to the home folder. ADE never reads them. */
export const AGENT_STATE_DIRS = [
  '.claude',
  '.claude.json',
  '.codex',
  '.agents',
  '.config/opencode',
  '.local/share/opencode',
  '.local/state/opencode',
  '.gemini',
  '.cache',
  '.npm',
];

/** Environment passed into WSL. GH_ and GIT_CONFIG_ are only there when ADE set them for the Sentinel (CO-17). Everything else (PATH, HOME, Windows variables) stays on the Windows side. */
const WSL_PASS = /^(ADE_|ANTHROPIC_|OPENAI_|CLAUDE_|CODEX_|OPENCODE_|GEMINI_|GOOGLE_|GH_|GIT_CONFIG_)/;

export interface BubblewrapOptions {
  /** Paths the process may write to, bound read-write at the same place. Missing paths are skipped. */
  writable: string[];
  /** Host folder that becomes the private /tmp. */
  tmp: string;
  cwd: string;
  /** Paths bound read-only again after the private /tmp, so ADE's own files under /tmp stay visible. */
  readonly?: string[];
}

/**
 * The app's own folders that live under /tmp and would vanish behind the private /tmp: an AppImage runs from
 * a FUSE mount at /tmp/.mount_* (or an extraction under /tmp), and the agent runs on ADE's bundled runtime.
 * Pure: the caller passes the environment.
 */
export function appPathsUnderTmp(execPath: string, appDir: string | undefined): string[] {
  const underTmp = (p: string) => p === '/tmp' || p.startsWith('/tmp/');
  return [...new Set([appDir, dirname(execPath)].filter((p): p is string => !!p && underTmp(p) && p !== '/tmp'))];
}

/** The bubblewrap arguments, ending with `--`; the command and its arguments follow. Pure. */
export function bubblewrapArgs(opts: BubblewrapOptions): string[] {
  return [
    '--ro-bind', '/', '/',
    '--dev', '/dev',
    '--proc', '/proc',
    '--bind', opts.tmp, '/tmp',
    ...(opts.readonly ?? []).flatMap((p) => ['--ro-bind-try', p, p]),
    ...opts.writable.flatMap((p) => ['--bind-try', p, p]),
    '--setenv', 'TMPDIR', '/tmp',
    '--unshare-pid',
    '--unshare-ipc',
    '--unshare-uts',
    '--die-with-parent',
    '--new-session',
    '--chdir', opts.cwd,
    '--',
  ];
}

const DRIVE = /^([A-Za-z]):[\\/]?(.*)$/;
const WSL_UNC = /^\\\\wsl(?:\.localhost|\$)\\[^\\]+(\\.*)?$/i;

export const isWindowsAbsolute = (p: string) => DRIVE.test(p) || p.startsWith('\\\\');

/** `C:\Users\me` -> `/mnt/c/Users/me`; `\\wsl.localhost\Ubuntu\home\me` -> `/home/me`. Pure. */
export function windowsToWslPath(p: string, mountRoot = '/mnt/'): string {
  const unc = WSL_UNC.exec(p);
  if (unc) return (unc[1] ?? '\\').replace(/\\/g, '/');
  const drive = DRIVE.exec(p);
  if (drive) return posix.join(mountRoot, drive[1]!.toLowerCase(), drive[2]!.replace(/\\/g, '/'));
  return p.replace(/\\/g, '/');
}

/** The reverse of `windowsToWslPath`. Linux paths outside the mounts go through `\\wsl.localhost`. Pure. */
export function wslToWindowsPath(p: string, distro: string, mountRoot = '/mnt/'): string {
  if (!p.startsWith('/')) return p;
  const root = mountRoot.endsWith('/') ? mountRoot : `${mountRoot}/`;
  const m = new RegExp(`^${root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([a-z])(?:/(.*))?$`).exec(p);
  if (m) return `${m[1]!.toUpperCase()}:\\${(m[2] ?? '').replace(/\//g, '\\')}`;
  return `\\\\wsl.localhost\\${distro}${p.replace(/\//g, '\\')}`;
}

export class BubblewrapWrapper implements LaunchWrapper {
  readonly kind = 'bubblewrap' as const;
  readonly foreign = false;

  constructor(private readonly opts: { bwrap: string; writable: string[]; tmp: string; readonly?: string[] }) {}

  toAgentPath(p: string) {
    return p;
  }

  toHostPath(p: string) {
    return p;
  }

  wrap(cmd: { command: string; args: string[] }, { cwd, env }: { cwd: string; env: Record<string, string> }): ReturnType<LaunchWrapper['wrap']> {
    const args = bubblewrapArgs({ writable: this.opts.writable, tmp: this.opts.tmp, cwd, readonly: this.opts.readonly ?? [] });
    return { cmd: { command: this.opts.bwrap, args: [...args, cmd.command, ...cmd.args] }, cwd, env };
  }
}

export class WslWrapper implements LaunchWrapper {
  readonly kind = 'wsl' as const;
  readonly foreign = true;

  /** `path`: the PATH of the user's own shell there. `agent`: what runs in place of an adapter not installed there. */
  constructor(private readonly opts: { distro: string; writable: string[]; tmp: string; mountRoot?: string; path?: string | null; agent?: RemoteLaunch | null }) {}

  toAgentPath(p: string) {
    return windowsToWslPath(p, this.opts.mountRoot);
  }

  toHostPath(p: string) {
    return wslToWindowsPath(p, this.opts.distro, this.opts.mountRoot);
  }

  wrap(cmd: { command: string; args: string[] }, { cwd, env }: { cwd: string; env: Record<string, string> }): ReturnType<LaunchWrapper['wrap']> {
    const agentCwd = this.toAgentPath(cwd);
    // WSLENV names the variables that cross into Linux. Path values are translated here because the `/p`
    // flag did not translate them reliably (see docs/DECISIONS.md).
    const passed = Object.entries(env).filter(([k]) => WSL_PASS.test(k));
    const own = this.opts.agent?.replaces === cmd.command ? this.opts.agent : null;
    const translated = { ...Object.fromEntries(passed.map(([k, v]) => [k, isWindowsAbsolute(v) ? this.toAgentPath(v) : v])), ...own?.env };
    const sandbox = bubblewrapArgs({ writable: this.opts.writable.map((p) => this.toAgentPath(p)), tmp: this.toAgentPath(this.opts.tmp), cwd: agentCwd });
    const args = [
      '-d', this.opts.distro,
      '--cd', agentCwd,
      '--exec', 'bwrap',
      ...(this.opts.path ? ['--setenv', 'PATH', this.opts.path] : []),
      ...sandbox,
      own?.command ?? cmd.command,
      ...(own?.args ?? []),
      ...cmd.args,
    ];
    return { cmd: { command: 'wsl.exe', args }, cwd, env: { ...env, ...translated, WSLENV: Object.keys(translated).join(':') } };
  }
}

// ------------------------------------------------------------------ probes

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  /** Set when the program could not be started at all (for example ENOENT). */
  spawnError: string | null;
}
export type Exec = (command: string, args: string[], timeoutMs?: number) => Promise<ExecResult>;

/** `wsl.exe` writes UTF-16LE on Windows; everything else writes UTF-8. */
const decode = (buf: Buffer) => (buf.length > 1 && buf[1] === 0 ? buf.toString('utf16le') : buf.toString('utf8')).replace(/\0/g, '');

export const execRunner: Exec = (command, args, timeoutMs = 30_000) =>
  new Promise((done) => {
    execFile(command, args, { encoding: 'buffer', timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      const e = err as (NodeJS.ErrnoException & { code?: unknown }) | null;
      const spawnError = e && typeof e.code === 'string' ? e.code : null;
      const code = e ? (typeof e.code === 'number' ? e.code : spawnError ? null : 1) : 0;
      done({ code, stdout: decode(stdout), stderr: decode(stderr), spawnError });
    });
  });

export interface ProbeResult {
  ok: boolean;
  reason: string | null;
}

const firstLine = (s: string) => s.split(/\r?\n/).find((l) => l.trim())?.trim() ?? '';

/**
 * Proves bubblewrap enforces what ADE claims before any session is labelled sandboxed: a write inside the
 * writable folder must succeed and a write to the home folder must fail.
 */
export async function probeBubblewrap(exec: Exec, workDir: string, home: string, bwrap = 'bwrap'): Promise<ProbeResult> {
  const allowed = join(workDir, `allowed-${randomUUID().slice(0, 8)}`);
  const tmp = join(workDir, 'tmp');
  mkdirSync(allowed, { recursive: true });
  mkdirSync(tmp, { recursive: true });
  const denied = join(home, `.ade-sandbox-probe-${randomUUID().slice(0, 8)}`);
  try {
    const res = await exec(bwrap, [
      ...bubblewrapArgs({ writable: [allowed], tmp, cwd: allowed }),
      '/bin/sh', '-c', 'touch ./ok; touch "$1" 2>/dev/null; exit 0', 'sh', denied,
    ]);
    if (res.spawnError === 'ENOENT') return { ok: false, reason: 'bubblewrap (bwrap) is not installed.' };
    if (existsSync(denied)) {
      await rm(denied, { force: true });
      return { ok: false, reason: 'bubblewrap ran but did not stop a write outside the worktree.' };
    }
    if (res.code !== 0) return { ok: false, reason: `bubblewrap could not start: ${firstLine(res.stderr) || `exit ${res.code}`}` };
    if (!existsSync(join(allowed, 'ok'))) return { ok: false, reason: 'bubblewrap started but the worktree was not writable.' };
    return { ok: true, reason: null };
  } finally {
    await rm(allowed, { recursive: true, force: true });
  }
}

export interface WslDistro {
  name: string;
  isDefault: boolean;
  version: number;
}

/** Parses `wsl.exe -l -v`. Docker Desktop's internal distributions are left out. Pure. */
export function parseWslList(text: string): WslDistro[] {
  return text
    .split(/\r?\n/)
    .slice(1)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const isDefault = line.startsWith('*');
      const parts = line.replace(/^\*/, '').trim().split(/\s+/);
      return { name: parts[0] ?? '', isDefault, version: Number(parts.at(-1)) };
    })
    .filter((d) => d.name && !d.name.startsWith('docker-desktop'));
}

const WSL_PROBE_SCRIPT = [
  'command -v bwrap >/dev/null 2>&1 || { echo "nobwrap"; exit 4; }',
  'd="$HOME/.ade-sandbox-probe-$$"',
  `bwrap "$@" /bin/sh -c 'touch ./ok; touch "$1" 2>/dev/null; exit 0' sh "$d" || { echo "bwrapfailed"; exit 6; }`,
  'if [ -e "$d" ]; then rm -f "$d"; echo "leaked"; exit 5; fi',
  'echo "home=$HOME"',
  // In a session of its own (`setsid`): WSL gives this a terminal, and an interactive shell stops when it cannot have it.
  // `wsl --exec` reads no profile: the user's own shell says its PATH, and the usual install folders follow. Windows'
  // folders (/mnt) are left out, as its CLIs cannot run in the sandbox here.
  's="${SHELL:-$(getent passwd "$(id -un)" | cut -d: -f7)}"',
  'p=$(setsid -w timeout -k 1 5 "${s:-/bin/sh}" -ilc "echo ADE_PATH; printenv PATH" </dev/null 2>/dev/null | sed -n "/^ADE_PATH$/{n;p;}" | tail -n 1)',
  'p="$p:$PATH:$HOME/.local/bin:$HOME/bin:$HOME/.npm-global/bin:$HOME/.opencode/bin:$HOME/.bun/bin:$HOME/.volta/bin:/usr/local/bin:/home/linuxbrew/.linuxbrew/bin"',
  'for d in "$HOME"/.nvm/versions/node/*/bin; do [ -d "$d" ] && p="$p:$d"; done',
  'PATH=$(printf %s "$p" | tr ":" "\\n" | grep "^/" | grep -v "^/mnt/" | awk "!seen[\\$0]++" | paste -sd: -)',
  'echo "path=$PATH"',
  'for c in claude claude-agent-acp codex codex-acp opencode gemini node; do f=$(command -v "$c" 2>/dev/null) && echo "has=$c=$f"; done',
  'echo "node=$(node --version 2>/dev/null)"',
  'exit 0',
].join('\n');

export interface WslProbe extends ProbeResult {
  distro: string | null;
  home: string | null;
  /** The PATH of the user's shell there, without Windows' folders. */
  path: string | null;
  /** Where each program ADE looks for is, by name. */
  commands: Record<string, string>;
  /** Node.js there (`v22.1.0`), or null. */
  node: string | null;
}

/** Same proof as `probeBubblewrap`, run inside a WSL2 distribution, plus which agent adapters it has. */
export async function probeWsl(exec: Exec, workDir: string, preferred: string | null): Promise<WslProbe> {
  const none = (reason: string, distro: string | null = null): WslProbe => ({ ok: false, reason, distro, home: null, path: null, commands: {}, node: null });
  const list = await exec('wsl.exe', ['-l', '-v'], 15_000);
  if (list.spawnError) return none('WSL is not installed.');
  const distros = parseWslList(list.stdout).filter((d) => d.version === 2);
  const distro = distros.find((d) => d.name === preferred) ?? distros.find((d) => d.isDefault) ?? distros[0];
  if (!distro) return none('No WSL2 distribution is installed.');
  const allowed = join(workDir, `allowed-${randomUUID().slice(0, 8)}`);
  const tmp = join(workDir, 'tmp');
  mkdirSync(allowed, { recursive: true });
  mkdirSync(tmp, { recursive: true });
  try {
    const args = bubblewrapArgs({ writable: [windowsToWslPath(allowed)], tmp: windowsToWslPath(tmp), cwd: windowsToWslPath(allowed) });
    const res = await exec('wsl.exe', ['-d', distro.name, '--exec', 'sh', '-c', WSL_PROBE_SCRIPT, 'sh', ...args], 60_000);
    const out = res.stdout;
    if (out.includes('nobwrap')) return none(`bubblewrap is not installed in ${distro.name} (sudo apt install bubblewrap).`, distro.name);
    if (out.includes('leaked')) return none(`bubblewrap in ${distro.name} did not stop a write outside the worktree.`, distro.name);
    if (res.code !== 0) return none(`bubblewrap could not start in ${distro.name}: ${firstLine(res.stderr) || firstLine(out) || `exit ${res.code}`}`, distro.name);
    if (!existsSync(join(allowed, 'ok'))) return none(`The worktree was not writable from ${distro.name}.`, distro.name);
    const home = /^home=(.+)$/m.exec(out)?.[1]?.trim() ?? null;
    const commands = Object.fromEntries([...out.matchAll(/^has=([^=]+)=(.+)$/gm)].map((m) => [m[1]!, m[2]!.trim()]));
    return { ok: true, reason: null, distro: distro.name, home, path: /^path=(.+)$/m.exec(out)?.[1]?.trim() ?? null, commands, node: /^node=(v.+)$/m.exec(out)?.[1]?.trim() ?? null };
  } finally {
    await rm(allowed, { recursive: true, force: true });
  }
}

// ------------------------------------------------------------------ service

/** ADE's own adapters, for a distribution that has only the CLI, and the folder (on this computer) they are kept in. */
export interface WslAdapters {
  file: AdapterFile;
  dir: string;
}

/** Whether an agent can start in the distribution: its own command there, or its CLI with an adapter ADE brings. Pure. */
export function runsInWsl(id: AgentId, probe: Pick<WslProbe, 'commands' | 'node'>, hasAdapter: (id: AgentId) => boolean): boolean {
  if (!isRemoteAgent(id)) return id === 'fake' && !!probe.commands.node;
  const { cli, adapter } = REMOTE_CLIS[id];
  if (!adapter) return !!probe.commands[cli];
  if (probe.commands[adapter.command]) return true;
  return !!probe.commands[cli] && !!probe.node && (nodeMajor(probe.node) ?? 0) >= (adapter.minNode ?? 0) && hasAdapter(id);
}

export interface SettingsReader {
  get<T>(key: string, fallback: T): T;
}

/**
 * Detects the host sandbox once (and again on request) and builds a `LaunchWrapper` per session (Factory).
 * Never optimistic: when the probe has not passed, nothing is labelled sandboxed.
 */
export class ContainmentService {
  private cached: Promise<ContainmentStatus> | null = null;
  private wsl: WslProbe | null = null;

  constructor(
    private readonly settings: SettingsReader,
    private readonly dirs: { probe: string; tmp: string },
    private readonly agentIds: () => AgentId[],
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly exec: Exec = execRunner,
    private readonly home: string = homedir(),
    private readonly adapters: WslAdapters | null = null,
  ) {}

  get mayDefaultOn(): boolean {
    return this.platform === 'linux';
  }

  status(refresh = false): Promise<ContainmentStatus> {
    if (!this.cached || refresh) this.cached = this.detect();
    return this.cached;
  }

  private async detect(): Promise<ContainmentStatus> {
    const base = { distro: null, agents: [] as AgentId[] };
    if (this.platform === 'linux') {
      const probe = await probeBubblewrap(this.exec, this.dirs.probe, this.home);
      return {
        ...base,
        kind: 'bubblewrap',
        available: probe.ok,
        reason: probe.reason,
        defaultOn: probe.ok && readSetting('sandbox.byDefault', this.settings.get<unknown>('sandbox.byDefault', true), true),
        agents: probe.ok ? this.agentIds() : [],
      };
    }
    if (this.platform === 'win32') {
      const probe = await probeWsl(this.exec, this.dirs.probe, this.settings.get<string | null>('sandbox.wslDistro', null));
      this.wsl = probe;
      const agents = this.agentIds().filter((id) => runsInWsl(id, probe, (a) => isRemoteAgent(a) && !!this.adapters?.file(REMOTE_CLIS[a].adapter!.pkg)));
      return { kind: 'wsl', available: probe.ok, reason: probe.reason, distro: probe.distro, defaultOn: false, agents };
    }
    return { ...base, kind: 'none', available: false, reason: 'The host sandbox is not available on this platform yet.', defaultOn: false };
  }

  /** A wrapper for a contained session, or null when the session is not contained. Throws when it no longer can be. */
  async wrapperFor(session: Session, repoRoot: string, extraWritable: string[] = []): Promise<LaunchWrapper | null> {
    if (session.containment === 'none') return null;
    const status = await this.status();
    if (!status.available || status.kind !== session.containment) {
      throw new Error(`The host sandbox is not available any more (${status.reason ?? 'unknown reason'}); the session will not start without it.`);
    }
    const tmp = join(this.dirs.tmp, session.id);
    mkdirSync(tmp, { recursive: true });
    const worktree = session.worktreePath!;
    const git = await gitCommonDir(repoRoot);
    if (session.containment === 'bubblewrap') {
      const writable = [worktree, git, ...extraWritable, ...AGENT_STATE_DIRS.map((d) => join(this.home, d))];
      return new BubblewrapWrapper({ bwrap: 'bwrap', writable, tmp, readonly: appPathsUnderTmp(process.execPath, process.env.APPDIR) });
    }
    const linuxHome = this.wsl?.home;
    const state = linuxHome ? AGENT_STATE_DIRS.map((d) => posix.join(linuxHome, d)) : [];
    // Linux paths pass through `toAgentPath` unchanged, so the writable list can mix both kinds.
    return new WslWrapper({ distro: status.distro!, writable: [worktree, git, ...extraWritable, ...state], tmp, path: this.wsl?.path ?? null, agent: this.wslAgent(session.agentId) });
  }

  /** ADE's adapter with the CLI installed in the distribution, when the adapter is not installed there itself. */
  private wslAgent(id: AgentId): RemoteLaunch | null {
    const adapter = isRemoteAgent(id) ? REMOTE_CLIS[id].adapter : undefined;
    const cli = isRemoteAgent(id) ? this.wsl?.commands[REMOTE_CLIS[id].cli] : undefined;
    if (!adapter || !cli || !this.adapters || this.wsl!.commands[adapter.command]) return null;
    const source = this.adapters.file(adapter.pkg);
    if (!source) return null;
    // The distribution reads it through /mnt. In ADE's data folder, as a packaged build keeps its own files in an archive.
    const path = join(this.adapters.dir, adapterFileName(adapter.command, source));
    if (!existsSync(path)) {
      mkdirSync(this.adapters.dir, { recursive: true });
      const part = `${path}.${process.pid}.part`;
      writeFileSync(part, source);
      renameSync(part, path);
    }
    return { replaces: adapter.command, command: 'node', args: [windowsToWslPath(path)], env: { [adapter.env]: cli } };
  }

  /** Removes a session's private /tmp. */
  async release(sessionId: string): Promise<void> {
    await rm(join(this.dirs.tmp, sessionId), { recursive: true, force: true });
  }
}

import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join } from 'node:path';
import { AGENT_LABELS, type AgentId, type PermissionProfile, type SandboxState, type SessionMode } from '@ade/contracts';
import { listAgentSessions, type ListedSession } from './session-list.ts';
import { AcpAgentSession } from './acp-session.ts';
import { buildAgentEnv, type EnvPolicy } from './env.ts';
import { findOnPath, runForOutput, toSpawnable, type Command } from './process.ts';
import type { AgentInstallInfo, AgentRuntime, AgentSession, LaunchWrapper, OwnModelsAtStart, StartOptions } from './types.ts';

/**
 * Where the bundled ACP adapters live. The host supplies this because the location differs between
 * development (node_modules) and the packaged app (resources).
 */
export interface AdapterLocator {
  /** Absolute path of the adapter's JS entry point, or null when it is not bundled. */
  adapterEntry(pkg: '@agentclientprotocol/claude-agent-acp' | '@agentclientprotocol/codex-acp'): string | null;
  /** A node binary for running JS adapters. In Electron this is the app binary with ELECTRON_RUN_AS_NODE. */
  nodeCommand(): Command;
  /** Extra env needed for `nodeCommand` (for example ELECTRON_RUN_AS_NODE=1). */
  nodeEnv(): Record<string, string>;
}

interface Descriptor {
  id: AgentId;
  /** The user's install, used for health and version (sign-in happens in this binary's own flow). */
  binary: string | null;
  /** False when the bundled adapter brings its own agent runtime (Claude Code and Codex adapters do). */
  requiresBinary: boolean;
  versionArgs: string[];
  /** True when `launch` decides by the install's version, so a start has to know it. */
  launchByVersion?: boolean;
  /** The oldest version whose ACP launch ADE knows (for example the release that added the flag it passes). */
  minVersion?: string;
  envPolicy: EnvPolicy;
  /** How to start the ACP server for this agent. */
  launch(install: AgentInstallInfo | null, locator: AdapterLocator): { cmd: Command; env: Record<string, string> } | null;
  /**
   * CN-07: the command inside a foreign OS (WSL). ADE's bundled adapters ship Windows binaries, so there the
   * user installs the agent's ACP adapter in the distribution (`npm i -g @agentclientprotocol/claude-agent-acp`).
   */
  foreignLaunch?(wrapper: LaunchWrapper): Command;
  /**
   * CN-04: how this agent's own sandbox is switched on for a profile on a platform, and the honest state that
   * results. Absent means the agent has no sandbox ADE can switch on (the session is not sandboxed).
   */
  agentSandbox?(profile: PermissionProfile, platform: NodeJS.Platform): AgentSandbox;
  /** Rule 5: what makes an agent that asks nothing by itself ask, so that ADE can hold it to the session's profile. */
  permissionEnv?(profile: PermissionProfile, env: Record<string, string>): Record<string, string>;
  /** ST-09: the environment that tells the CLI, as it starts, about models the user added. Absent: it takes any id later. */
  ownModelsEnv?(own: OwnModelsAtStart, env: Record<string, string>): Record<string, string>;
  /** CN-12: full access (Autonomous) may be confirmed for an unsandboxed session. */
  fullAccessWithoutSandbox?: boolean;
}

/** Versions already asked for, by binary: asking takes a run of the CLI, and the answer holds until the file changes. */
const versions = new Map<string, { stamp: string; version: string }>();

/** The Claude Code version the adapter's own Agent SDK ships (`claudeCodeVersion` in its package.json), or null. */
export function bundledClaudeVersion(adapterEntry: string): string | null {
  try {
    const sdk = createRequire(adapterEntry).resolve('@anthropic-ai/claude-agent-sdk');
    const v = (JSON.parse(readFileSync(join(dirname(sdk), 'package.json'), 'utf8')) as { claudeCodeVersion?: unknown }).claudeCodeVersion;
    return typeof v === 'string' ? v : null;
  } catch {
    return null;
  }
}

/**
 * The user's own Claude Code for the adapter to run (`CLAUDE_CODE_EXECUTABLE`, documented in claude-agent-acp's README and
 * `dist/claude-cli.js`), or null for the one the adapter ships. The models on offer come from the binary that runs, and
 * the user's updates itself while the shipped one is as old as this build. An older one, one whose version cannot be
 * read, and one that is not a program of its own (a script npm wraps) are not used. A path the user set is left alone.
 */
export function ownClaude(install: AgentInstallInfo | null, bundled: string | null, env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.CLAUDE_CODE_EXECUTABLE || !install || !asNewAs(install.version, bundled)) return null;
  const cmd = toSpawnable(install.path);
  return cmd && !cmd.args.length && !/^\.(cmd|bat|ps1)$/i.test(extname(cmd.command)) ? cmd.command : null;
}

/** The Codex version the adapter depends on (`@openai/codex`, resolved from the adapter itself), or null. */
export function bundledCodexVersion(adapterEntry: string): string | null {
  try {
    const script = createRequire(adapterEntry).resolve('@openai/codex/bin/codex.js');
    const v = (JSON.parse(readFileSync(join(dirname(script), '..', 'package.json'), 'utf8')) as { version?: unknown }).version;
    return typeof v === 'string' ? v : null;
  } catch {
    return null;
  }
}

/**
 * The program behind npm's `codex.js`, found the way that script finds it: `vendor/<target>/bin/codex` in the package
 * for this platform, or in Codex's own package. Null when it is not there.
 */
export function codexProgram(script: string, platform: NodeJS.Platform = process.platform, arch: string = process.arch): string | null {
  const roots = [join(dirname(script), '..', 'vendor')];
  try {
    roots.unshift(join(dirname(createRequire(script).resolve(`@openai/codex-${platform}-${arch}/package.json`)), 'vendor'));
  } catch {
    // An install without a package per platform keeps the program in its own.
  }
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const target of readdirSync(root)) {
      const program = join(root, target, 'bin', platform === 'win32' ? 'codex.exe' : 'codex');
      if (existsSync(program)) return program;
    }
  }
  return null;
}

/**
 * The user's own Codex for the adapter to run (`CODEX_PATH`, documented in codex-acp's README), or null for the one the
 * adapter ships, by the same rules as `ownClaude`. Most installs are npm's, a script in front of the program: the
 * program itself is named, so no Node has to be found for it and no batch file is run.
 */
export function ownCodex(install: AgentInstallInfo | null, bundled: string | null, env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.CODEX_PATH || !install || !asNewAs(install.version, bundled)) return null;
  try {
    const cmd = toSpawnable(install.path);
    if (!cmd) return null;
    // npm links the script itself on Linux; on Windows a batch file names it.
    const file = realpathSync(cmd.args[0] ?? cmd.command);
    if (/^\.[cm]?js$/i.test(extname(file))) return codexProgram(file);
    return cmd.args.length || /^\.(cmd|bat|ps1)$/i.test(extname(file)) ? null : cmd.command;
  } catch {
    return null;
  }
}

/** A JSON object from a variable the user may have set: empty when unset, null when it is something ADE cannot add to. */
function jsonObject(text: string | undefined): Record<string, unknown> | null {
  if (!text?.trim()) return {};
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
const objectIn = (o: Record<string, unknown>, key: string) => (o[key] && typeof o[key] === 'object' && !Array.isArray(o[key]) ? (o[key] as Record<string, unknown>) : {});

/** ST-09: codex-acp refuses a model Codex does not list, but starts a conversation on the `model` in `CODEX_CONFIG`. */
export function codexModelEnv({ chosen }: OwnModelsAtStart, env: Record<string, string>): Record<string, string> {
  const config = chosen ? jsonObject(env.CODEX_CONFIG) : null;
  return config ? { CODEX_CONFIG: JSON.stringify({ ...config, model: chosen }) } : {};
}

/** ST-09: OpenCode lists the models in its configuration; `OPENCODE_CONFIG_CONTENT` is merged over the user's files. */
export function openCodeModelEnv({ list }: OwnModelsAtStart, env: Record<string, string>): Record<string, string> {
  const config = jsonObject(env.OPENCODE_CONFIG_CONTENT);
  if (!config) return {};
  const provider = { ...objectIn(config, 'provider') };
  for (const m of list) {
    const cut = m.id.indexOf('/');
    if (cut < 1 || cut === m.id.length - 1) continue;
    const name = m.id.slice(0, cut);
    const model = m.id.slice(cut + 1);
    const own = objectIn(provider, name);
    const models = objectIn(own, 'models');
    provider[name] = { ...own, models: { ...models, [model]: { ...(m.name ? { name: m.name } : {}), ...objectIn(models, model) } } };
  }
  return { OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...config, provider }) };
}

/**
 * OpenCode allows edits and commands without asking unless its configuration says otherwise, so a Read-only or Ask
 * session would not be one. `OPENCODE_PERMISSION` is merged over the user's own `permission` (read in OpenCode 1.19.6,
 * its config loader); the last matching rule wins, so ADE's come last. Every request then reaches ADE, which refuses
 * it, asks or allows it by the profile. Other tools (web pages, the user's own MCP servers) keep the user's setting.
 */
export function openCodePermissionEnv(profile: PermissionProfile, env: Record<string, string>): Record<string, string> {
  if (profile === 'autonomous') return {};
  const { edit, bash: _bash, ...own } = jsonObject(env.OPENCODE_PERMISSION) ?? {};
  return { OPENCODE_PERMISSION: JSON.stringify({ ...own, ...(profile === 'auto-edit' ? (edit === undefined ? {} : { edit }) : { edit: 'ask' }), bash: 'ask' }) };
}

/** CN-04: launch settings for an agent's own sandbox. Facts and sources are in docs/DECISIONS.md. */
export interface AgentSandbox {
  state: SandboxState;
  env?: Record<string, string>;
  sessionMeta?: Record<string, unknown>;
}

/**
 * Codex (codex-acp 2.8, Codex 0.170): `INITIAL_AGENT_MODE` picks a preset of approval policy and sandbox. Every
 * profile maps to a sandboxed preset; full access is never chosen. Commands run in Codex's sandbox, verified on
 * Linux (writes outside the workspace fail, also nested inside ADE's bubblewrap). On Windows the sandbox depends
 * on Codex's own `windows.sandbox` setup, which ADE cannot confirm through the adapter, so it is not claimed.
 */
export const CODEX_MODES: Record<PermissionProfile, string> = {
  ask: 'read-only',
  'read-only': 'read-only',
  'auto-edit': 'workspace-write',
  autonomous: 'agent',
};

export function codexSandbox(profile: PermissionProfile, platform: NodeJS.Platform): AgentSandbox {
  return { state: platform === 'linux' ? 'commands-sandboxed' : 'not-sandboxed', env: { INITIAL_AGENT_MODE: CODEX_MODES[profile] } };
}

/**
 * Claude Code (claude-agent-acp 0.109, Agent SDK 0.3.328): `_meta.claudeCode.options.sandbox` on `session/new`.
 * With `enabled: true` the SDK fails closed (`failIfUnavailable` defaults to true): without bubblewrap the
 * session errors instead of running commands unsandboxed. `allowUnsandboxedCommands: false` removes the model's
 * `dangerouslyDisableSandbox` escape. Linux only: native Windows needs a one-time `/sandbox install` and macOS
 * is not verified yet.
 */
export function claudeSandbox(_profile: PermissionProfile, platform: NodeJS.Platform): AgentSandbox {
  if (platform !== 'linux') return { state: 'not-sandboxed' };
  return {
    state: 'commands-sandboxed',
    sessionMeta: { claudeCode: { options: { sandbox: { enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false } } } },
  };
}

/** Permission profile -> the agent mode ids that implement it, in preference order (matched by id, not by agent). */
// Mode ids observed in the M0 probe (docs/spike): Claude Code advertises default, acceptEdits, plan, auto and
// bypassPermissions; Codex advertises read-only (asks before edits), workspace-write, agent and agent-full-access.
// Gemini CLI advertises default, autoEdit, yolo and (when plan mode is on) plan (its acpUtils.ts buildAvailableModes).
// The host's permission policy still enforces the profile, so "ask" and "read-only" may share a mode.
const PROFILE_MODES: Record<PermissionProfile, string[]> = {
  ask: ['default', 'ask', 'read-only'],
  'auto-edit': ['acceptEdits', 'workspace-write', 'autoEdit', 'auto-edit'],
  // Never Codex's agent-full-access: it switches Codex's sandbox off (CN-04).
  autonomous: ['bypassPermissions', 'agent', 'yolo'],
  'read-only': ['plan', 'read-only', 'readonly'],
};

/** Modes that switch the agent's own sandbox off (Codex's `agent-full-access`). ADE never offers them (CN-04). */
const SANDBOX_OFF_MODES = new Set(['agent-full-access']);

/**
 * AP-01, CN-12, rule 5: why a mode picked during a session is refused, or null when it may be used. A mode that turns
 * the agent's sandbox off would leave the badge wrong, and an Autonomous mode (nothing asks) in a session started on
 * another profile would skip the sandbox requirement and the full-access confirmation New session asks for.
 */
export function modeRefusal(profile: PermissionProfile, modeId: string): string | null {
  if (SANDBOX_OFF_MODES.has(modeId)) return "That mode switches the agent's own sandbox off, so ADE does not offer it.";
  if (profile !== 'autonomous' && PROFILE_MODES.autonomous.includes(modeId)) {
    return 'That mode lets the agent act without asking. Start a session on the Autonomous profile to use it.';
  }
  return null;
}

export function pickModeForProfile(profile: PermissionProfile, modes: SessionMode[]): string | null {
  for (const id of PROFILE_MODES[profile]) if (modes.some((m) => m.id === id)) return id;
  return null;
}

/** Template for every ACP-speaking agent. Per-agent differences live in its descriptor only. */
export class AcpRuntime implements AgentRuntime {
  readonly label: string;
  private readonly d: Descriptor;
  private readonly locator: AdapterLocator;

  constructor(d: Descriptor, locator: AdapterLocator) {
    this.d = d;
    this.locator = locator;
    this.label = AGENT_LABELS[d.id];
  }

  get id(): AgentId {
    return this.d.id;
  }

  get fullAccessWithoutSandbox(): boolean {
    return this.d.fullAccessWithoutSandbox === true;
  }

  get ownModelsAtStart(): boolean {
    return !!this.d.ownModelsEnv;
  }

  private withOwnModels(env: Record<string, string>, own: OwnModelsAtStart | undefined): Record<string, string> {
    return own?.list.length && this.d.ownModelsEnv ? { ...env, ...this.d.ownModelsEnv(own, env) } : env;
  }

  private held(env: Record<string, string>, profile: PermissionProfile): Record<string, string> {
    return this.d.permissionEnv ? { ...env, ...this.d.permissionEnv(profile, env) } : env;
  }

  /** ST-09: the environment a session of this agent gets (the agent's own allow-list), for asking its CLI directly. */
  environment(baseEnv: NodeJS.ProcessEnv = process.env): Record<string, string> {
    return { ...buildAgentEnv(baseEnv, this.d.envPolicy), ...this.locator.nodeEnv() };
  }

  /** ST-09: the command that runs a Node script the way the bundled adapters run (hidden windows on Windows). */
  nodeCommand(): Command {
    return this.locator.nodeCommand();
  }

  /** The user's install as a start needs it: only where it is. Its version takes a run of the CLI, which is slow. */
  private located(): AgentInstallInfo | null {
    const path = this.d.binary ? findOnPath(this.d.binary) : null;
    return path ? { id: this.d.id, path, version: null } : null;
  }

  async detect(): Promise<AgentInstallInfo | null> {
    const install = this.located();
    if (!install) return null;
    const { path } = install;
    const stamp = fileStamp(path);
    const known = versions.get(path);
    if (known && known.stamp === stamp) return { ...install, version: known.version };
    const cmd = spawnableWith(path, this.locator);
    const version = cmd ? await runForOutput(cmd, this.d.versionArgs, 10_000, { ...process.env, ...this.locator.nodeEnv() }) : null;
    const first = version?.split(/\r?\n/)[0]?.trim() || null;
    if (first && stamp) versions.set(path, { stamp, version: first });
    return { ...install, version: first };
  }

  /** Whether ADE can start this agent's ACP server at all (adapter bundled and binary found). */
  async launchable(): Promise<{ ok: true } | { ok: false; reason: string }> {
    const install = await this.detect();
    if (this.d.requiresBinary && !install) return { ok: false, reason: `${this.label} is not installed.` };
    if (this.d.minVersion && install?.version && olderThan(install.version, this.d.minVersion))
      return { ok: false, reason: `${this.label} ${install.version} is too old to run in ADE: version ${this.d.minVersion} or newer is needed. Update it, then check again.` };
    if (!this.d.launch(install, this.locator)) return { ok: false, reason: `The ${this.label} adapter is not bundled with this build.` };
    return { ok: true };
  }

  /** The command to start inside a foreign OS, or null when this agent cannot run there. */
  foreignCommand(wrapper: LaunchWrapper): Command | null {
    return this.d.foreignLaunch?.(wrapper) ?? null;
  }

  async start(opts: StartOptions): Promise<AgentSession> {
    // CN-04: the agent's own sandbox. Inside WSL the agent runs on Linux, whatever the host is. HI-17: on a remote
    // machine ADE cannot verify the agent's sandbox, so it switches nothing on and claims nothing (Not sandboxed).
    const sandbox = opts.wrapper?.kind === 'ssh' ? undefined : this.d.agentSandbox?.(opts.permissionProfile, opts.wrapper?.kind === 'wsl' ? 'linux' : process.platform);
    const withMeta: StartOptions = sandbox?.sessionMeta ? { ...opts, sessionMeta: sandbox.sessionMeta } : opts;
    if (opts.wrapper?.foreign) {
      const cmd = this.foreignCommand(opts.wrapper);
      if (!cmd) throw new Error(`${this.label} cannot run inside ${opts.wrapper.kind.toUpperCase()}.`);
      const env = this.held({ ...buildAgentEnv(opts.baseEnv ?? process.env, this.d.envPolicy), ...sandbox?.env, ...opts.extraEnv }, opts.permissionProfile);
      return this.connect(cmd, this.withOwnModels(env, opts.ownModels), withMeta);
    }
    const launch = this.d.launch(this.d.launchByVersion ? await this.detect() : this.located(), this.locator);
    if (!launch) throw new Error(`${this.label} cannot be started: it is not installed or its adapter is missing.`);
    const env = this.held({ ...buildAgentEnv(opts.baseEnv ?? process.env, this.d.envPolicy), ...launch.env, ...sandbox?.env, ...opts.extraEnv }, opts.permissionProfile);
    return this.connect(launch.cmd, this.withOwnModels(env, opts.ownModels), withMeta);
  }

  /** SR-10: the conversations this agent's CLI keeps for `cwd`, or null when the agent cannot list them. */
  async listSessions(cwd: string, baseEnv: NodeJS.ProcessEnv = process.env, wrapper?: LaunchWrapper): Promise<ListedSession[] | null> {
    // HI-17: on a remote machine, the agent installed there.
    if (wrapper?.foreign) {
      const cmd = this.foreignCommand(wrapper);
      return cmd ? listAgentSessions(cmd, buildAgentEnv(baseEnv, this.d.envPolicy), cwd, { wrapper }) : null;
    }
    const launch = this.d.launch(this.located(), this.locator);
    if (!launch) return null;
    return listAgentSessions(launch.cmd, { ...buildAgentEnv(baseEnv, this.d.envPolicy), ...launch.env }, cwd);
  }

  private async connect(cmd: Command, env: Record<string, string>, opts: StartOptions): Promise<AgentSession> {
    const session = await AcpAgentSession.start(cmd, env, opts);
    const mode = pickModeForProfile(opts.permissionProfile, session.modes);
    if (!mode || mode === session.currentModeId) return session;
    let onAbort: (() => void) | undefined;
    try {
      // An agent that refuses the mode, or never answers, ends with its process tree like any start that fails.
      await Promise.race([
        session.setMode(mode),
        new Promise<never>((_, reject) => {
          onAbort = () => reject(new Error('The agent start was stopped.'));
          if (opts.signal?.aborted) onAbort();
          else opts.signal?.addEventListener('abort', onAbort, { once: true });
        }),
      ]);
      return session;
    } catch (err) {
      await session.close();
      throw err;
    } finally {
      if (onAbort) opts.signal?.removeEventListener('abort', onAbort);
    }
  }

  /** Honest safety (rule 5): only what the agent's verified sandbox settings enforce; otherwise "not sandboxed". */
  sandboxFor(profile: PermissionProfile, platform: NodeJS.Platform): SandboxState {
    return this.d.agentSandbox?.(profile, platform).state ?? 'not-sandboxed';
  }
}

/** What changes when a program is updated in place; null when it cannot be read (then nothing is remembered). */
function fileStamp(path: string): string | null {
  try {
    const s = statSync(path);
    return `${s.size}:${s.mtimeMs}`;
  } catch {
    return null;
  }
}

/** Whether a version string's first `x.y.z` is below `min`. An unreadable version is not treated as old. Pure. */
export function olderThan(version: string, min: string): boolean {
  const parse = (v: string) => /(\d+)\.(\d+)\.(\d+)/.exec(v)?.slice(1).map(Number) ?? null;
  const a = parse(version);
  const b = parse(min);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! < b[i]!;
  return false;
}

/** Whether an install's version can be read and is at least the shipped one. Pure. */
function asNewAs(version: string | null, bundled: string | null): boolean {
  return !!version && !!bundled && /\d+\.\d+\.\d+/.test(version) && !olderThan(version, bundled);
}

/** A found CLI as a command. A script that runs with ADE's own node (none on PATH) gets that node's arguments too. */
function spawnableWith(path: string, locator: AdapterLocator): Command | null {
  const node = locator.nodeCommand();
  const cmd = toSpawnable(path, node.command);
  return cmd && cmd.command === node.command && cmd.args.length ? { command: cmd.command, args: [...node.args, ...cmd.args] } : cmd;
}

const nodeLaunch = (locator: AdapterLocator, entry: string | null, args: string[] = []) =>
  entry ? { cmd: { command: locator.nodeCommand().command, args: [...locator.nodeCommand().args, entry, ...args] }, env: locator.nodeEnv() } : null;

export function createRuntimes(locator: AdapterLocator, opts: { fakeAgentEntry?: string; fakeStandIns?: AgentId[] } = {}): Map<AgentId, AcpRuntime> {
  const descriptors: Descriptor[] = [
    {
      id: 'opencode',
      binary: 'opencode',
      requiresBinary: true,
      versionArgs: ['--version'],
      envPolicy: { prefixes: ['OPENCODE_'], names: ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY'] },
      launch: (install) => {
        if (!install) return null;
        const cmd = spawnableWith(install.path, locator);
        return cmd ? { cmd: { command: cmd.command, args: [...cmd.args, 'acp'] }, env: locator.nodeEnv() } : null;
      },
      foreignLaunch: () => ({ command: 'opencode', args: ['acp'] }),
      ownModelsEnv: openCodeModelEnv,
      permissionEnv: openCodePermissionEnv,
    },
    {
      // Gemini CLI (`@google/gemini-cli`) speaks ACP natively with `--acp` since 0.33.0; older releases only know the
      // now-deprecated `--experimental-acp`. Sign-in happens in Gemini's own flow; ADE passes its environment through
      // unread. It has its own sandbox (`--sandbox`, a container), which ADE does not switch on or claim (CN-04).
      id: 'gemini',
      binary: 'gemini',
      requiresBinary: true,
      versionArgs: ['--version'],
      minVersion: '0.33.0',
      envPolicy: { prefixes: ['GEMINI_', 'GOOGLE_'], names: ['CLOUDSDK_CONFIG', 'NO_BROWSER'] },
      launch: (install) => {
        if (!install) return null;
        const cmd = spawnableWith(install.path, locator);
        return cmd ? { cmd: { command: cmd.command, args: [...cmd.args, '--acp'] }, env: locator.nodeEnv() } : null;
      },
      foreignLaunch: () => ({ command: 'gemini', args: ['--acp'] }),
    },
    {
      id: 'claude-code',
      binary: 'claude',
      requiresBinary: false,
      versionArgs: ['--version'],
      envPolicy: { prefixes: ['CLAUDE_CODE_', 'ANTHROPIC_'], names: ['CLAUDE_CONFIG_DIR'] },
      launchByVersion: true,
      launch: (install) => {
        const entry = locator.adapterEntry('@agentclientprotocol/claude-agent-acp');
        const launch = nodeLaunch(locator, entry);
        const own = launch && entry ? ownClaude(install, bundledClaudeVersion(entry)) : null;
        return launch && own ? { ...launch, env: { ...launch.env, CLAUDE_CODE_EXECUTABLE: own } } : launch;
      },
      // Bin names from the adapters' package.json (claude-agent-acp 0.109, codex-acp 2.8).
      foreignLaunch: () => ({ command: 'claude-agent-acp', args: [] }),
      agentSandbox: claudeSandbox,
      // CN-12: the user asked for Claude Code's full access (its bypassPermissions mode) without a sandbox.
      fullAccessWithoutSandbox: true,
    },
    {
      id: 'codex',
      binary: 'codex',
      requiresBinary: false,
      versionArgs: ['--version'],
      envPolicy: { prefixes: ['CODEX_'], names: ['OPENAI_API_KEY', 'OPENAI_BASE_URL'] },
      launchByVersion: true,
      launch: (install) => {
        const entry = locator.adapterEntry('@agentclientprotocol/codex-acp');
        const launch = nodeLaunch(locator, entry);
        const own = launch && entry ? ownCodex(install, bundledCodexVersion(entry)) : null;
        return launch && own ? { ...launch, env: { ...launch.env, CODEX_PATH: own } } : launch;
      },
      foreignLaunch: () => ({ command: 'codex-acp', args: [] }),
      ownModelsEnv: codexModelEnv,
      agentSandbox: codexSandbox,
    },
  ];
  if (opts.fakeAgentEntry) {
    const entry = opts.fakeAgentEntry;
    descriptors.push({
      id: 'fake',
      binary: null,
      requiresBinary: false,
      versionArgs: [],
      envPolicy: { prefixes: ['ADE_FAKE_'] },
      launch: () => nodeLaunch(locator, entry),
      // The fake agent is plain JavaScript, so a `node` inside the distribution can run ADE's copy.
      foreignLaunch: (wrapper) => ({ command: 'node', args: [wrapper.toAgentPath(entry)] }),
      // As Codex: a model outside its list only from the start.
      ownModelsEnv: ({ chosen }): Record<string, string> => (chosen ? { ADE_FAKE_MODEL: chosen } : {}),
      // Lets the tests cover CN-12 without a real agent.
      fullAccessWithoutSandbox: true,
    });
  }
  // SR-11 tests: the fake agent stands in for a real agent id, so a hand-off to another agent needs no real one.
  if (opts.fakeAgentEntry && opts.fakeStandIns?.length) {
    const entry = opts.fakeAgentEntry;
    for (const [i, d] of descriptors.entries()) {
      if (d.id === 'fake' || !opts.fakeStandIns.includes(d.id)) continue;
      descriptors[i] = { id: d.id, binary: d.binary, requiresBinary: false, versionArgs: d.versionArgs, envPolicy: { prefixes: ['ADE_FAKE_'] }, launch: () => nodeLaunch(locator, entry) };
    }
  }
  return new Map(descriptors.map((d) => [d.id, new AcpRuntime(d, locator)]));
}

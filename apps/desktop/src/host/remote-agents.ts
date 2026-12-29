import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import type { AdapterLocator } from '@ade/acp-client';
import { AGENT_LABELS, RpcError, type AgentId, type AgentStatus } from '@ade/contracts';
import { nodeMajor, type RemoteTarget } from '@ade/remote';

/**
 * HI-17: the coding CLIs on a remote machine. What counts as installed is the CLI the user has there (`codex`,
 * `claude`), as on this computer. Claude Code and Codex speak ACP through an adapter; ADE brings its own, one file put
 * in `~/.ade-remote/adapters/` over the connection, and it runs the user's CLI. An adapter installed there is used
 * as it is.
 */
export type RemoteAgentId = Exclude<AgentId, 'fake'>;
type AdapterPackage = Parameters<AdapterLocator['adapterEntry']>[0];

/** An adapter as one JavaScript file that needs nothing beside it, or null when this build has none. */
export type AdapterFile = (pkg: AdapterPackage) => Buffer | null;

/** How ADE starts an agent whose CLI the user has on another system (a remote machine, WSL). */
interface RemoteCli {
  cli: string;
  install: string;
  /** `command` is what the adapter's own package installs; `env` names the CLI for it (both adapters' READMEs). */
  adapter?: { command: string; pkg: AdapterPackage; env: string; minNode?: number };
}

export const REMOTE_CLIS: Record<RemoteAgentId, RemoteCli> = {
  'claude-code': {
    cli: 'claude',
    install: 'run npm install -g @anthropic-ai/claude-code there',
    // `engines` in claude-agent-acp 0.109's package.json; codex-acp 2.8 names none.
    adapter: { command: 'claude-agent-acp', pkg: '@agentclientprotocol/claude-agent-acp', env: 'CLAUDE_CODE_EXECUTABLE', minNode: 22 },
  },
  codex: { cli: 'codex', install: 'run npm install -g @openai/codex there', adapter: { command: 'codex-acp', pkg: '@agentclientprotocol/codex-acp', env: 'CODEX_PATH' } },
  opencode: { cli: 'opencode', install: 'install OpenCode there' },
  gemini: { cli: 'gemini', install: 'install Gemini CLI 0.33 or newer there' },
};
const IDS = Object.keys(REMOTE_CLIS) as RemoteAgentId[];

export const isRemoteAgent = (id: AgentId): id is RemoteAgentId => id in REMOTE_CLIS;

export interface FoundCli {
  id: RemoteAgentId;
  /** Where the CLI is there, or the adapter when only that is. */
  path: string | null;
  /** The adapter installed there. */
  adapter: string | null;
  /** The Node.js its adapter runs on there: the one on the user's own PATH, not the one the helper found. */
  node: string | null;
  /** Why ADE cannot start it there, in words, or null. */
  problem: string | null;
}
export type RemoteClis = Record<RemoteAgentId, FoundCli>;

/** What runs instead of the adapter command `replaces`. */
export interface RemoteLaunch {
  replaces: string;
  command: string;
  args: string[];
  env: Record<string, string>;
}

/** An adapter's file name carries its hash: a new version is a new file. */
export const adapterFileName = (command: string, source: Buffer) => `${command}-${createHash('sha256').update(source).digest('hex').slice(0, 16)}.mjs`;

export class RemoteAgents {
  /** Versions already asked for, by path: asking runs the CLI. */
  private readonly versions = new WeakMap<RemoteTarget, Map<string, string | null>>();
  /** Uploads underway, so that two sessions starting together send one file once. */
  private readonly uploads = new WeakMap<RemoteTarget, Map<string, Promise<string>>>();

  constructor(private readonly adapterFile: AdapterFile) {}

  /** Looks for every CLI there. `refresh` asks the user's shell for its PATH again. */
  async find(t: RemoteTarget, refresh = false): Promise<RemoteClis> {
    const at = await t.which(['node', ...IDS.flatMap((id) => [REMOTE_CLIS[id].cli, ...(REMOTE_CLIS[id].adapter ? [REMOTE_CLIS[id].adapter!.command] : [])])], refresh);
    if (refresh) this.versions.delete(t);
    const nodePath = at.node ?? null;
    const nodeVersion = (nodePath ? await this.version(t, nodePath) : null) ?? t.info?.node ?? '';
    const node = nodeMajor(nodeVersion);
    const found = (id: RemoteAgentId): FoundCli => {
      const { cli, install, adapter } = REMOTE_CLIS[id];
      const own = adapter ? (at[adapter.command] ?? null) : null;
      const path = at[cli] ?? own;
      const label = AGENT_LABELS[id];
      const problem = !path
        ? `${label} is not installed on ${t.destination}: ${cli} was not found there. To add it, ${install}.`
        : adapter?.minNode && !own && node !== null && node < adapter.minNode
          ? `${label} on ${t.destination} needs Node.js ${adapter.minNode} or newer there; it has ${nodeVersion}.`
          : null;
      return { id, path, adapter: own, node: nodePath, problem };
    };
    return Object.fromEntries(IDS.map((id) => [id, found(id)])) as RemoteClis;
  }

  /** The agents there as the pickers show them. */
  async status(t: RemoteTarget, agents: { id: AgentId; runsThere: boolean; fullAccessWithoutSandbox?: boolean | undefined }[], refresh: boolean): Promise<AgentStatus[]> {
    const clis = await this.find(t, refresh);
    return Promise.all(
      agents.map(async ({ id, runsThere, fullAccessWithoutSandbox }): Promise<AgentStatus> => {
        const cli = isRemoteAgent(id) ? clis[id] : null;
        const problem = runsThere ? (cli?.problem ?? null) : `${AGENT_LABELS[id]} cannot run on a remote machine.`;
        const path = runsThere ? (cli?.path ?? null) : null;
        return {
          id,
          label: AGENT_LABELS[id],
          health: problem ? 'not-installed' : 'ready',
          path,
          version: path && path !== cli?.adapter ? await this.version(t, path) : null,
          reason: problem,
          ...(fullAccessWithoutSandbox === undefined ? {} : { fullAccessWithoutSandbox }),
        };
      }),
    );
  }

  private async version(t: RemoteTarget, path: string): Promise<string | null> {
    const known = this.versions.get(t) ?? new Map<string, string | null>();
    this.versions.set(t, known);
    if (known.has(path)) return known.get(path)!;
    const r = await t.exec(path, ['--version'], { cwd: await t.home(), timeoutMs: 10_000 }).catch(() => null);
    const version = r?.code === 0 ? r.stdout.toString('utf8').split(/\r?\n/)[0]!.trim() || null : null;
    if (version) known.set(path, version);
    return version;
  }

  /** How `id` starts there, or null when the command its runtime names is right as it is. */
  async launch(t: RemoteTarget, id: RemoteAgentId): Promise<RemoteLaunch | null> {
    const { adapter } = REMOTE_CLIS[id];
    if (!adapter) return null;
    const found = (await this.find(t))[id];
    if (found.problem) throw new RpcError('agent_unavailable', found.problem);
    if (found.adapter) return null;
    return { replaces: adapter.command, command: found.node ?? 'node', args: [await this.upload(t, adapter.command, adapter.pkg)], env: { [adapter.env]: found.path! } };
  }

  /** The adapter's path there, put there first when it is missing. */
  private async upload(t: RemoteTarget, name: string, pkg: AdapterPackage): Promise<string> {
    const source = this.adapterFile(pkg);
    if (!source) throw new RpcError('agent_unavailable', `This build of ADE has no ${name} to run on a remote machine.`);
    const file = adapterFileName(name, source);
    const underway = this.uploads.get(t) ?? new Map<string, Promise<string>>();
    this.uploads.set(t, underway);
    const running = underway.get(file);
    if (running) return running;
    const put = (async () => {
      const dir = join(await t.home(), '.ade-remote', 'adapters');
      const target = join(dir, file);
      const there = await t.fs.stat(target).catch(() => null);
      if (there?.size !== source.length) {
        await t.fs.mkdir(dir, { recursive: true });
        // Renamed into place, so a connection that drops leaves no half file under the name.
        const part = `${target}.${process.pid}.part`;
        await t.fs.writeFile(part, source);
        await t.fs.rename(part, target);
      }
      return posix.normalize(t.toRemote(target));
    })().finally(() => underway.delete(file));
    underway.set(file, put);
    return put;
  }
}

/**
 * The adapters of this build. codex-acp ships as one file. claude-agent-acp needs its packages, so the build makes one
 * file of it (`remote-adapters` in electron.vite.config.ts) in `builtDir`.
 */
export function remoteAdapterFile(adapterEntry: AdapterLocator['adapterEntry'], builtDir: string | null): AdapterFile {
  return (pkg) => {
    const file = pkg === '@agentclientprotocol/codex-acp' ? adapterEntry(pkg) : builtDir && join(builtDir, 'claude-agent-acp.mjs');
    return file && existsSync(file) ? readFileSync(file) : null;
  };
}

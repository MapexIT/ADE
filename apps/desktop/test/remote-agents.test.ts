import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { localNodeTransport, type RemoteTarget } from '@ade/remote';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { RemoteAgents } from '../src/host/remote-agents.ts';
import { remoteEnv } from '../src/host/remote.ts';
import { removeTemp } from './cleanup.ts';

/**
 * HI-17: a CLI installed on the remote machine is found by its own name (`codex`), not by its ACP adapter's
 * (`codex-acp`), and runs through the adapter ADE puts there. This machine stands in for the remote one, without
 * the CLIs the developer has; the adapter is the fake agent.
 */
let root: string;
let bin: string;
let home: string;
let repo: string;
let host: Host;
const WIN = process.platform === 'win32';
const text = (t: string) => [{ type: 'text' as const, text: t }];

/** A program on the remote PATH that answers `--version`. */
function program(name: string, version: string): string {
  const path = join(bin, WIN ? `${name}.cmd` : name);
  writeFileSync(path, WIN ? `@echo ${version}\r\n` : `#!/bin/sh\necho ${version}\n`);
  chmodSync(path, 0o755);
  return path;
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-remote-agents-'));
  home = join(root, 'home');
  bin = join(home, 'bin');
  repo = join(root, 'repo');
  for (const d of [bin, repo]) mkdirSync(d, { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  for (const [k, v] of [['user.name', 'T'], ['user.email', 't@example.invalid']]) await git(['config', k!, v!], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo });
  // Writes down what the adapter was told to run, then is the fake agent.
  const seen = join(root, 'seen.json');
  const adapter = `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(seen)}, JSON.stringify({ codex: process.env.CODEX_PATH ?? null, home: process.env.CODEX_HOME ?? null }));\nawait import(${JSON.stringify(pathToFileURL(FAKE_AGENT_ENTRY).href)});\n`;
  host = createHost({
    userData: join(root, 'userData'),
    node: { command: process.execPath, args: [] },
    nodeEnv: {},
    fakeAgentEntry: FAKE_AGENT_ENTRY,
    homeDir: join(root, 'local-home'),
    remoteTransport: () => localNodeTransport({ node: process.execPath, home }),
    remoteAdapter: () => Buffer.from(adapter),
  });
});

afterEach(async () => {
  await host.dispose();
  removeTemp(root);
});

const agentsThere = async (workspaceId: string, refresh = false) =>
  Object.fromEntries((await host.handlers['agents.status']({ refresh, workspaceId })).map((a) => [a.id, a]));

describe('CLIs on a remote machine (HI-17)', () => {
  it('lists what is installed there, not on this computer', async () => {
    const codex = program('codex', 'codex-cli 0.170.0');
    const ws = await host.handlers['remote.open']({ host: 'fedora', path: repo });
    const there = await agentsThere(ws.id);
    expect(there.codex).toMatchObject({ health: 'ready', path: codex, reason: null });
    // Node does not run a batch file by itself; a real remote machine is never Windows.
    expect(there.codex!.version).toBe(WIN ? null : 'codex-cli 0.170.0');
    expect(there.fake).toMatchObject({ health: 'ready' });
    expect(there['claude-code']).toMatchObject({ health: 'not-installed', path: null });
    expect(there['claude-code']!.reason).toMatch(/^Claude Code is not installed on fedora: claude was not found there\. To add it, run npm install/);

    // Installed meanwhile: the next look finds it.
    const claude = program('claude', '2.9.9 (Claude Code)');
    expect((await agentsThere(ws.id, true))['claude-code']).toMatchObject({ health: 'ready', path: claude });

    const test = await host.handlers['remote.test']({ host: 'fedora', path: repo });
    expect(test.checks.find((c) => c.id === 'agents')).toMatchObject({ ok: true, detail: expect.stringContaining(`Codex (${codex})`) });
  });

  it('runs a session with the codex installed there, through the adapter ADE puts there once', async () => {
    const codex = program('codex', 'codex-cli 0.170.0');
    const ws = await host.handlers['remote.open']({ host: 'fedora', path: repo });
    const start = async () => {
      const s = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'codex', prompt: text('say hello'), permissionProfile: 'ask', bringChanges: false });
      await expect.poll(() => host.repos.sessions.require(s.id).state, { timeout: 20_000 }).toBe('ready');
    };
    await start();
    expect(JSON.parse(readFileSync(join(root, 'seen.json'), 'utf8'))).toEqual({ codex, home: null });
    const dir = join(home, '.ade-remote', 'adapters');
    const files = readdirSync(dir);
    expect(files).toEqual([expect.stringMatching(/^codex-acp-[0-9a-f]{16}\.mjs$/)]);
    const put = statSync(join(dir, files[0]!)).mtimeMs;
    await start();
    expect(readdirSync(dir)).toEqual(files);
    expect(statSync(join(dir, files[0]!)).mtimeMs).toBe(put);
  }, 60_000);

  it('uses the adapter installed there when there is one, and says so when nothing is', async () => {
    const ws = await host.handlers['remote.open']({ host: 'fedora', path: repo });
    const create = () => host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'codex', prompt: text('say hello'), permissionProfile: 'ask', bringChanges: false });
    await expect(create()).rejects.toThrow(/^Codex is not installed on fedora: codex was not found there\. To add it, run npm install -g @openai\/codex there\.$/);
    const adapter = program('codex-acp', '2.8.0');
    expect((await agentsThere(ws.id)).codex).toMatchObject({ health: 'ready', path: adapter, version: null });
    expect(dirname(adapter)).toBe(bin);
  });

  it('refuses a hand-over to an agent missing there before it stops the one that runs', async () => {
    program('codex', 'codex-cli 0.170.0');
    const ws = await host.handlers['remote.open']({ host: 'fedora', path: repo });
    const s = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'codex', prompt: text('say hello'), permissionProfile: 'ask', bringChanges: false });
    await expect.poll(() => host.repos.sessions.require(s.id).state, { timeout: 20_000 }).toBe('ready');
    const before = host.repos.sessions.require(s.id);
    const preview = await host.handlers['quota.switchPreview']({ sessionId: s.id });
    expect(preview.agents.find((a) => a.agentId === 'claude-code')).toMatchObject({ ready: false });
    await expect(host.handlers['sessions.handOff']({ sessionId: s.id, agentId: 'claude-code' })).rejects.toThrow(/^Claude Code is not installed on fedora/);
    expect(host.repos.sessions.require(s.id)).toMatchObject({ agentId: 'codex', state: 'ready', agentSessionId: before.agentSessionId });
    await expect((async () => host.handlers['terminal.draftCommand']({ agentId: 'fake', question: 'x', cwd: s.worktreePath ?? ws.rootPath, shell: 'bash' }))()).rejects.toThrow(/Asking for a command/);
  }, 40_000);

  it('asks the Node.js the adapter runs on, not the one the helper found', async () => {
    const at: Record<string, string> = { claude: '/home/me/.local/bin/claude', node: '/home/me/.nvm/versions/node/v22.1.0/bin/node' };
    let version = 'v22.1.0';
    const target = {
      destination: 'fedora',
      info: { node: 'v18.0.0' },
      which: async (names: string[]) => Object.fromEntries(names.map((n) => [n, at[n] ?? null])),
      home: async () => '/home/me',
      exec: async () => ({ code: 0, signal: null, stdout: Buffer.from(`${version}\n`), stderr: Buffer.alloc(0), error: null }),
    } as unknown as RemoteTarget;
    const clis = new RemoteAgents(() => null);
    expect((await clis.find(target))['claude-code']).toMatchObject({ problem: null, node: at.node });
    version = 'v20.0.0';
    expect((await clis.find(target, true))['claude-code'].problem).toBe('Claude Code on fedora needs Node.js 22 or newer there; it has v20.0.0.');
  });

  it('keeps the places of this computer on this computer', () => {
    expect(remoteEnv({ CODEX_HOME: 'C:\\c', CODEX_PATH: 'C:\\codex.exe', CLAUDE_CODE_EXECUTABLE: 'C:\\claude.exe', CLAUDE_CODE_GIT_BASH_PATH: 'C:\\bash.exe', CODEX_CONFIG: '{}', ADE_FAKE_STATE_DIR: '/s' })).toEqual({
      CODEX_CONFIG: '{}',
      ADE_FAKE_STATE_DIR: '/s',
    });
  });
});

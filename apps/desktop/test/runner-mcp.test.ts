import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runArgv } from '../src/host/run-command.ts';
import { removeTemp } from './cleanup.ts';

const RUNNER = fileURLToPath(new URL('../src/runner-mcp/main.ts', import.meta.url));

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ade-runner-'));
});
afterEach(() => removeTemp(root));

async function withRunner<T>(configs: { name: string; command: string[]; cwd: string }[], use: (client: Client) => Promise<T>): Promise<T> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [RUNNER],
    env: { ...(process.env as Record<string, string>), ADE_RUNNER_CONFIG: JSON.stringify(configs), ADE_RUNNER_ROOT: root },
  });
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(transport);
  try {
    return await use(client);
  } finally {
    await client.close();
  }
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('CR-08 runner for agents: hostile programs', () => {
  it('ends a timed-out configuration whose child process keeps the output open, and that child too', async () => {
    // Like `npm test` starting a test runner: the configuration's own process starts another that shares its output.
    const pidFile = join(root, 'grandchild.pid');
    const script = [
      "const { spawn } = require('node:child_process');",
      "const c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'inherit', windowsHide: true });",
      `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(c.pid));`,
      'setTimeout(() => {}, 60000);',
    ].join(' ');
    const started = Date.now();
    const result = await withRunner([{ name: 'hang', command: ['node', '-e', script], cwd: '.' }], (client) =>
      client.callTool({ name: 'run_configuration', arguments: { name: 'hang', timeoutSeconds: 1 } }, undefined, { timeout: 40_000 }),
    );
    expect(result.structuredContent).toMatchObject({ name: 'hang', passed: false, timedOut: true });
    expect(Date.now() - started).toBeLessThan(20_000);
    const grandchild = Number(readFileSync(pidFile, 'utf8'));
    // taskkill and SIGKILL take a moment to land.
    const deadline = Date.now() + 5000;
    while (alive(grandchild) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    expect(alive(grandchild)).toBe(false);
  }, 60_000);

  it('keeps a character whose bytes arrive in two pieces', async () => {
    const script = "process.stdout.write(Buffer.from([0x63, 0x61, 0x66, 0xc3])); setTimeout(() => process.stdout.write(Buffer.from([0xa9, 0x0a])), 300);";
    const result = await withRunner([{ name: 'utf8', command: ['node', '-e', script], cwd: '.' }], (client) => client.callTool({ name: 'run_configuration', arguments: { name: 'utf8' } }));
    expect((result.structuredContent as { output: string }).output).toBe('café\n');
  }, 30_000);
});

describe('runArgv', () => {
  it('keeps a character whose bytes arrive in two pieces', async () => {
    const script = "process.stdout.write(Buffer.from([0x63, 0x61, 0x66, 0xc3])); setTimeout(() => process.stdout.write(Buffer.from([0xa9, 0x0a])), 300);";
    const res = await runArgv(['node', '-e', script], { cwd: root, resolve: () => ({ command: { command: process.execPath, args: [] }, env: {} }) });
    expect(res?.output).toBe('café\n');
  }, 30_000);
});

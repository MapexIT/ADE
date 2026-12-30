/**
 * CR-08: the runner for agents. A small stdio MCP server ADE hands to every session (unless switched off). It
 * offers the workspace's run configurations as tools and returns a structured result. It runs inside whatever
 * the agent runs in (the session's worktree and sandbox), and appends each result to a log ADE adds to the run
 * history after the turn.
 */
import { APP_VERSION } from '@ade/contracts';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { findOnPath, killTree, spawnCommand, toSpawnable } from '@ade/acp-client';
import { z } from 'zod';

interface RunnerConfig {
  name: string;
  command: string[];
  /** Relative to the worktree. */
  cwd: string;
}

const configs = JSON.parse(process.env.ADE_RUNNER_CONFIG ?? '[]') as RunnerConfig[];
const root = process.env.ADE_RUNNER_ROOT ?? process.cwd();
const log = process.env.ADE_RUNNER_LOG ?? null;
const TAIL = 20_000;

function run(config: RunnerConfig, timeoutSeconds: number): Promise<{ exitCode: number | null; durationMs: number; output: string; timedOut: boolean }> {
  const started = Date.now();
  const name = config.command[0]!;
  const path = /[\\/]/.test(name) ? name : findOnPath(name);
  const cmd = path ? toSpawnable(path, process.execPath) : null;
  if (!cmd) return Promise.resolve({ exitCode: null, durationMs: 0, output: `${name} was not found on the PATH.`, timedOut: false });
  return new Promise((resolve) => {
    let out = '';
    let timedOut = false;
    const child = spawnCommand({ command: cmd.command, args: [...cmd.args, ...config.command.slice(1)] }, {
      cwd: join(root, config.cwd || '.'),
      env: { ...process.env, CI: '1', FORCE_COLOR: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    // One decoder per stream, so a character whose bytes arrive in two chunks is not turned into two U+FFFD.
    const listen = (stream: NodeJS.ReadableStream | null) => {
      const decoder = new StringDecoder('utf8');
      stream?.on('data', (b: Buffer) => {
        out = (out + decoder.write(b)).slice(-TAIL * 4);
      });
      stream?.on('end', () => {
        out += decoder.end();
      });
    };
    listen(child.stdout);
    listen(child.stderr);
    let settled = false;
    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ exitCode, durationMs: Date.now() - started, output: out.slice(-TAIL), timedOut });
    };
    // The whole tree: `npm test` runs the test runner as a child, which would otherwise keep running (and keep the
    // output open, so the call would never return).
    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid) void killTree(child.pid);
      else child.kill();
    }, timeoutSeconds * 1000);
    child.on('error', (err) => {
      out += `\n${err.message}`;
      finish(null);
    });
    child.on('close', (code) => finish(code));
    // A child that outlives the program and holds its output open must not hold the result back for ever.
    child.on('exit', (code) => {
      setTimeout(() => finish(code), 2000).unref();
    });
  });
}

const server = new McpServer({ name: 'ade-runner', version: APP_VERSION });

server.registerTool(
  'list_configurations',
  { description: "List the repository's run, test and build configurations that run_configuration can run." },
  async () => ({
    content: [{ type: 'text', text: JSON.stringify(configs.map((c) => ({ name: c.name, command: c.command.join(' ') }))) }],
  }),
);

server.registerTool(
  'run_configuration',
  {
    description: 'Run one of the repository\'s configurations (see list_configurations) in this worktree and get its exit code, duration and output.',
    inputSchema: { name: z.string().describe('The configuration name'), timeoutSeconds: z.number().int().min(1).max(3600).optional() },
    outputSchema: { name: z.string(), passed: z.boolean(), exitCode: z.number().nullable(), durationMs: z.number(), timedOut: z.boolean(), output: z.string() },
  },
  async ({ name, timeoutSeconds }) => {
    const config = configs.find((c) => c.name === name);
    if (!config) {
      return { isError: true, content: [{ type: 'text', text: `No configuration called "${name}". Known: ${configs.map((c) => c.name).join(', ') || 'none'}.` }] };
    }
    const startedAt = new Date().toISOString();
    const r = await run(config, timeoutSeconds ?? 600);
    const result = { name, passed: r.exitCode === 0, exitCode: r.exitCode, durationMs: r.durationMs, timedOut: r.timedOut, output: r.output };
    if (log) {
      try {
        appendFileSync(log, `${JSON.stringify({ name, command: config.command, cwd: config.cwd, startedAt, endedAt: new Date().toISOString(), exitCode: r.exitCode, output: r.output })}\n`);
      } catch {
        // The history entry is a convenience; the agent still gets its result.
      }
    }
    return {
      structuredContent: result,
      content: [{ type: 'text', text: `${name}: ${result.passed ? 'passed' : r.timedOut ? 'timed out' : `failed (exit ${r.exitCode ?? 'none'})`} in ${r.durationMs} ms\n${r.output}` }],
    };
  },
);

// The main build output is CommonJS, which has no top-level await.
void server.connect(new StdioServerTransport());

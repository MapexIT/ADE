import { Readable, Writable } from 'node:stream';
import { client as acpClient, ndJsonStream, type InitializeResponse } from '@agentclientprotocol/sdk';
import { ADE_CLIENT_INFO } from './acp-session.ts';
import { killTree, spawnCommand, type Command } from './process.ts';
import type { ChildLike, LaunchWrapper } from './types.ts';

/** One conversation the agent's own CLI keeps, as `session/list` reports it. */
export interface ListedSession {
  sessionId: string;
  cwd: string;
  title: string | null;
  updatedAt: string | null;
}

/**
 * SR-10: asks an ACP agent for every conversation it keeps (`session/list`, ACP `sessionCapabilities.list`, without the
 * optional `cwd` filter: an agent compares that folder as written, so one spelt differently, a subfolder or another
 * worktree would be left out; the caller picks). An agent that refuses the unfiltered list is asked for `cwd`. Starts the agent, runs `initialize`, lists up to `maxPages` pages, then stops it. Opens no session and sends no
 * prompt. Returns null when the agent does not advertise listing. Verified 2026-11-27: claude-agent-acp 0.109,
 * codex-acp 2.8 and OpenCode 1.19 all advertise `list` and `loadSession`.
 */
export async function listAgentSessions(cmd: Command, env: Record<string, string>, cwd: string, opts: { maxPages?: number; timeoutMs?: number; wrapper?: LaunchWrapper } = {}): Promise<ListedSession[] | null> {
  // HI-17: on a remote machine the agent is started there, through the workspace's connection; folders go both ways.
  const wrapper = opts.wrapper?.spawn ? opts.wrapper : undefined;
  const child: ChildLike = wrapper ? wrapper.spawn!(cmd, { cwd, env, stdin: true }) : spawnCommand(cmd, { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] });
  const agentCwd = wrapper ? wrapper.toAgentPath(cwd) : cwd;
  const hostPath = (p: string) => (wrapper ? wrapper.toHostPath(p) : p);
  const stream = ndJsonStream(Writable.toWeb(child.stdin!) as WritableStream<Uint8Array>, Readable.toWeb(child.stdout!) as ReadableStream<Uint8Array>);
  const connection = acpClient({ name: 'ade' }).connect(stream);
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('The agent did not list its sessions in time.')), opts.timeoutMs ?? 30_000);
  });
  const exited = new Promise<never>((_, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => reject(new Error(`The agent exited (code ${code}) before listing its sessions.`)));
  });
  try {
    return await Promise.race([
      (async () => {
        const agent = connection.agent;
        const init: InitializeResponse = await agent.request('initialize', {
          protocolVersion: 1,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
          clientInfo: ADE_CLIENT_INFO,
        });
        const caps = init.agentCapabilities;
        if (!caps?.sessionCapabilities?.list || !caps.loadSession) return null;
        const out: ListedSession[] = [];
        let cursor: string | null | undefined;
        let filter: { cwd?: string } = {};
        for (let page = 0; page < (opts.maxPages ?? 40); page++) {
          const ask = () => agent.request('session/list', { ...filter, ...(cursor ? { cursor } : {}) });
          const res = await ask().catch((err: unknown) => {
            if (page > 0 || filter.cwd) throw err;
            filter = { cwd: agentCwd };
            return ask();
          });
          for (const s of res.sessions ?? []) out.push({ sessionId: s.sessionId, cwd: hostPath(s.cwd), title: s.title ?? null, updatedAt: s.updatedAt ?? null });
          cursor = res.nextCursor;
          if (!cursor) break;
        }
        return out;
      })(),
      timeout,
      exited,
    ]);
  } finally {
    clearTimeout(timer);
    (child as { removeAllListeners?(e: string): unknown }).removeAllListeners?.('exit');
    try {
      connection.close();
    } catch {
      // already closed
    }
    if (child.exitCode === null) {
      if (wrapper?.killTree) await wrapper.killTree(child);
      else if (child.pid) await killTree(child.pid);
    }
  }
}

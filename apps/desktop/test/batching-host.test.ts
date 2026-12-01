import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TRANSIENT_EVENTS, type SessionEvent } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { projectSession } from '@ade/session-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { TransientBatcher } from '../src/host/transient-batcher.ts';
import { removeTemp } from './cleanup.ts';

/**
 * OB-T00: the batcher wired as in `host/index.ts`, between the bus and the renderer, with the fake agent streaming
 * fast chunks and command output in several sessions at once. The renderer's view of the batched stream must equal
 * its view of every chunk.
 */

let root: string;
let repo: string;
let host: Host;

const ID = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-batch-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo, env: ID });
  host = createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });
});

afterEach(async () => {
  await host.dispose();
  removeTemp(root);
});

function waitFor<T>(check: () => T | undefined | null | false, timeoutMs = 30_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      const v = check();
      if (v) return resolve(v);
      if (Date.now() - started > timeoutMs) return reject(new Error('timed out waiting'));
      setTimeout(tick, 20);
    };
    tick();
  });
}

const words = (label: string, n: number) => Array.from({ length: n }, (_, i) => `${label}${i}`).join(' ');

describe('transient batching with the fake agent (OB-T00)', () => {
  it('gives the same timeline as every chunk, in order, across four streaming sessions', async () => {
    const raw: SessionEvent[] = [];
    const batched: SessionEvent[] = [];
    const batcher = new TransientBatcher((e) => batched.push(e));
    host.bus.on('session.event', (e) => raw.push(e));
    host.bus.on('session.event', (e) => batcher.push(e));

    const ws = await host.handlers['workspace.open']({ path: repo });
    const scripts = Array.from({ length: 4 }, (_, n) =>
      [
        `think ${words(`t${n}-`, 60)}`,
        `edit loud${n}.mjs for (let i = 0; i < 300; i++) console.log('line ' + i);`,
        `run "${process.execPath}" loud${n}.mjs`,
        `say ${words(`s${n}-`, 120)}`,
        'read README.md',
        `say ${words(`e${n}-`, 40)}`,
      ].join('\n'),
    );
    const sessions = await Promise.all(
      scripts.map((script) =>
        host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: [{ type: 'text', text: script }], permissionProfile: 'auto-edit', bringChanges: false }),
      ),
    );
    await waitFor(() => sessions.every((s) => host.repos.turns.list(s.id).length === 1 && host.repos.sessions.require(s.id).state === 'ready'), 60_000);
    batcher.dispose();

    for (const s of sessions) {
      const mine = (list: SessionEvent[]) => list.filter((e) => e.sessionId === s.id);
      const all = mine(raw);
      const merged = mine(batched);
      // The renderer folds the same view from the merged stream as from every chunk.
      expect(projectSession(merged)).toEqual(projectSession(all));
      // Every stored event reaches the renderer once, unchanged and in the same order.
      const stored = (list: SessionEvent[]) => list.filter((e) => !TRANSIENT_EVENTS.has(e.type));
      expect(stored(merged)).toEqual(stored(all));
      // Nothing streamed is lost: the merged text equals the joined chunks per message and per terminal.
      const text = (list: SessionEvent[]) =>
        list.map((e) => (e.type === 'command.output' ? `${e.terminalId}:${e.chunk}` : e.type === 'agent.message.chunk' || e.type === 'agent.thought.chunk' ? `${e.messageId}:${e.text}` : '')).join('');
      const byKey = (list: SessionEvent[]) => {
        const out = new Map<string, string>();
        for (const e of list) {
          if (e.type === 'command.output') out.set(`o:${e.terminalId}`, (out.get(`o:${e.terminalId}`) ?? '') + e.chunk);
          else if (e.type === 'agent.message.chunk' || e.type === 'agent.thought.chunk') out.set(`${e.type}:${e.messageId}`, (out.get(`${e.type}:${e.messageId}`) ?? '') + e.text);
        }
        return out;
      };
      expect(byKey(merged)).toEqual(byKey(all));
      expect(text(all).length).toBeGreaterThan(0);
      expect(all.some((e) => e.type === 'command.output')).toBe(true);
      // Each message's chunks arrive before its stored message, which arrives before the next tool call.
      merged.forEach((e, i) => {
        if (e.type !== 'agent.message.chunk' && e.type !== 'agent.thought.chunk') return;
        const final = merged.findIndex((x) => (x.type === 'agent.message' || x.type === 'agent.thought') && x.messageId === e.messageId);
        expect(final).toBeGreaterThan(i);
      });
      // And the stream really is smaller.
      expect(merged.length).toBeLessThan(all.length);
    }
    const transient = (list: SessionEvent[]) => list.filter((e) => TRANSIENT_EVENTS.has(e.type)).length;
    console.log(`[batching] transient events: ${transient(raw)} on the bus, ${transient(batched)} to the renderer`);
  }, 90_000);
});

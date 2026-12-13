import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

// UI-R6: Needs you shows how long each request has waited, from the item's createdAt. The time must be when the
// request started to wait, not when the list was last built (any other session's event rebuilds it).
let root: string;
let repo: string;
let host: Host;
const ID = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-inbox-waiting-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo, env: ID });
  host = createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });
});

afterEach(async () => {
  await host.dispose();
  removeTemp(root);
});

function waitFor<T>(check: () => T | undefined | null | false, timeoutMs = 20_000): Promise<T> {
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
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('Needs you waiting times', () => {
  it('keeps the time an approval and a question started to wait when the list is built again', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    const create = (prompt: string) => host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: [{ type: 'text', text: prompt }], permissionProfile: 'ask', bringChanges: false });
    await create('ask npm test\nhang');
    await create('form Go on? | Yes | No');
    const first = await waitFor(() => {
      const items = host.sessions.inbox().filter((i) => i.kind === 'permission' || i.kind === 'question');
      return items.length === 2 ? items : null;
    });
    await pause(50);
    host.sessions.refreshInbox();
    const again = host.sessions.inbox().filter((i) => i.kind === 'permission' || i.kind === 'question');
    for (const item of first) expect(again.find((i) => i.id === item.id)?.createdAt, item.kind).toBe(item.createdAt);
  }, 60_000);
});

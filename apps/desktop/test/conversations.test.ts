import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { isElided, projectSession, type OpenedSession, type TimelineItem } from '@ade/session-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let host: Host;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-conv-'));
  const repo = join(root, 'repo');
  await git(['init', '-q', '-b', 'main', repo], { cwd: root });
  await git(['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: repo });
  host = createHost({ userData: join(root, 'data'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });
  await host.handlers['workspace.open']({ path: repo });
});
afterEach(async () => {
  await host.dispose();
  removeTemp(root);
});

describe('WA-01 conversations in parts', () => {
  it('opens with every item, the older ones light, and brings them whole when asked, also after new events', async () => {
    const workspaceId = host.repos.workspaces.list()[0]!.id;
    const session = await host.handlers['sessions.create']({ workspaceId, agentId: 'fake', prompt: [{ type: 'text', text: 'say hi' }], permissionProfile: 'ask', bringChanges: false });
    // A long history: 200 finished commands with plenty of output each.
    for (let i = 0; i < 200; i++) {
      const terminalId = `t${i}`;
      host.repos.events.append({ sessionId: session.id, type: 'command.started', terminalId, command: `echo ${i}`, cwd: '/w' } as never);
      host.repos.events.append({ sessionId: session.id, type: 'command.exited', terminalId, output: `${i} `.repeat(400), truncated: false, exitCode: 0, signal: null, killed: false } as never);
    }
    const full = projectSession(host.repos.events.list(session.id)).items;
    const { opened } = (await host.handlers['sessions.open']({ sessionId: session.id })) as unknown as { opened: OpenedSession };
    expect(opened.view.items.map((i) => i.key)).toEqual(full.map((i) => i.key));
    const light = opened.view.items.filter(isElided).map((i) => i.key);
    expect(light.length).toBeGreaterThan(50);
    const asked = (await host.handlers['sessions.items']({ sessionId: session.id, keys: light.slice(0, 3) })) as TimelineItem[];
    expect(asked).toEqual(full.filter((i) => light.slice(0, 3).includes(i.key)));
    // A later event is folded into what is kept, not lost.
    host.repos.events.append({ sessionId: session.id, type: 'command.exited', terminalId: 't0', output: 'again', truncated: false, exitCode: 1, signal: null, killed: false } as never);
    const again = (await host.handlers['sessions.items']({ sessionId: session.id, keys: ['cmd:t0'] })) as TimelineItem[];
    expect(again[0]).toMatchObject({ output: 'again', exitCode: 1 });
    expect(() => host.handlers['sessions.items']({ sessionId: 'nope', keys: [] })).toThrow('Unknown session');
  });
});

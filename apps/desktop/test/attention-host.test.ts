import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ATTENTION_WINDOW_SETTING, NOTIFICATIONS_MUTED_SETTING, type AttentionStatus } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import type { HostEvents } from '../src/host/bus.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let host: Host;
let delivered: HostEvents['notify.deliver'][];
let statuses: AttentionStatus[];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ade-attention-host-'));
  host = createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });
  delivered = [];
  statuses = [];
  host.bus.on('notify.deliver', (n) => delivered.push(n));
  host.bus.on('attention.changed', (s) => statuses.push(s));
});
afterEach(async () => {
  await host.dispose();
  removeTemp(root);
});

describe('AP-17 attention windows in the host', () => {
  it('is off by default: everything goes on at once', async () => {
    host.bus.emit('notify', { sessionId: 's1', kind: 'turn-finished', title: 'Session finished a turn', body: 'Fix it' });
    expect(delivered.map((n) => n.title)).toEqual(['Session finished a turn']);
    expect(await host.handlers['attention.status']({})).toMatchObject({ minutes: 0, nextAt: null, held: 0 });
  });

  it('holds non-blocking ones, lets blocking ones through, and delivers one summary with the items in the drawer', async () => {
    await host.handlers['settings.set']({ key: ATTENTION_WINDOW_SETTING, value: 30 });
    expect(statuses.at(-1)).toMatchObject({ minutes: 30, held: 0 });
    expect(statuses.at(-1)!.nextAt).not.toBeNull();
    host.bus.emit('notify', { sessionId: 's1', kind: 'turn-finished', title: 'Session finished a turn', body: 'Fix it' });
    host.bus.emit('notify', { sessionId: '', kind: 'pull-request', title: 'Your pull request was merged', body: '#7', target: 'inbox', openUrl: 'https://github.com/o/r/pull/7' });
    host.bus.emit('notify', { sessionId: 's1', kind: 'permission', title: 'The agent needs your approval', body: 'npm test' });
    host.bus.emit('notify', { sessionId: 's1', title: 'No kind', body: '' });
    expect(delivered.map((n) => n.title)).toEqual(['The agent needs your approval', 'No kind']);
    expect((await host.handlers['notices.list']({})).map((n) => n.title)).toEqual(['No kind', 'The agent needs your approval']);
    expect(await host.handlers['attention.status']({})).toMatchObject({ held: 2, summary: '2 updates: 1 session finished, 1 pull request changed' });

    const after = await host.handlers['attention.deliver']({});
    expect(after.held).toBe(0);
    expect(delivered.at(-1)).toMatchObject({ title: '2 updates', body: '1 session finished, 1 pull request changed', target: 'notices', summary: true });
    const list = await host.handlers['notices.list']({});
    expect(list.map((n) => [n.title, n.seen, n.openUrl])).toEqual([
      ['Your pull request was merged', false, 'https://github.com/o/r/pull/7'],
      ['Session finished a turn', false, null],
      ['No kind', true, null],
      ['The agent needs your approval', true, null],
    ]);
  });

  it('is separate from mute: muted, held items still wait, and are then new in the drawer', async () => {
    host.repos.settings.set(NOTIFICATIONS_MUTED_SETTING, true);
    await host.handlers['settings.set']({ key: ATTENTION_WINDOW_SETTING, value: 15 });
    host.bus.emit('notify', { sessionId: 's1', kind: 'turn-finished', title: 'Done', body: '' });
    expect(await host.handlers['notices.list']({})).toEqual([]);
    await host.handlers['settings.set']({ key: ATTENTION_WINDOW_SETTING, value: 0 });
    expect((await host.handlers['notices.list']({})).map((n) => [n.title, n.seen])).toEqual([['Done', false]]);
    expect(delivered.at(-1)).toMatchObject({ title: '1 update', summary: true });
  });

  it('refuses a period that is not offered', async () => {
    await expect(async () => host.handlers['settings.set']({ key: ATTENTION_WINDOW_SETTING, value: 45 })).rejects.toThrow(/not saved/);
  });
});

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitHubOpenUrl, NOTIFICATIONS_MUTED_SETTING, type Notice } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { NoticeStore, NOTICE_LIMIT } from '../src/host/notices.ts';
import { ago, arrivals } from '../src/renderer/src/lib/notice-words.ts';
import { seenKey, unseenCount } from '../src/renderer/src/lib/inbox-seen.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let host: Host;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ade-notices-'));
  host = createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });
});
afterEach(async () => {
  await host.dispose();
  removeTemp(root);
});

describe('AP-15 notifications drawer', () => {
  it('keeps every notification, newest first, and says when the list changed', async () => {
    const changes: Notice[][] = [];
    host.bus.on('notices.changed', (l) => changes.push(l));
    host.repos.settings.set(NOTIFICATIONS_MUTED_SETTING, true);
    host.bus.emit('notify', { sessionId: 's1', title: 'Turn finished', body: 'Fix the parser' });
    host.bus.emit('notify', { sessionId: '', title: 'Review requested', body: '#12', target: 'inbox', reviewUrl: 'https://github.com/o/r/pull/12' });
    const list = await host.handlers['notices.list']({});
    expect(list.map((n) => [n.title, n.sessionId, n.reviewUrl, n.seen])).toEqual([
      ['Review requested', null, 'https://github.com/o/r/pull/12', false],
      ['Turn finished', 's1', null, false],
    ]);
    expect(changes).toHaveLength(2);
    await host.handlers['notices.seen']({ ids: [list[1]!.id] });
    expect((await host.handlers['notices.list']({})).map((n) => n.seen)).toEqual([false, true]);
    await host.handlers['notices.delete']({ ids: [list[0]!.id] });
    expect((await host.handlers['notices.list']({})).map((n) => n.title)).toEqual(['Turn finished']);
    await host.handlers['notices.delete']({ ids: 'all' });
    expect(await host.handlers['notices.list']({})).toEqual([]);
  });

  it('AP-16: keeps the GitHub page a pull request notice is about, apart from review requests, and nothing but a GitHub page', async () => {
    const url = 'https://github.com/o/r/pull/7';
    host.bus.emit('notify', { sessionId: '', title: 'Your pull request was merged', body: '#7', target: 'inbox', openUrl: url });
    host.bus.emit('notify', { sessionId: '', title: 'Odd', body: '', target: 'inbox', openUrl: 'https://evil.example/github.com' });
    const list = await host.handlers['notices.list']({});
    expect(list.map((n) => [n.title, n.openUrl, n.reviewUrl])).toEqual([
      ['Odd', null, null],
      ['Your pull request was merged', url, null],
    ]);
    expect(gitHubOpenUrl(url)).toBe(url);
    for (const bad of ['http://github.com/o/r', 'https://github.com.evil.example/o', 'https://user@github.com/o/r', 'javascript:alert(1)', 'https://github.com/', 42]) expect(gitHubOpenUrl(bad)).toBeNull();
  });

  it('keeps a notification that went to the desktop as seen, so muting later shows no pile of new ones', async () => {
    host.bus.emit('notify', { sessionId: '', title: 'On the desktop', body: '', target: 'inbox' });
    host.repos.settings.set(NOTIFICATIONS_MUTED_SETTING, true);
    host.bus.emit('notify', { sessionId: '', title: 'In the drawer', body: '', target: 'inbox' });
    expect((await host.handlers['notices.list']({})).map((n) => [n.title, n.seen])).toEqual([
      ['In the drawer', false],
      ['On the desktop', true],
    ]);
  });

  it('keeps nothing from a notification that comes after the host shut down', async () => {
    const late = createHost({ userData: join(root, 'late'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });
    await late.dispose();
    const failed = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      late.bus.emit('notify', { sessionId: '', title: 'Late', body: '', target: 'inbox' });
      expect(failed).not.toHaveBeenCalled();
    } finally {
      failed.mockRestore();
    }
  });

  it('deletes notifications older than 30 days, and keeps at most the newest 500', () => {
    const store = new NoticeStore(host.repos.db);
    const now = Date.parse('2026-12-18T12:00:00Z');
    store.add({ title: 'Old', body: '' }, new Date(now - 31 * 86_400_000).toISOString());
    store.add({ title: 'Recent', body: '' }, new Date(now - 29 * 86_400_000).toISOString());
    expect(store.prune(now)).toBe(true);
    expect(store.list().map((n) => n.title)).toEqual(['Recent']);
    expect(store.prune(now)).toBe(false);
    for (let i = 0; i < NOTICE_LIMIT + 5; i++) store.add({ title: `n${i}`, body: '' });
    expect(store.list()).toHaveLength(NOTICE_LIMIT);
    expect(store.list()[0]!.title).toBe(`n${NOTICE_LIMIT + 4}`);
  });

  it('finds what arrived, counts what is unseen and says how long ago, in words', () => {
    const n = (id: number) => ({ id, at: '', title: '', body: '', sessionId: null, reviewUrl: null, openUrl: null, seen: false });
    expect(arrivals([n(1), n(2)], [n(3), n(2)]).map((x) => x.id)).toEqual([3]);
    // A deletion is not an arrival.
    expect(arrivals([n(1), n(2)], [n(1)])).toEqual([]);
    expect(unseenCount(['a', 'b', 'c'], new Set(['b']))).toBe(2);
    // A newer review on a pull request already seen is new again; the same review is not.
    const reviewed = { id: 'reviewed:https://github.com/o/r/pull/1', title: '#1 Fix', reviewKey: 'https://github.com/o/r/pull/1@t1' };
    const seen = new Set([seenKey(reviewed)]);
    expect(unseenCount([seenKey(reviewed)], seen)).toBe(0);
    expect(unseenCount([seenKey({ ...reviewed, reviewKey: 'https://github.com/o/r/pull/1@t2' })], seen)).toBe(1);
    expect(seenKey({ id: 'p1', title: 'Allow npm test?' })).not.toBe(seenKey({ id: 'p1', title: 'Allow git push?' }));
    const now = Date.parse('2026-12-18T12:00:00Z');
    expect(ago('2026-12-18T11:59:30Z', now)).toBe('just now');
    expect(ago('2026-12-18T11:45:00Z', now)).toBe('15 min ago');
    expect(ago('2026-12-18T09:00:00Z', now)).toBe('3 h ago');
    expect(ago('2026-12-17T10:00:00Z', now)).toBe('yesterday');
    expect(ago('2026-12-08T12:00:00Z', now)).toBe('10 days ago');
  });
});

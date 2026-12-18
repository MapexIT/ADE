import { describe, expect, it } from 'vitest';
import { unreadSettings } from '../src/renderer/src/lib/settings-loads.ts';

describe('Settings loads', () => {
  it('waits for every load and names the settings that could not be read', async () => {
    const unread = await unreadSettings([
      { key: 'limits', done: Promise.resolve({ value: 1 }) },
      { key: 'loops', done: Promise.reject(new Error('host gone')) },
      { key: 'quota.settings.get', done: Promise.reject(new Error('host gone')) },
    ]);
    expect([...unread]).toEqual(['loops', 'quota.settings.get']);
  });

  it('names none when every load arrives', async () => {
    expect((await unreadSettings([{ key: 'limits', done: Promise.resolve(null) }])).size).toBe(0);
  });
});

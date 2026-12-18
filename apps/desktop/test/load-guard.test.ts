import { describe, expect, it } from 'vitest';
import { keepsLoad } from '../src/renderer/src/lib/load-guard.ts';

describe('a late session load', () => {
  const s = { id: 's1', workspaceId: 'A' };

  it('is kept for the open workspace', () => {
    expect(keepsLoad({ workspaceId: 'A', sessions: { s1: {} } }, s, true)).toBe(true);
    // A session just created may be opened before the list hears of it.
    expect(keepsLoad({ workspaceId: 'A', sessions: {} }, s, false)).toBe(true);
  });

  it('is dropped when the user switched to another workspace meanwhile', () => {
    expect(keepsLoad({ workspaceId: 'B', sessions: {} }, s, true)).toBe(false);
    expect(keepsLoad({ workspaceId: null, sessions: {} }, s, false)).toBe(false);
  });

  it('is dropped when the session was removed meanwhile', () => {
    expect(keepsLoad({ workspaceId: 'A', sessions: {} }, s, true)).toBe(false);
  });
});

import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/renderer/src/lib/bridge.ts', () => ({ host: { call: vi.fn(), on: vi.fn(() => () => undefined) }, pty: { call: vi.fn(), on: vi.fn(() => () => undefined) } }));

import { host } from '../src/renderer/src/lib/bridge.ts';
import { createPage, renamePage, useOwnPages } from '../src/renderer/src/lib/own-pages.ts';

describe('PL-19: saving your own pages', () => {
  it('two quick changes both stay: each saves on top of the one before', async () => {
    const stored: unknown[] = [];
    // The first save is slow, so the second starts while it is still on its way.
    let slow = true;
    vi.mocked(host.call).mockImplementation((async (_m: string, input: { value: unknown }) => {
      const wait = slow ? 30 : 0;
      slow = false;
      await new Promise((r) => setTimeout(r, wait));
      stored.push(input.value);
      return { ok: true };
    }) as never);
    useOwnPages.setState({ pages: [{ id: 'pold', name: 'Old' }], loaded: true });
    await Promise.all([createPage('New'), renamePage('pold', 'Renamed')]);
    const names = useOwnPages.getState().pages.map((p) => p.name);
    expect(names).toEqual(['Renamed', 'New']);
    expect((stored.at(-1) as { name: string }[]).map((p) => p.name)).toEqual(['Renamed', 'New']);
  });
});

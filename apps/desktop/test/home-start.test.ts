import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/renderer/src/lib/bridge.ts', () => ({ host: { call: vi.fn(), on: vi.fn(() => () => undefined) }, pty: { call: vi.fn(), on: vi.fn(() => () => undefined) } }));

import { HOME_PAGE_SETTING } from '@ade/contracts';
import { host } from '../src/renderer/src/lib/bridge.ts';

const call = vi.mocked(host.call);

/** The settings read resolves only when `release` is called. */
function holdSettings(home: string) {
  let release = () => undefined as void;
  const gate = new Promise<void>((r) => (release = r));
  call.mockImplementation((async (_method: string, input: { key: string }) => {
    await gate;
    return { value: input.key === HOME_PAGE_SETTING ? home : [] };
  }) as never);
  return () => release();
}

describe('PL-20: opening the home page at start', () => {
  beforeEach(() => {
    vi.resetModules();
    call.mockReset();
  });

  it('opens the home page when the user has not gone anywhere', async () => {
    const release = holdSettings('observe');
    const { openHomeAtStart } = await import('../src/renderer/src/lib/home-page.ts');
    const { useStore } = await import('../src/renderer/src/lib/store.ts');
    const opening = openHomeAtStart();
    release();
    await opening;
    expect(useStore.getState().tab).toBe('observe');
  });

  it('leaves the user where they went while the settings loaded', async () => {
    const release = holdSettings('observe');
    const { openHomeAtStart } = await import('../src/renderer/src/lib/home-page.ts');
    const { useStore } = await import('../src/renderer/src/lib/store.ts');
    const opening = openHomeAtStart();
    useStore.getState().setTab('plan');
    release();
    await opening;
    expect(useStore.getState().tab).toBe('plan');
  });
});

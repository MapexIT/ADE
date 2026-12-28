import { describe, expect, it, vi } from 'vitest';

vi.stubGlobal('window', { addEventListener: () => undefined, ade: { onMainEvent: () => () => undefined, main: async () => ({}), platform: 'linux' } });
const { host, isReplacedConnection } = await import('../src/renderer/src/lib/bridge.ts');

/** A port that never answers, and keeps what it was asked. */
function port() {
  const asked: string[] = [];
  const p = { postMessage: (m: { method?: string }) => void (m.method && asked.push(m.method)), addEventListener: () => undefined, removeEventListener: () => undefined, start: () => undefined };
  return { asked, port: p as unknown as MessagePort };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('a connection replaced at start-up', () => {
  it('asks again for what was only read, and never repeats a change', async () => {
    const [a, b] = [port(), port()];
    host.attach(a.port);
    void host.call('settings.get', { key: 'pages.own' });
    const change = host.call('settings.set', { key: 'pages.own', value: [] }).catch((e: unknown) => e);
    await tick();
    expect(a.asked).toEqual(expect.arrayContaining(['settings.get', 'settings.set']));
    host.attach(b.port);
    await tick();
    expect(b.asked.filter((m) => m.startsWith('settings.'))).toEqual(['settings.get']);
    expect(isReplacedConnection(await change)).toBe(true);
  });
});

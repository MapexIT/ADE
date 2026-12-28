import type { BulkRun } from '@ade/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const bridge = vi.hoisted(() => ({ answers: {} as Record<string, unknown>, up: [] as ((up: boolean) => void)[] }));
vi.mock('../src/renderer/src/lib/bridge.ts', () => ({
  host: {
    call: (method: string) => (method in bridge.answers ? Promise.resolve(bridge.answers[method]) : new Promise(() => undefined)),
    on: () => () => undefined,
    onConnection: (l: (up: boolean) => void) => {
      bridge.up.push(l);
      return () => undefined;
    },
  },
  pty: { call: () => new Promise(() => undefined), on: () => () => undefined, onConnection: () => () => undefined },
  onMain: () => () => undefined,
  isReplacedConnection: () => false,
}));

const { useStore } = await import('../src/renderer/src/lib/store.ts');
const { openSession } = await import('../src/renderer/src/lib/open-session.ts');
const { useBulk } = await import('../src/renderer/src/lib/bulk.ts');

beforeEach(() => {
  bridge.answers = {};
  useStore.setState({ workspaceId: 'a', selectedSessionId: 'mine', tab: 'plan' });
});

describe('opening a session of another repository', () => {
  it('shows nothing of it when the user stays in this one', async () => {
    useStore.setState({ selectWorkspace: async () => undefined }); // Cancel on "unsaved changes"
    await openSession('theirs', 'b');
    expect(useStore.getState()).toMatchObject({ workspaceId: 'a', selectedSessionId: 'mine', tab: 'plan' });
  });

  it('shows it once its repository is open', async () => {
    useStore.setState({ selectWorkspace: async (id: string) => useStore.setState({ workspaceId: id }) });
    await openSession('theirs', 'b');
    expect(useStore.getState()).toMatchObject({ workspaceId: 'b', selectedSessionId: 'theirs', tab: 'sessions' });
  });
});

describe('opening a session whose repository nobody named', () => {
  it('asks where it lives, and opens that repository', async () => {
    bridge.answers['sessions.brief'] = { session: { workspaceId: 'b' } };
    useStore.setState({ selectWorkspace: async (id: string) => useStore.setState({ workspaceId: id }) });
    expect(await openSession('theirs')).toBe(true);
    expect(useStore.getState()).toMatchObject({ workspaceId: 'b', selectedSessionId: 'theirs' });
  });

  it('opens nothing for one that is gone', async () => {
    bridge.answers['sessions.brief'] = null;
    expect(await openSession('gone')).toBe(false);
    expect(useStore.getState()).toMatchObject({ workspaceId: 'a', selectedSessionId: 'mine', tab: 'plan' });
  });
});

describe('what is kept live over a restart of the host', () => {
  it('a failed read keeps what is shown, and a new read replaces it', async () => {
    const run = (status: string) => ({ id: 'r', workspaceId: 'a', status }) as unknown as BulkRun;
    bridge.answers['bulk.list'] = [run('running')];
    await useBulk.getState().load('a');
    bridge.answers['bulk.list'] = Promise.reject(new Error('gone'));
    await useBulk.getState().load('a', true);
    expect(useBulk.getState().runs.r).toMatchObject({ status: 'running' });
    bridge.answers['bulk.list'] = [run('stopped')];
    await useBulk.getState().load('a', true);
    expect(useBulk.getState().runs.r).toMatchObject({ status: 'stopped' });
  });
});

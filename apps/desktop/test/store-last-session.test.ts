import { openedSession } from '@ade/session-core';
import type { Session } from '@ade/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const call = vi.fn();
vi.mock('../src/renderer/src/lib/bridge.ts', () => ({ host: { call, on: vi.fn(() => () => undefined) }, pty: { call: vi.fn() } }));

const { useStore, lastSessionKey } = await import('../src/renderer/src/lib/store.ts');

const make = (id: string) => ({ id, workspaceId: 'w1', agentId: 'fake', title: id, state: 'idle' }) as unknown as Session;
// sessions.list answers newest first.
const list = [make('newest'), make('older'), make('oldest')];

describe('reopening the last session after a restart', () => {
  let settings: Record<string, unknown>;
  beforeEach(() => {
    settings = {};
    call.mockReset();
    call.mockImplementation((method: string, input: { key?: string; value?: unknown; sessionId?: string }) => {
      if (method === 'sessions.list') return Promise.resolve(list);
      if (method === 'settings.get') return Promise.resolve({ value: settings[input.key ?? ''] ?? null });
      if (method === 'settings.set') {
        settings[input.key ?? ''] = input.value;
        return Promise.resolve({ ok: true });
      }
      if (method === 'sessions.open') return Promise.resolve({ session: make(input.sessionId ?? ''), turns: [], queued: [], opened: openedSession([]) });
      return Promise.resolve([]);
    });
    useStore.setState({ workspaceId: null, sessions: {}, views: {}, selectedSessionId: null });
  });

  it('selects the session the user last had open, not the newest', async () => {
    await useStore.getState().selectWorkspace('w1');
    useStore.getState().selectSession('older');
    expect(settings[lastSessionKey('w1')]).toBe('older');
    // A restart: a fresh store state that selects the workspace again.
    useStore.setState({ workspaceId: null, sessions: {}, views: {}, selectedSessionId: null });
    await useStore.getState().selectWorkspace('w1');
    expect(useStore.getState().selectedSessionId).toBe('older');
    expect(call).toHaveBeenCalledWith('sessions.open', { sessionId: 'older' });
  });

  it('keeps the selected session when the workspace that is open is chosen again', async () => {
    await useStore.getState().selectWorkspace('w1');
    useStore.getState().selectSession('older');
    // A page of the user's selects without storing it as the last one of Sessions.
    useStore.setState({ page: 'mine' });
    useStore.getState().selectSession('oldest');
    await useStore.getState().selectWorkspace('w1');
    expect(useStore.getState().selectedSessionId).toBe('oldest');
    useStore.setState({ page: null });
  });

  it('falls back to the newest session when the remembered one is gone', async () => {
    settings[lastSessionKey('w1')] = 'deleted';
    await useStore.getState().selectWorkspace('w1');
    expect(useStore.getState().selectedSessionId).toBe('newest');
  });
});

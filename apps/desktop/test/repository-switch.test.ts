import type { PromptBox, Session } from '@ade/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const call = vi.fn();
vi.mock('../src/renderer/src/lib/bridge.ts', () => ({ host: { call, on: vi.fn(() => () => undefined) }, pty: { call: vi.fn() }, main: vi.fn(() => Promise.resolve(null)) }));

const { useStore } = await import('../src/renderer/src/lib/store.ts');
const { setUnsaved } = await import('../src/renderer/src/lib/unsaved.ts');
const { useComposer } = await import('../src/renderer/src/lib/composer.ts');

const none: Session[] = [];

describe('the editor when the repository changes (ED-01)', () => {
  beforeEach(() => {
    call.mockReset();
    call.mockImplementation((method: string) => Promise.resolve(method === 'sessions.list' ? none : method === 'settings.get' ? { value: null } : []));
    setUnsaved('editor', null);
    useStore.setState({ workspaceId: 'a', sessions: {}, views: {}, selectedSessionId: null, confirm: null, editor: { path: '/a/x.ts', sessionId: null }, editorDirty: false });
  });

  it('shows no file of the repository before, and has its own again on the way back', async () => {
    await useStore.getState().selectWorkspace('b');
    expect(useStore.getState().editor).toBeNull();
    await useStore.getState().selectWorkspace('a');
    expect(useStore.getState().editor?.path).toBe('/a/x.ts');
  });

  it('asks before unsaved text is lost; Cancel stays', async () => {
    const discard = vi.fn();
    setUnsaved('editor', { kind: 'file', name: 'x.ts', save: null, discard });
    useStore.setState({ editorDirty: true });
    const stays = useStore.getState().selectWorkspace('b');
    expect(useStore.getState().confirm?.body).toContain('x.ts');
    useStore.getState().confirm?.onCancel?.();
    await stays;
    expect(useStore.getState()).toMatchObject({ workspaceId: 'a', editorDirty: true });
    const goes = useStore.getState().selectWorkspace('b');
    void useStore.getState().confirm?.onConfirm();
    await goes;
    expect(discard).toHaveBeenCalled();
    expect(useStore.getState()).toMatchObject({ workspaceId: 'b', editor: null, editorDirty: false });
  });
});

describe('the prompt board around an import (GN-02)', () => {
  it('saves what waits first, then shows and keeps the imported boxes', async () => {
    const box = (id: string) => ({ id, text: id }) as unknown as PromptBox;
    let stored = [box('old')];
    call.mockImplementation((method: string, input: { boxes?: PromptBox[] }) => {
      if (method === 'promptBoard.save') stored = input.boxes!;
      return Promise.resolve(method === 'promptBoard.get' ? stored : { ok: true });
    });
    const board = useComposer.getState();
    await board.loadBoard('w');
    board.updateBoard('w', (b) => [...b, box('typed')]);
    await board.aroundBoard('w', async () => void (stored = [...stored, box('imported')]));
    const ids = () => useComposer.getState().boards['w']!.map((b) => b.id);
    expect(ids()).toEqual(['old', 'typed', 'imported']);
    board.updateBoard('w', (b) => [...b, box('after')]);
    expect(ids()).toEqual(['old', 'typed', 'imported', 'after']);
  });
});

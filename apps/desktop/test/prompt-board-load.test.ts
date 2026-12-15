import type { PromptBox } from '@ade/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

const call = vi.fn();
vi.mock('../src/renderer/src/lib/bridge.ts', () => ({ host: { call, on: vi.fn(() => () => undefined) }, pty: { call: vi.fn() } }));

const { useComposer } = await import('../src/renderer/src/lib/composer.ts');

const box = (id: string, y = 0): PromptBox => ({ id, title: '', text: id, x: 0, y, w: 280, h: 168, selected: true });

afterEach(() => {
  vi.useRealTimers();
  call.mockReset();
});

describe('GN-02 the shared board while it loads', () => {
  it('a box added before the stored board arrived joins it; the stored boxes are not overwritten', async () => {
    vi.useFakeTimers();
    let answer!: (boxes: PromptBox[]) => void;
    call.mockImplementation((method: string) => (method === 'promptBoard.get' ? new Promise<PromptBox[]>((r) => (answer = r)) : Promise.resolve({ ok: true })));
    const loading = useComposer.getState().loadBoard('w1');
    useComposer.getState().updateBoard('w1', (all) => [...all, box('new', 400)]);
    answer([box('kept-1'), box('kept-2', 200)]);
    await loading;
    await vi.waitFor(() => expect(useComposer.getState().boards.w1?.map((b) => b.id)).toEqual(['kept-1', 'kept-2', 'new']));
    await vi.advanceTimersByTimeAsync(1000);
    const saves = call.mock.calls.filter(([m]) => m === 'promptBoard.save');
    expect(saves.at(-1)?.[1]).toMatchObject({ workspaceId: 'w1', boxes: [{ id: 'kept-1' }, { id: 'kept-2' }, { id: 'new' }] });
    expect(saves.every(([, input]) => (input as { boxes: PromptBox[] }).boxes.some((b) => b.id === 'kept-1'))).toBe(true);
  });
});

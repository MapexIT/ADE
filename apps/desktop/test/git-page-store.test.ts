import { beforeEach, describe, expect, it, vi } from 'vitest';

const call = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => vi.fn());
vi.mock('../src/renderer/src/lib/bridge.ts', () => ({ host: { call, on: () => () => undefined }, main: {} }));
vi.mock('../src/renderer/src/lib/store.ts', () => ({ useStore: { getState: () => ({ toast }) } }));
import { openForm, useGitPage } from '../src/renderer/src/lib/git-page.ts';
import { discardForm } from '../src/renderer/src/components/git/forms.ts';

const page = () => useGitPage.getState();
const settled = () => new Promise((r) => setTimeout(r, 0));

/** HI-18: an action, its dialog and its next steps stay with the folder they were started in. */
describe('HI-18 the folder the Git page works in', () => {
  beforeEach(async () => {
    call.mockReset().mockImplementation((_m: string, p: { worktree: string | null }) => Promise.resolve({ worktree: p.worktree ?? '/repo', head: null, worktrees: [] }));
    page().open('ws');
    page().workIn(null);
    await settled();
  });

  it('cannot change while an action runs', async () => {
    let finish!: (r: unknown) => void;
    call.mockImplementationOnce(() => new Promise((r) => (finish = r)));
    const going = page().run({ kind: 'switch', branch: 'b' });
    page().workIn('/other');
    expect(page().worktree).toBeNull();
    expect(toast).toHaveBeenCalled();
    finish({ status: 'failed', message: 'no', commands: [], output: '', conflicts: [], undoId: null });
    await going;
    expect(page().last?.op).toEqual({ kind: 'switch', branch: 'b' });
    page().workIn('/other');
    expect(page()).toMatchObject({ worktree: '/other', last: null });
  });

  it('closes an open dialog when its worktree is gone, rather than act on the checkout', async () => {
    page().workIn('/other');
    await settled();
    openForm(discardForm(['a.txt']));
    call.mockRejectedValueOnce(new Error('That folder is not a worktree of this repository any more.'));
    await page().load();
    expect(page()).toMatchObject({ worktree: null, tool: null });
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canSaveAll, joinNames, leavesPlan, listUnsaved, onUnsavedChange, saveAll, setUnsaved, unsavedItems, unsavedLabel, unsavedSummary, type UnsavedItem } from '../src/renderer/src/lib/unsaved.ts';

const mainCall = vi.fn((..._args: unknown[]) => Promise.resolve({ ok: true }));
vi.mock('../src/renderer/src/lib/bridge.ts', () => ({
  host: { call: vi.fn(() => Promise.resolve([])), on: vi.fn(() => () => undefined) },
  pty: { call: vi.fn() },
  main: (...args: unknown[]) => mainCall(...args),
  onMain: vi.fn(() => () => undefined),
}));
const { useStore } = await import('../src/renderer/src/lib/store.ts');
const { askBeforeLeaving } = await import('../src/renderer/src/lib/leave-guard.ts');
const { host } = await import('../src/renderer/src/lib/bridge.ts');

const file = (name: string, save: UnsavedItem['save'] = () => Promise.resolve(true)): UnsavedItem => ({ id: `f:${name}`, kind: 'file', name, save });
const plan = (name: string, save: UnsavedItem['save'] = () => Promise.resolve(true)): UnsavedItem => ({ id: `p:${name}`, kind: 'plan', name, save });

describe('PL-05 unsaved work: aggregation and wording', () => {
  it('lists files before plans and names them in words', () => {
    const items = unsavedItems([plan('Checkout'), file('login.ts'), file('a.md')]);
    expect(items.map((i) => i.name)).toEqual(['login.ts', 'a.md', 'Checkout']);
    expect(unsavedLabel(items[2]!)).toBe('the plan "Checkout"');
    expect(unsavedLabel({ kind: 'plan', name: '  ' })).toBe('the plan "Untitled plan"');
    expect(unsavedSummary(items)).toBe('You have unsaved changes in login.ts, a.md and the plan "Checkout".');
    expect(unsavedSummary([file('x.ts')])).toBe('You have unsaved changes in x.ts.');
    expect(joinNames(['a', 'b'])).toBe('a and b');
  });

  it('offers Save all only when every item can be saved', () => {
    expect(canSaveAll([file('a'), plan('P')])).toBe(true);
    expect(canSaveAll([file('a'), plan('P', null)])).toBe(false);
    expect(canSaveAll([])).toBe(false);
  });

  it('saveAll stops at the first item that does not save', async () => {
    const later = vi.fn(() => Promise.resolve(true));
    expect(await saveAll([file('a', () => Promise.resolve(false)), file('b', later)])).toBe(false);
    expect(later).not.toHaveBeenCalled();
    expect(await saveAll([file('a'), plan('P', () => Promise.reject(new Error('x')))])).toBe(false);
    expect(await saveAll([file('a'), plan('P')])).toBe(true);
  });

  it('knows which changes drop a plan draft: leaving the Plan page or switching workspace', () => {
    expect(leavesPlan({ tab: 'plan', workspaceId: 'w1' }, { tab: 'sessions' })).toBe('page');
    expect(leavesPlan({ tab: 'plan', workspaceId: 'w1' }, { tab: 'plan' })).toBeNull();
    expect(leavesPlan({ tab: 'plan', workspaceId: 'w1' }, { workspaceId: 'w2' })).toBe('workspace');
    expect(leavesPlan({ tab: 'plan', workspaceId: 'w1' }, { workspaceId: 'w1', tab: 'plan' })).toBeNull();
    expect(leavesPlan({ tab: 'sessions', workspaceId: 'w1' }, { tab: 'review' })).toBeNull();
    expect(leavesPlan({ tab: 'workflows', workspaceId: 'w1' }, { tab: 'plan' })).toBe('page');
    expect(leavesPlan({ tab: 'plan', workspaceId: 'w1' }, { confirm: null } as never)).toBeNull();
  });

  it('the registry tells listeners what is unsaved, and only on a real change', () => {
    const seen: string[][] = [];
    const off = onUnsavedChange((items) => seen.push(items.map((i) => i.name)));
    setUnsaved('plan', { kind: 'plan', name: 'Checkout', save: null });
    setUnsaved('editor', { kind: 'file', name: 'a.ts', save: null });
    setUnsaved('other', null); // never registered: no news
    setUnsaved('editor', null);
    setUnsaved('plan', null);
    off();
    expect(seen).toEqual([['Checkout'], ['a.ts', 'Checkout'], ['Checkout'], []]);
    expect(listUnsaved()).toEqual([]);
  });
});

describe('PL-08 leaving the Plan page or the workspace with an unsaved plan asks first', () => {
  beforeEach(() => {
    useStore.setState({ tab: 'plan', workspaceId: 'w1', confirm: null });
  });
  afterEach(() => {
    setUnsaved('plan', null);
    setUnsaved('editor', null);
    vi.mocked(host.call).mockClear();
    mainCall.mockClear();
  });

  it('a page change waits for the answer: Cancel stays, Discard leaves and forgets the draft', () => {
    const discard = vi.fn();
    setUnsaved('plan', { kind: 'plan', name: 'Checkout', save: () => Promise.resolve(true), discard });
    useStore.getState().setTab('sessions');
    expect(useStore.getState().tab).toBe('plan');
    const ask = useStore.getState().confirm!;
    expect(ask.body).toBe('You have unsaved changes in the plan "Checkout". Leaving the Plan page loses them.');
    expect([ask.cancelLabel, ask.confirmLabel, ask.alternative?.label]).toEqual(['Cancel', 'Discard', 'Save all']);
    ask.onCancel!();
    expect(useStore.getState().tab).toBe('plan');

    useStore.setState({ tab: 'review' });
    expect(useStore.getState().tab).toBe('plan');
    void useStore.getState().confirm!.onConfirm();
    return vi.waitFor(() => {
      expect(useStore.getState().tab).toBe('review');
      expect(discard).toHaveBeenCalled();
      expect(listUnsaved()).toEqual([]);
    });
  });

  it('Save all saves the plan and then leaves; a failed save stays', async () => {
    let ok = false;
    const save = vi.fn(() => Promise.resolve(ok));
    setUnsaved('plan', { kind: 'plan', name: 'Checkout', save });
    useStore.getState().setTab('git');
    await useStore.getState().confirm!.alternative!.onSelect();
    expect(useStore.getState().tab).toBe('plan');
    ok = true;
    useStore.getState().setTab('git');
    await useStore.getState().confirm!.alternative!.onSelect();
    await vi.waitFor(() => expect(useStore.getState().tab).toBe('git'));
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('a plan with problems offers no Save all', () => {
    setUnsaved('plan', { kind: 'plan', name: 'Broken', save: null });
    useStore.getState().setTab('git');
    expect(useStore.getState().confirm!.alternative).toBeUndefined();
  });

  it('switching workspace asks before it loads anything; Cancel stays in the workspace', async () => {
    setUnsaved('plan', { kind: 'plan', name: 'Checkout', save: null });
    const switching = useStore.getState().selectWorkspace('w2');
    expect(useStore.getState().confirm?.body).toBe('You have unsaved changes in the plan "Checkout". Switching workspace loses them.');
    useStore.getState().confirm!.onCancel!();
    await switching;
    expect(useStore.getState().workspaceId).toBe('w1');
    expect(vi.mocked(host.call)).not.toHaveBeenCalledWith('sessions.list', expect.anything());
  });

  it('without an unsaved plan nothing asks', () => {
    setUnsaved('editor', { kind: 'file', name: 'a.ts', save: null });
    useStore.getState().setTab('sessions');
    expect(useStore.getState().tab).toBe('sessions');
    expect(useStore.getState().confirm).toBeNull();
  });
});

describe('PL-05 closing or quitting with unsaved work', () => {
  afterEach(() => {
    setUnsaved('plan', null);
    setUnsaved('editor', null);
    useStore.setState({ confirm: null });
    mainCall.mockClear();
  });

  it('lists every unsaved item; Discard lets main finish the quit', () => {
    setUnsaved('editor', { kind: 'file', name: 'login.ts', save: () => Promise.resolve(true) });
    setUnsaved('plan', { kind: 'plan', name: 'Checkout', save: () => Promise.resolve(true) });
    askBeforeLeaving('quit');
    const ask = useStore.getState().confirm!;
    expect(ask.body).toBe('You have unsaved changes in login.ts and the plan "Checkout". Quitting ADE loses them.');
    expect(ask.alternative?.label).toBe('Save all');
    expect(mainCall).not.toHaveBeenCalled();
    void ask.onConfirm();
    expect(mainCall).toHaveBeenCalledWith('main.unsaved.leave', { action: 'quit' });
  });

  it('Save all closes only when everything saved', async () => {
    let ok = false;
    setUnsaved('editor', { kind: 'file', name: 'login.ts', save: () => Promise.resolve(ok) });
    askBeforeLeaving('close');
    await useStore.getState().confirm!.alternative!.onSelect();
    expect(mainCall).not.toHaveBeenCalled();
    ok = true;
    askBeforeLeaving('close');
    await useStore.getState().confirm!.alternative!.onSelect();
    expect(mainCall).toHaveBeenCalledWith('main.unsaved.leave', { action: 'close' });
  });

  it('with nothing unsaved any more it answers at once', () => {
    askBeforeLeaving('close');
    expect(useStore.getState().confirm).toBeNull();
    expect(mainCall).toHaveBeenCalledWith('main.unsaved.leave', { action: 'close' });
  });
});

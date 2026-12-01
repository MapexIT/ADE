import { describe, expect, it } from 'vitest';
import { DEFAULT_OBSERVE_VIEW, OBSERVE_VIEWS, observeStorage, observeViewKey, parseObserveView, parseStreamOpen, serialiseStreamOpen, streamOpenKey } from '../src/renderer/src/lib/observe-view.ts';

describe('Observe view choice (OB-T00)', () => {
  it('opens on the board, then Agents and Teams', () => {
    expect(DEFAULT_OBSERVE_VIEW).toBe('board');
    expect(OBSERVE_VIEWS.map((v) => v.label)).toEqual(['Board', 'Agents', 'Teams']);
  });

  it('reads a stored view and falls back to the board for anything else', () => {
    expect(parseObserveView('agents')).toBe('agents');
    expect(parseObserveView('teams')).toBe('teams');
    expect(parseObserveView('board')).toBe('board');
    for (const raw of [null, undefined, '', 'Agents', '{"view":"teams"}']) expect(parseObserveView(raw)).toBe('board');
  });

  it('keeps the Stream column per workspace, closed unless stored open', () => {
    expect(parseStreamOpen(serialiseStreamOpen(true))).toBe(true);
    expect(serialiseStreamOpen(false)).toBeNull();
    expect(parseStreamOpen(null)).toBe(false);
    expect(parseStreamOpen('yes')).toBe(false);
    expect(observeViewKey('w1')).not.toBe(observeViewKey('w2'));
    expect(streamOpenKey('w1')).not.toBe(observeViewKey('w1'));
  });

  it('reads nothing and never throws without renderer storage', () => {
    expect(observeStorage.read(observeViewKey('w1'))).toBeNull();
    expect(() => observeStorage.write(observeViewKey('w1'), 'teams')).not.toThrow();
  });
});

describe('Stream column on narrow windows (WA-16)', () => {
  it('overlays the view below 1,200 px and sits beside it from 1,200 px', async () => {
    const { streamLayout } = await import('../src/renderer/src/lib/observe-view.ts');
    expect(streamLayout(1199)).toBe('overlay');
    expect(streamLayout(960)).toBe('overlay');
    expect(streamLayout(1200)).toBe('beside');
    expect(streamLayout(1920)).toBe('beside');
  });

  it('closes only when Peek is docked and the window is under 1,400 px', async () => {
    const { streamMustClose } = await import('../src/renderer/src/lib/observe-view.ts');
    expect(streamMustClose(1399, true)).toBe(true);
    expect(streamMustClose(1000, true)).toBe(true);
    expect(streamMustClose(1400, true)).toBe(false);
    expect(streamMustClose(1000, false)).toBe(false);
  });
});

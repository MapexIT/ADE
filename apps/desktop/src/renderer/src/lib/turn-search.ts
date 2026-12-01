import { useEffect, useState } from 'react';
import { create } from 'zustand';
import type { TurnSearchView } from '@ade/contracts';
import { host } from './bridge.ts';
import { useStore } from './store.ts';

/** RV-21 Find the turn: the renderer's state for the search panel. The words live in `@ade/session-core`. */

export { culpritLabel, notFollowedLine, panelMode, probeMap, stoppedLine, stripModel, type PanelMode, type Square, type SquareState } from './turn-search-model.ts';

/**
 * The search view of one check, loaded from the host and reloaded when the search moves on, a turn ends or the
 * session's state changes. Safe under StrictMode: the subscription is removed in the effect's clean-up and a stale
 * answer never overwrites a newer one.
 */
export function useTurnSearch(sessionId: string, configId: string): [TurnSearchView | null, (v: TurnSearchView) => void, () => void] {
  const [view, setView] = useState<TurnSearchView | null>(null);
  const [tick, setTick] = useState(0);
  const turns = useStore((s) => s.turns[sessionId]?.length ?? 0);
  const ended = useStore((s) => s.turns[sessionId]?.filter((t) => t.endedAt).length ?? 0);
  const state = useStore((s) => s.sessions[sessionId]?.state ?? null);
  useEffect(() => {
    let live = true;
    void host
      .call('turnSearch.get', { sessionId, configId })
      .then((v) => live && setView(v))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [sessionId, configId, turns, ended, state, tick]);
  useEffect(
    () =>
      host.on('turnSearch.changed', (e) => {
        if (e.sessionId === sessionId && e.configId === configId) setTick((t) => t + 1);
      }),
    [sessionId, configId],
  );
  return [view, setView, () => setTick((t) => t + 1)];
}

/** "Open the turn's changes": asks Review to select a turn (RV-03). `n` makes the same request twice count. */
interface TurnFocus {
  request: { sessionId: string; turnIndex: number; n: number } | null;
  focus(sessionId: string, turnIndex: number): void;
}

export const useTurnFocusStore = create<TurnFocus>((set, get) => ({
  request: null,
  focus(sessionId, turnIndex) {
    set({ request: { sessionId, turnIndex, n: (get().request?.n ?? 0) + 1 } });
  },
}));

/** In Review: selects the requested turn in the turn picker. */
export function useTurnFocus(sessionId: string | null, select: (turnIndex: number) => void) {
  const request = useTurnFocusStore((s) => s.request);
  useEffect(() => {
    if (!request || request.sessionId !== sessionId) return;
    select(request.turnIndex);
    useTurnFocusStore.setState({ request: null });
  }, [request, sessionId, select]);
}

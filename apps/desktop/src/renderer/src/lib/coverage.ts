import { useCallback, useEffect, useRef, useState } from 'react';
import type { CoverageJobState, CoverageMode, CoverageView } from '@ade/contracts';
import { host } from './bridge.ts';
import { fillComposer } from './baseline.ts';
import { attempt, useStore } from './store.ts';

/**
 * RV-25: a session's untested changes, from `coverage.get`. Reloads when `refreshKey` changes (pass the changes list,
 * so it follows that list's debounce and notices a new checkpoint), when the session's state changes, and when a
 * coverage run of the session is queued, moves on or ends. A response is dropped when a newer request or a
 * `setView` call came after it.
 */
export function useCoverage(sessionId: string | null, refreshKey: unknown) {
  const [loaded, setLoaded] = useState<{ sessionId: string; view: CoverageView } | null>(null);
  const [tick, setTick] = useState(0);
  const generation = useRef(0);
  const state = useStore((s) => (sessionId ? s.sessions[sessionId]?.state : undefined));
  const setView = useCallback(
    (v: CoverageView) => {
      generation.current++;
      if (sessionId) setLoaded({ sessionId, view: v });
    },
    [sessionId],
  );
  useEffect(() => {
    const mine = ++generation.current;
    if (!sessionId) return;
    void host.call('coverage.get', { sessionId }).then(
      (v) => mine === generation.current && setLoaded({ sessionId, view: v }),
      () => undefined,
    );
  }, [sessionId, state, refreshKey, tick]);
  useEffect(() => {
    if (!sessionId) return;
    return host.on('coverage.changed', (e) => {
      if (e.sessionId === sessionId) setTick((n) => n + 1);
    });
  }, [sessionId]);
  return { view: loaded?.sessionId === sessionId ? loaded.view : null, setView };
}

/** Starts a run; the view comes back at once with the job queued. */
export async function runCoverage(sessionId: string, mode: CoverageMode): Promise<CoverageView | null> {
  return (await attempt(() => host.call('coverage.run', { sessionId, mode }))) ?? null;
}

/** "Ask for tests": fills the session's message box with the files and line ranges. Nothing is sent (rule 4). */
export async function askForTests(sessionId: string): Promise<void> {
  const res = await attempt(() => host.call('coverage.prompt', { sessionId }));
  if (res?.text) fillComposer(sessionId, res.text);
}

/** While a run is on, in words. */
export function progressWords(state: CoverageJobState, mode: CoverageMode | null, name: string | null): string | null {
  const what = mode === 'old-tests' ? 'with the old tests' : 'with coverage';
  if (state === 'queued') return 'Waiting to start: one coverage run per repository at a time';
  if (state === 'setup') return 'Preparing a copy of the newest checkpoint (setup)...';
  if (state === 'running') return `Running ${name ?? 'the tests'} ${what}...`;
  return null;
}

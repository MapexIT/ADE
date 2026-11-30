import { create } from 'zustand';
import { useEffect, useMemo, useState } from 'react';
import { ContextSettings, type ContextFill, type ContextView, type Session } from '@ade/contracts';
import { contextView, emptyContextFold } from '@ade/session-core';
import { host } from './bridge.ts';
import { attempt, useStore } from './store.ts';

/**
 * WA-13: the context gauge in the renderer. The fill comes from the session's projected events (`view.context`); the
 * "nearly full" level from the `context` setting, loaded once and refreshed when Settings saves it.
 */
interface ContextSettingsState {
  settings: ContextSettings;
  loaded: boolean;
  load(): Promise<void>;
  put(settings: ContextSettings): void;
}

export const useContextSettings = create<ContextSettingsState>((set, get) => ({
  settings: ContextSettings.parse({}),
  loaded: false,
  async load() {
    if (get().loaded) return;
    set({ loaded: true });
    const v = await host.call('settings.get', { key: 'context' }).catch(() => ({ value: undefined }));
    const parsed = ContextSettings.safeParse(v.value ?? {});
    if (parsed.success) set({ settings: parsed.data });
  },
  put(settings) {
    set({ settings, loaded: true });
  },
}));

/** The context view of a session, live from its events. */
export function useContextView(sessionId: string): ContextView {
  const fold = useStore((s) => s.views[sessionId]?.context);
  const warnAt = useContextSettings((s) => s.settings.warnAt);
  useEffect(() => void useContextSettings.getState().load(), []);
  return useMemo(() => contextView(fold ?? emptyContextFold(), warnAt), [fold, warnAt]);
}

/** Fresh start is offered only while the session is Ready (nothing running, nothing queued). */
export const canFreshStart = (session: Pick<Session, 'state'>) => session.state === 'ready';

export function openFreshStart(sessionId: string) {
  const s = useStore.getState();
  if (s.selectedSessionId !== sessionId) s.selectSession(sessionId);
  s.set({ tab: 'sessions', freshStartSessionId: sessionId });
}

/**
 * "Remind" on a compaction card: puts the reminder (the user's corrections, enabled lessons, the fence and open
 * receipt items) in the session's message box to edit and send. Nothing is sent from here.
 */
export async function remindAfterCompaction(sessionId: string) {
  const out = await attempt(() => host.call('context.reminderPreview', { sessionId }));
  if (!out) return;
  const s = useStore.getState();
  if (s.selectedSessionId !== sessionId) s.selectSession(sessionId);
  s.set({ tab: 'sessions', composerDraft: { sessionId, text: out.text } });
}

/**
 * Sessions of the workspace that are nearly full now, for the Sessions list (most of them have no loaded view).
 * Refreshed when a session changes state or a context event arrives.
 */
export function useNearlyFull(workspaceId: string | null): Map<string, number> {
  const [fills, setFills] = useState<ContextFill[]>([]);
  const key = useStore((s) =>
    Object.values(s.views)
      .map((v) => `${v.context.used ?? '-'}:${v.context.freshStarts}`)
      .join('|') +
    Object.values(s.sessions)
      .map((x) => x.state)
      .join(','),
  );
  const warnAt = useContextSettings((s) => s.settings.warnAt);
  useEffect(() => {
    if (!workspaceId) return;
    let live = true;
    const t = setTimeout(() => {
      void host
        .call('context.nearlyFull', { workspaceId })
        .then((list) => live && setFills(list))
        .catch(() => undefined);
    }, 150);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [workspaceId, key, warnAt]);
  return useMemo(() => new Map(fills.map((f) => [f.sessionId, f.percent])), [fills]);
}

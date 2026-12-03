import { useCallback, useEffect, useRef, useState } from 'react';
import type { AcceptanceStatus, AcceptanceView } from '@ade/contracts';
import { evidenceRequest, tellAgentText } from '@ade/session-core';
import { host } from './bridge.ts';
import { useStore } from './store.ts';

/**
 * RV-24: a session's acceptance criteria and evidence, from `acceptance.get`. Reloads (debounced) when an event that
 * can change it arrives (the projection's `acceptanceSeq`: criteria, evidence, ticks, turn ends, runs). A response
 * is dropped when a newer request or a `setView` call came after it.
 */
export function useAcceptance(sessionId: string | null) {
  const [loaded, setLoaded] = useState<{ sessionId: string; view: AcceptanceView } | null>(null);
  const generation = useRef(0);
  const seq = useStore((s) => (sessionId ? (s.views[sessionId]?.acceptanceSeq ?? -1) : -1));
  const state = useStore((s) => (sessionId ? s.sessions[sessionId]?.state : undefined));
  const setView = useCallback(
    (v: AcceptanceView) => {
      generation.current++;
      if (sessionId) setLoaded({ sessionId, view: v });
    },
    [sessionId],
  );
  useEffect(() => {
    const mine = ++generation.current;
    if (!sessionId) return;
    const timer = setTimeout(() => {
      void host.call('acceptance.get', { sessionId }).then(
        (v) => mine === generation.current && setLoaded({ sessionId, view: v }),
        () => undefined,
      );
    }, 250);
    return () => clearTimeout(timer);
  }, [sessionId, seq, state]);
  return { view: loaded?.sessionId === sessionId ? loaded.view : null, setView };
}

/** Puts a message in the session's message box and opens the session. Nothing is sent from here. */
function draft(sessionId: string, text: string) {
  const s = useStore.getState();
  if (s.selectedSessionId !== sessionId) s.selectSession(sessionId);
  s.set({ tab: 'sessions', composerDraft: { sessionId, text } });
}

/** "Ask for proof" / "Ask again": the editable request, in the message box. */
export const askForEvidence = (sessionId: string, view: AcceptanceView) => draft(sessionId, evidenceRequest(view.criteria.map((c) => c.text)));

/** "Tell the agent": a draft about the criteria not shown. */
export const tellAgentAboutCriteria = (sessionId: string, view: AcceptanceView) => draft(sessionId, tellAgentText(view));

/** Shown and Checked by you in violet; the rest in white with weight. Every state also has its words. */
export const statusTone = (s: AcceptanceStatus): 'accent' | 'neutral' => (s === 'shown' || s === 'checked' ? 'accent' : 'neutral');

/** RV-24: asks Review to open and focus the Acceptance evidence section (the header chip's Open in Review). */
export const acceptanceFocus: { request: (() => void) | null; pending: boolean } = { request: null, pending: false };

export function openAcceptanceInReview(sessionId: string) {
  const s = useStore.getState();
  if (s.selectedSessionId !== sessionId) s.selectSession(sessionId);
  s.set({ tab: 'review' });
  if (acceptanceFocus.request) acceptanceFocus.request();
  else acceptanceFocus.pending = true;
}

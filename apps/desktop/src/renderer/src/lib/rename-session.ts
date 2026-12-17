import { SESSION_NAME_MAX, type Session } from '@ade/contracts';
import { baseSessionName, givenTitle } from '@ade/session-core';
import { create } from 'zustand';
import { host } from './bridge.ts';
import { attempt, useStore } from './store.ts';

/** Where the name is being typed: on the session's card in the Sessions list, or in the session's header. */
export type RenamePlace = 'list' | 'header';

/** PL-11: the one name field that is open, if any (`list`: in which Sessions list). The pencils, F2, the Session menu, `/rename` and the palette open it. */
export const useRename = create<{ at: { sessionId: string; place: RenamePlace; list?: string } | null; start(sessionId: string, place: RenamePlace, list?: string): void; stop(): void }>((set) => ({
  at: null,
  start: (sessionId, place, list) => set({ at: { sessionId, place, list } }),
  stop: () => set({ at: null }),
}));

/** The name a session has when the user gives it none: the work item, the first prompt or the branch. */
export const derivedName = (session: Session): string => baseSessionName({ ...session, identity: undefined });

/** What the field starts with: the whole name, never one shortened for display. */
export const editableName = (session: Session): string => {
  const derived = derivedName(session);
  return session.identity?.name ?? (derived.endsWith('…') ? givenTitle(session).replace(/\s+/g, ' ').trim() : derived).slice(0, SESSION_NAME_MAX);
};

/** Saves a name; an empty one goes back to the derived name. True when it is saved, or was that already. */
export async function renameSession(session: Session, typed: string): Promise<boolean> {
  const name = typed.replace(/\s+/g, ' ').trim().slice(0, SESSION_NAME_MAX).trim() || null;
  const unchanged = name === (session.identity?.name ?? null) || (!session.identity?.name && name === editableName(session));
  if (unchanged) return true;
  const saved = await attempt(() => host.call('sessions.setIdentity', { sessionId: session.id, name }));
  if (saved) useStore.getState().upsertSession(saved);
  return !!saved;
}

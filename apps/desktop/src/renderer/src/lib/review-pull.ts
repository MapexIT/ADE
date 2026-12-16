import { SkillName, type Session } from '@ade/contracts';
import type { ReviewChoice } from '@ade/session-core';
import { useStore } from './store.ts';

/** AP-14: what "Review with a skill" remembers, and opening the session that already reviews a pull request. */

export const REVIEW_CHOICE_KEY = 'ade.review.choice';

/** The choice without a skill: the first message asks for a review in plain words. */
export const NO_SKILL = 'none';

/** The last choice, so the next review starts on it. */
export function lastReviewChoice(): string | null {
  try {
    return localStorage.getItem(REVIEW_CHOICE_KEY);
  } catch {
    return null;
  }
}

export function rememberReviewChoice(key: string): void {
  try {
    localStorage.setItem(REVIEW_CHOICE_KEY, key);
  } catch {
    // not kept; the best match is chosen next time
  }
}

/**
 * The choice to start on: what the user picked here while the agent still has it, then last time's, then the best
 * review skill. With no review skill nothing is chosen, so starting without one is always the user's own decision. Pure.
 */
export function startingChoice(choices: readonly ReviewChoice[], picked: string | null, last: string | null): string | null {
  const has = (key: string | null) => key !== null && choices.some((c) => c.key === key);
  if (picked === NO_SKILL || has(picked)) return picked;
  if (has(last)) return last;
  return choices.find((c) => c.review)?.key ?? null;
}

/** The skills to copy into the session's worktree for a choice. Pure. */
export const skillsToLoad = (choice: ReviewChoice | null): string[] => (choice?.how === 'load' && SkillName.safeParse(choice.name).success ? [choice.name] : []);

/** Switches to the session's workspace when needed and opens it; false when the user stayed (an unsaved plan). */
export async function openReviewSession(at: Pick<Session, 'id' | 'workspaceId'>): Promise<boolean> {
  if (useStore.getState().workspaceId !== at.workspaceId) await useStore.getState().selectWorkspace(at.workspaceId);
  if (useStore.getState().workspaceId !== at.workspaceId) return false;
  useStore.getState().selectSession(at.id);
  useStore.getState().set({ tab: 'sessions' });
  return true;
}

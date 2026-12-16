import { SkillName } from '@ade/contracts';
import type { ReviewChoice } from '@ade/session-core';

/** AP-14: what "Review with a skill" remembers and starts on. */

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

/**
 * An edited message after ADE's own text changed (another skill, newer commits): the paragraphs the user left alone
 * follow ADE's new text, and everything they wrote stays. Pure.
 */
export function rewritten(edited: { from: string; text: string }, written: string): string {
  if (edited.from === written) return edited.text;
  const before = edited.from.split('\n\n');
  const after = written.split('\n\n');
  // Only the first paragraphs differ between choices (which skill, which commits); the rest is the same data.
  return [0, 1].reduce((text, i) => {
    const old = before[i];
    const next = after[i];
    return old && next && old !== next && text.includes(old) ? text.replace(old, () => next) : text;
  }, edited.text);
}

/** The skills to copy into the session's worktree for a choice. Pure. */
export const skillsToLoad = (choice: ReviewChoice | null): string[] => (choice?.how === 'load' && SkillName.safeParse(choice.name).success ? [choice.name] : []);

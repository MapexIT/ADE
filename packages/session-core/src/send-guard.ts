/**
 * PL-11: the composer asks "Sending to <session>" before sending when the session under it may not be the one the
 * user means: they switched session less than `SEND_GUARD_MS` ago, or the draft was started in another session.
 * Pure, so the timing is unit-tested.
 */

export const SEND_GUARD_MS = 2000;
export const SEND_GUARD_SETTING = 'sessions.confirmAfterSwitch';
/** ST-11: whether ADE asks agents for a suggested next prompt (on unless switched off; read when a session starts). */
export const PROMPT_SUGGESTIONS_SETTING = 'sessions.promptSuggestions';
/** SM-24: whether smart terminals help with commands (on unless switched off). */
export const COMMAND_HELP_SETTING = 'terminal.commandHelp';

export interface SendGuardInput {
  /** The setting; on unless the user switched it off. */
  enabled: boolean;
  now: number;
  /** When the composer last changed from one session to another; null if it has shown only this session. */
  switchedAt: number | null;
  /** The session the current draft was started in; null when the draft was empty until now. */
  draftSessionId: string | null;
  sessionId: string;
}

export type SendGuardReason = 'just-switched' | 'draft-from-another-session';

/** Why to confirm first, or null to send at once. */
export function sendGuard(input: SendGuardInput): SendGuardReason | null {
  if (!input.enabled) return null;
  if (input.draftSessionId !== null && input.draftSessionId !== input.sessionId) return 'draft-from-another-session';
  const since = input.switchedAt === null ? null : input.now - input.switchedAt;
  if (since !== null && since >= 0 && since < SEND_GUARD_MS) return 'just-switched';
  return null;
}

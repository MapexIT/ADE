/**
 * Stop reasons ADE writes itself, next to the agent's own (`end_turn`, `cancelled`, `max_tokens`, `refusal`, ...):
 * `crashed` when the agent process ended in the middle of a turn, `interrupted` when ADE was closed during one.
 * A turn cut short was not finished by the agent: what it was doing did not complete.
 */
export const CRASHED_STOP = 'crashed';
export const INTERRUPTED_STOP = 'interrupted';

/** The turn was stopped before the agent finished it: cancelled, its agent crashed, or ADE closed during it. */
export function cutShort(stopReason: string): boolean {
  return stopReason === 'cancelled' || stopReason === CRASHED_STOP || stopReason === INTERRUPTED_STOP;
}

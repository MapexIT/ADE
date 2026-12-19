/**
 * PL-21: the pure part of the Review screen's reading clock and the budget meter. No store, no bridge, so vitest
 * can import it.
 */

/** The clock looks every this many seconds. */
export const READING_TICK_SECONDS = 5;
/** And reports what it counted at least this often while the Review screen is open. */
export const READING_REPORT_SECONDS = 30;
/** Without a key, click, wheel or scroll for this long, the user is not counted as reading. */
export const READING_IDLE_MS = 90_000;

/** Whether the last tick counts as reading: the window focused and shown, and the user active lately. */
export function readingActive(o: { focused: boolean; visible: boolean; lastInput: number; now: number }): boolean {
  return o.focused && o.visible && o.now - o.lastInput <= READING_IDLE_MS;
}

/** The share of the meter to fill, 0 to 1. Over budget it is full; the words say by how much. */
export function meterFill(minutesWaiting: number, budgetMinutes: number): number {
  if (budgetMinutes <= 0) return 0;
  return Math.max(0, Math.min(1, minutesWaiting / budgetMinutes));
}

/** "Next: <name> · Largest share of the waiting review (75%)". */
export const reviewNextLabel = (name: string, words: string) => `Next: ${name} · ${words}`;

/** The rate line under the meter, so the estimate is never a black box. */
export function rateWords(rate: { linesPerMinute: number; samples: number; learnt: boolean }): string {
  const lpm = Math.round(rate.linesPerMinute * 10) / 10;
  if (!rate.learnt) return `Estimated at ${lpm} lines a minute until ADE has seen you review`;
  return `Estimated at your reading rate, ${lpm} lines a minute (learnt from ${rate.samples} review ${rate.samples === 1 ? 'stretch' : 'stretches'} on this computer)`;
}

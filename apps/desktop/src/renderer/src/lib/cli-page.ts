import type { CliLimitWindow, CliLimits } from '@ade/contracts';

/**
 * ST-09: the words of the CLIs page, pure so they are tested without the store. Nothing here imports the store or the
 * bridge.
 */

/** "Every 30 seconds", "Every minute", "Every 2 minutes". */
export function everyText(seconds: number): string {
  if (seconds === 60) return 'Every minute';
  if (seconds > 60 && seconds % 60 === 0) return `Every ${seconds / 60} minutes`;
  return `Every ${seconds} seconds`;
}

/** How long ago, in a few words: "just now", "12 s ago", "3 min ago". */
export function agoText(at: string | number | null, now: number): string {
  if (at === null) return 'not yet';
  const then = typeof at === 'number' ? at : Date.parse(at);
  if (Number.isNaN(then)) return 'not yet';
  const s = Math.max(0, Math.round((now - then) / 1000));
  if (s < 3) return 'just now';
  if (s < 60) return `${s} s ago`;
  return `${Math.floor(s / 60)} min ago`;
}

/** The line under the page's header: when it last refreshed, and whether it is refreshing now. */
export function refreshLine(lastAt: number | null, now: number, seconds: number, active: boolean): string {
  if (!active) return `Paused while ADE is not in focus · updated ${agoText(lastAt, now)}`;
  return `Updated ${agoText(lastAt, now)} · ${everyText(seconds).toLowerCase()}`;
}

const pad = (n: number) => String(n).padStart(2, '0');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "resets 14:30" today, "resets 14:30 on 20 Dec" on another day (local time). */
export function resetText(resetsAt: string | null, now: Date): string | null {
  if (!resetsAt) return null;
  const t = new Date(resetsAt);
  if (Number.isNaN(t.getTime())) return null;
  const clock = `${pad(t.getHours())}:${pad(t.getMinutes())}`;
  return t.toDateString() === now.toDateString() ? `resets ${clock}` : `resets ${clock} on ${t.getDate()} ${MONTHS[t.getMonth()]}`;
}

/** What is left of a window, in the CLI's own terms: "62% left". */
export function leftText(w: CliLimitWindow): string {
  return w.usedPercent === null ? 'Not reported' : `${Math.round(100 - w.usedPercent)}% left`;
}

/** The one sentence on a CLI's limits card when there are no windows to show. */
export function limitsNote(l: CliLimits | null): string | null {
  if (!l) return 'Asking the CLI…';
  switch (l.state) {
    case 'ok':
      return l.windows.length ? null : 'The CLI reported no limit windows.';
    case 'no-plan':
    case 'signed-out':
    case 'not-supported':
      return l.reason;
    case 'failed':
      return `Could not ask the CLI: ${l.reason ?? 'no reason given.'}`;
  }
}

/** The lowest share left over all windows, for the summary next to the CLI's name; null with nothing reported. */
export function tightest(l: CliLimits | null): CliLimitWindow | null {
  if (!l || l.state !== 'ok') return null;
  let best: CliLimitWindow | null = null;
  for (const w of l.windows) if (w.usedPercent !== null && (best === null || w.usedPercent > (best.usedPercent ?? -1))) best = w;
  return best;
}

/** Whether the window lets the page refresh: shown, and ADE has focus. */
export function pageActive(doc: { visibilityState: string; hasFocus(): boolean }): boolean {
  return doc.visibilityState === 'visible' && doc.hasFocus();
}

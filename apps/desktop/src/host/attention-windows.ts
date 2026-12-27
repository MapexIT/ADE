/**
 * AP-17: attention windows. While they are on, notifications that do not block an agent are held and delivered
 * together at the next clock-aligned boundary as one summary. Pure: the classification of every notification kind,
 * the boundary arithmetic and the summary words. The service that stores and times them is attention-service.ts.
 */

/** What a held notification counts as in the summary. */
export type HeldGroup = 'session' | 'pull-request' | 'review-request' | 'sentinel' | 'notice';

/**
 * Every notification kind ADE gives, and whether it may wait for the next window. `null`: it blocks an agent, or the
 * user loses something by waiting (a failure, a safety warning), so it always comes at once.
 */
export const NOTIFY_KINDS = {
  // Blocking: an agent waits for the user.
  permission: null, // AP-01: the agent needs an approval
  question: null, // AP-10: the agent asks something
  'plan-review': null, // the agent has a plan for the user to review
  'workflow-gate': null, // WF: a workflow waits at a gate
  'workflow-paused': null, // WF: a workflow paused and waits
  // Blocking: a session failed or stopped and needs the user.
  'setup-failed': null,
  'start-failed': null,
  'loop-paused': null, // PL-22: a loop stopped at a limit, or stuck, and asks
  'session-failed': null,
  'turn-failed': null,
  'usage-limit': null, // usage limit reached, sessions stopped
  'loop-stopped': null, // ADE stopped a looping turn
  // Blocking: waiting would cost work or money, or a safety warning.
  'loop-suspected': null, // an agent may be going round in circles (spending as it goes)
  'context-nearly-full': null, // the session is about to run out of context
  'fence-breach': null, // files changed outside the session's fence
  'file-overlap': null, // two sessions changed the same files
  // Held until the next window.
  'turn-finished': 'session',
  'loop-done': 'session', // PL-22: a loop reached its goal
  'turn-receipt': 'notice', // a finished turn has something to check
  'workflow-started': 'notice',
  'plan-wave-ready': 'notice', // nothing has been started
  'crosstalk-note': 'notice', // a note waits in Needs you; nothing is delivered until the user says so
  'sentinel-started': 'sentinel',
  'review-request': 'review-request', // AP-07
  'pull-request': 'pull-request', // AP-08 reviews and AP-16 changes on the user's own pull requests
} as const satisfies Record<string, HeldGroup | null>;

export type NotifyKind = keyof typeof NOTIFY_KINDS;

/**
 * The group a notification is held under, or null when it must come at once. A kind ADE does not know (or none) is
 * treated as blocking: a notification is never held by mistake.
 */
export function heldGroup(kind: string | undefined): HeldGroup | null {
  if (!kind || !Object.hasOwn(NOTIFY_KINDS, kind)) return null;
  return NOTIFY_KINDS[kind as NotifyKind];
}

/** Whether a notification waits for the next window with this period (0 or less: off, nothing waits). */
export function holds(kind: string | undefined, minutes: number): boolean {
  return minutes > 0 && heldGroup(kind) !== null;
}

/**
 * The first window boundary strictly after `now`, aligned to the local clock: every `minutes` counted from local
 * midnight (on :00 and :30 for 30 minutes, on even hours for 120). Predictable delivery times, whatever the start.
 */
export function nextBoundary(now: number, minutes: number): number {
  const period = Math.max(1, Math.floor(minutes));
  const d = new Date(now);
  const ofDay = d.getHours() * 60 + d.getMinutes();
  const next = (Math.floor(ofDay / period) + 1) * period;
  // setHours rolls the extra minutes over into the next hour or day.
  const at = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, next, 0, 0).getTime();
  return at > now ? at : nextBoundary(at, period);
}

const GROUP_ORDER: readonly HeldGroup[] = ['session', 'pull-request', 'review-request', 'sentinel', 'notice'];
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const GROUP_WORDS: Record<HeldGroup, (n: number) => string> = {
  session: (n) => `${plural(n, 'session', 'sessions')} finished`,
  'pull-request': (n) => `${plural(n, 'pull request', 'pull requests')} changed`,
  'review-request': (n) => plural(n, 'review request', 'review requests'),
  sentinel: (n) => plural(n, 'Sentinel update', 'Sentinel updates'),
  notice: (n) => plural(n, 'notice', 'notices'),
};

/** How many held items fall in each group. */
export function countGroups(kinds: readonly (string | undefined)[]): Partial<Record<HeldGroup, number>> {
  const counts: Partial<Record<HeldGroup, number>> = {};
  for (const k of kinds) {
    const g = heldGroup(k) ?? 'notice';
    counts[g] = (counts[g] ?? 0) + 1;
  }
  return counts;
}

/** The one summary that replaces the held items: "6 updates" and "3 sessions finished, 2 pull requests changed, 1 notice". */
export function summarise(kinds: readonly (string | undefined)[]): { title: string; body: string; line: string } {
  const counts = countGroups(kinds);
  const title = plural(kinds.length, 'update', 'updates');
  const body = GROUP_ORDER.flatMap((g) => (counts[g] ? [GROUP_WORDS[g](counts[g])] : [])).join(', ');
  return { title, body, line: body ? `${title}: ${body}` : title };
}

import type { Tab } from './store.ts';

/**
 * The app's pages in top-bar order. Ctrl 1 to 9 and 0 follow this order everywhere (palette, tooltips, keys), over the
 * pages without a letter of their own: the rest have Ctrl Shift and a letter (`shiftKey`), because every digit is taken. `core` pages are always
 * tabs in the top bar, with their names; the others are in its More menu, and the open one is a tab too while it is open.
 */
export const PAGES: readonly { tab: Tab; title: string; description: string; shiftKey?: string; core?: true }[] = [
  { tab: 'sessions', title: 'Sessions', description: 'Agents at work, each in its own worktree', core: true },
  // CO-17: Ctrl Shift W (watch) is free in Electron's default menu, in Monaco and in the terminal (docs/DECISIONS.md).
  { tab: 'sentinel', title: 'Sentinel', description: 'Watch stories, issues and pull requests, and start a session when something happens', shiftKey: 'w', core: true },
  { tab: 'review', title: 'Review', description: 'Review the changes of a session and land them' },
  { tab: 'workflows', title: 'Workflows', description: 'Multi-step agent workflows with gates' },
  // PL-22: Ctrl Shift N (next round) is free in Electron's default menu, in Monaco and in the terminal (docs/DECISIONS.md).
  { tab: 'loops', title: 'Loops', description: 'Rounds of agents and checks that repeat until the goal shows, with any CLI in each step', shiftKey: 'n' },
  { tab: 'skills', title: 'Skills', description: 'Agent Skills for Codex, Claude Code, OpenCode and Gemini CLI' },
  { tab: 'terminals', title: 'Terminals', description: 'Smart and plain terminals in your worktrees' },
  { tab: 'observe', title: 'Observe', description: 'Watch every agent work, live, and see what it did', core: true },
  { tab: 'work-items', title: 'Work items', description: 'Shortcut stories and GitHub issues assigned to you', core: true },
  { tab: 'run', title: 'Run', description: 'Run, test and build configurations' },
  { tab: 'git', title: 'Git', description: 'Branches, commits and changes, with every Git action and undo', core: true },
  { tab: 'integrate', title: 'Integrate', description: 'See how finished sessions fit together and land them in order' },
  { tab: 'scorecard', title: 'Scorecard', description: 'How each agent has done in this repository, from your own history', shiftKey: 's' },
  { tab: 'plan', title: 'Plan', description: 'Split work into tasks, forecast collisions and start each task as a session', shiftKey: 'p', core: true },
  // RV-19: Ctrl Shift G, because Ctrl Shift R reloads the window in development.
  { tab: 'pull-requests', title: 'Pull requests', description: 'Every pull request from your sessions, each with its next step', shiftKey: 'g' },
  // CN-11: Ctrl Shift D is free in Electron's default menu and in the terminal (docs/DECISIONS.md).
  { tab: 'worktrees', title: 'Worktrees', description: 'What each worktree costs, what runs in it and what is safe to remove', shiftKey: 'd' },
  // RV-22: Ctrl Shift H is free in Electron's default menu, in Monaco and in the terminal (docs/DECISIONS.md).
  { tab: 'landings', title: 'Landings', description: 'Everything that landed in your checkout, what became of it, and a way to take one back', shiftKey: 'h' },
  // HI-16: Ctrl Shift B is free in Electron's default menu, in Monaco and in the terminal (docs/DECISIONS.md).
  { tab: 'bench', title: 'Bench', description: 'Replay your landed work on other agents, models and modes, and compare them', shiftKey: 'b' },
  // PL-15: Ctrl Shift T is free in Electron's default menu, in Monaco and in the terminal (docs/DECISIONS.md).
  { tab: 'territory', title: 'Territory', description: 'Where in the repository each agent works, and what a new session would run into', shiftKey: 't' },
  // ST-09: Ctrl Shift Y is free in Electron's default menu, Monaco and the terminal (docs/DECISIONS.md).
  { tab: 'clis', title: 'CLIs', description: 'Each coding CLI: ready or not, its version, and its usage and limits, live while you look', shiftKey: 'y' },
];

/** Ctrl 1 to 9 for the first nine pages; the tenth (Integrate) is Ctrl 0, the key after 9. */
export const pageKey = (index: number) => (index === 9 ? '0' : String(index + 1));
const DIGIT_PAGES = PAGES.filter((p) => !p.shiftKey);
export function pageShortcut(tab: Tab): string {
  const own = PAGES.find((p) => p.tab === tab)?.shiftKey;
  return own ? `Ctrl Shift ${own.toUpperCase()}` : `Ctrl ${pageKey(DIGIT_PAGES.findIndex((p) => p.tab === tab))}`;
}
/** The page a Ctrl digit opens, if any. */
export const pageForKey = (key: string) => DIGIT_PAGES.find((_, i) => pageKey(i) === key);
/** The page a Ctrl Shift letter opens, if any (HI-14: Ctrl Shift S is the Scorecard; PL-08: Ctrl Shift P is Plan; RV-19: Ctrl Shift G is Pull requests; CN-11: Ctrl Shift D is Worktrees; RV-22: Ctrl Shift H is Landings; HI-16: Ctrl Shift B is Bench; PL-15: Ctrl Shift T is Territory; CO-17: Ctrl Shift W is Sentinel; PL-22: Ctrl Shift N is Loops). */
export function pageForShiftKey(e: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'key'>) {
  if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.altKey) return undefined;
  const key = e.key.toLowerCase();
  return PAGES.find((p) => p.shiftKey === key);
}

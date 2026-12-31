import { PAGES, pageShortcut } from './pages.ts';

/**
 * Every keyboard shortcut ADE has, in one place. The rule (docs/UI.md): every shortcut has a visible control; the
 * shortcut is an accelerator, never the only way in. Each entry names that control and the file that renders it,
 * and the control reads its keys from here (`shortcut(id)`), so the tooltip, `aria-keyshortcuts`, the palette and
 * the help centre's list never drift apart. Arrow keys, Tab, Home and End in lists, and Esc on a dialog with a
 * visible close button, are standard navigation and not listed. Monaco's own editor keys are Monaco's.
 */
export type ShortcutScope = 'Anywhere' | 'Terminal' | 'Editor' | 'Review' | 'Session' | 'Catch up' | 'Plan' | 'Needs you' | 'Workflow canvas';

export interface Shortcut {
  id: string;
  /** Chords as shown, keys separated by spaces ("Ctrl Shift J"). More than one means alternatives. */
  keys: readonly string[];
  action: string;
  scope: ShortcutScope;
  /** The visible control that does the same thing. */
  control: string;
  /** The renderer file, under `src/renderer/src`, that renders the control and reads `shortcut(id)`. */
  file: string;
}

const page = PAGES.map<Shortcut>((p) => ({
  id: `nav.${p.tab}`,
  keys: [pageShortcut(p.tab)],
  action: `Go to ${p.title}`,
  scope: 'Anywhere',
  control: p.core ? `${p.title} tab in the top bar` : `${p.title} in the More menu of the top bar`,
  file: 'components/TopBar.tsx',
}));

export const SHORTCUTS: readonly Shortcut[] = [
  { id: 'palette', keys: ['Ctrl K'], action: 'Open search and commands', scope: 'Anywhere', control: 'Search button in the top bar', file: 'components/TopBar.tsx' },
  { id: 'session.new', keys: ['Ctrl N'], action: 'New session', scope: 'Anywhere', control: 'New session button in the Sessions list', file: 'components/SessionsList.tsx' },
  { id: 'session.rename', keys: ['F2'], action: 'Rename the focused session card', scope: 'Session', control: 'Pencil on the session card', file: 'components/session/RenameField.tsx' },
  { id: 'inbox.open', keys: ['Ctrl I'], action: 'Open the Needs-you inbox', scope: 'Anywhere', control: 'Needs you button in the top bar', file: 'components/TopBar.tsx' },
  { id: 'peek.toggle', keys: ['Ctrl Shift Space'], action: 'Peek at a session', scope: 'Anywhere', control: 'Peek button in the top bar', file: 'components/peek/PeekButton.tsx' },
  { id: 'catch-up.open', keys: ['Ctrl Shift J'], action: 'Catch up on sessions', scope: 'Anywhere', control: 'Catch up button in the Sessions list', file: 'components/CatchUp.tsx' },
  { id: 'workspace.open', keys: ['Ctrl O'], action: 'Open folder', scope: 'Anywhere', control: 'Open folder in the workspace switcher', file: 'components/TopBar.tsx' },
  { id: 'app.help', keys: ['F1'], action: 'Open the help centre', scope: 'Anywhere', control: 'Help button in the top bar', file: 'components/TopBar.tsx' },
  { id: 'app.settings', keys: ['Ctrl ,'], action: 'Settings', scope: 'Anywhere', control: 'Settings button in the top bar', file: 'components/TopBar.tsx' },
  ...page,
  { id: 'terminal.history', keys: ['Ctrl Shift F'], action: 'Search commands and their output', scope: 'Terminal', control: 'Search commands and output button above the command blocks', file: 'components/terminal/SmartBlocks.tsx' },
  { id: 'terminal.watch', keys: ['Ctrl Shift M'], action: 'Watch the command in the active terminal', scope: 'Terminal', control: 'Watch button on the terminal', file: 'components/terminal/WatchControl.tsx' },
  { id: 'terminal.filter', keys: ['Ctrl Shift L'], action: "Filter a block's output", scope: 'Terminal', control: 'Filter button on a command block', file: 'components/terminal/SmartBlocks.tsx' },
  { id: 'terminal.compare', keys: ['Ctrl Shift E'], action: 'Run a block in other worktrees', scope: 'Terminal', control: 'Run in other worktrees button on a command block', file: 'components/terminal/SmartBlocks.tsx' },
  { id: 'terminal.search', keys: ['Ctrl F'], action: 'Search the terminal', scope: 'Terminal', control: 'Search button in the corner of the terminal', file: 'components/terminal/TerminalView.tsx' },
  { id: 'terminal.search.next', keys: ['Enter'], action: 'Next match', scope: 'Terminal', control: 'Next match button in the terminal search', file: 'components/terminal/TerminalView.tsx' },
  { id: 'terminal.search.previous', keys: ['Shift Enter'], action: 'Previous match', scope: 'Terminal', control: 'Previous match button in the terminal search', file: 'components/terminal/TerminalView.tsx' },
  { id: 'editor.save', keys: ['Ctrl S'], action: 'Save the file', scope: 'Editor', control: 'Save button in the editor header', file: 'components/EditorPanel.tsx' },
  { id: 'editor.goto', keys: ['Ctrl P'], action: 'Go to file', scope: 'Editor', control: 'Go to file button in the editor', file: 'components/EditorPanel.tsx' },
  { id: 'review.trace', keys: ['T'], action: 'Trace the line at the cursor', scope: 'Review', control: 'Trace line button above the diff, and Trace this line in its context menu', file: 'components/ReviewScreen.tsx' },
  { id: 'review.acceptance', keys: ['A'], action: 'Open the acceptance evidence', scope: 'Review', control: 'Acceptance button above the changed files', file: 'components/ReviewScreen.tsx' },
  { id: 'review.group-reviewed', keys: ['G'], action: 'Mark the open group as reviewed', scope: 'Review', control: 'Mark as reviewed button under the group', file: 'components/ReviewRepeats.tsx' },
  { id: 'composer.send', keys: ['Enter'], action: 'Send the message', scope: 'Session', control: 'Send (or Queue message) button under the composer', file: 'components/session/SessionView.tsx' },
  { id: 'composer.send-board', keys: ['Ctrl Enter'], action: 'Send the selected boxes', scope: 'Session', control: 'Send button under the board', file: 'components/session/SessionView.tsx' },
  { id: 'session.aside', keys: ['Ctrl Shift A'], action: 'Ask aside', scope: 'Session', control: 'Ask aside button beside Send under the composer', file: 'components/session/AsideButton.tsx' },
  { id: 'session.cancel', keys: ['Esc'], action: 'Cancel the running turn', scope: 'Session', control: 'Cancel turn button under the composer', file: 'components/session/SessionView.tsx' },
  { id: 'plan-review.send', keys: ['Ctrl Enter'], action: 'Send the plan comments', scope: 'Session', control: 'Send comments button on the plan review', file: 'components/session/PlanReview.tsx' },
  { id: 'fence.save', keys: ['Ctrl Enter'], action: 'Save the fence', scope: 'Session', control: 'Save fence button', file: 'components/session/FenceChip.tsx' },
  { id: 'catch-up.move', keys: ['J', 'K'], action: 'Next or previous session', scope: 'Catch up', control: 'Each session card (Tab or click)', file: 'components/CatchUp.tsx' },
  { id: 'catch-up.go', keys: ['Enter'], action: 'Open the session', scope: 'Catch up', control: 'Open button on the card', file: 'components/CatchUp.tsx' },
  { id: 'catch-up.review', keys: ['R'], action: 'Open the session in Review', scope: 'Catch up', control: 'Review button on the card', file: 'components/CatchUp.tsx' },
  { id: 'catch-up.seen', keys: ['M'], action: 'Mark the session as seen', scope: 'Catch up', control: 'Mark as seen button on the card', file: 'components/CatchUp.tsx' },
  { id: 'catch-up.seen-all', keys: ['Shift M'], action: 'Mark all as seen', scope: 'Catch up', control: 'Mark all as seen button', file: 'components/CatchUp.tsx' },
  { id: 'plan.start', keys: ['Enter'], action: 'Start the selected task', scope: 'Plan', control: 'Start task button in the task panel', file: 'components/plan/PlanTaskPanel.tsx' },
  { id: 'plan.save', keys: ['Ctrl S'], action: 'Save the plan', scope: 'Plan', control: 'Save button above the tasks', file: 'components/PlanScreen.tsx' },
  { id: 'inbox.go', keys: ['Enter'], action: 'Open the item', scope: 'Needs you', control: 'The item itself', file: 'components/Dialogs.tsx' },
  { id: 'inbox.allow', keys: ['A'], action: 'Allow once', scope: 'Needs you', control: 'Allow once button on an approval', file: 'components/Dialogs.tsx' },
  { id: 'inbox.reject', keys: ['R'], action: 'Reject', scope: 'Needs you', control: 'Reject button on an approval', file: 'components/Dialogs.tsx' },
  { id: 'workflow.delete-step', keys: ['Delete', 'Backspace'], action: 'Delete the selected step', scope: 'Workflow canvas', control: 'Delete step button in the step settings', file: 'components/workflows/NodeSettings.tsx' },
  { id: 'workflow.delete-connection', keys: ['Delete', 'Backspace'], action: 'Delete the selected connection', scope: 'Workflow canvas', control: 'Delete connection button in the connection settings', file: 'components/workflows/EdgeSettings.tsx' },
];

const BY_ID = new Map(SHORTCUTS.map((s) => [s.id, s]));

const ARIA_KEY: Record<string, string> = { Ctrl: 'Control', Esc: 'Escape' };

/** The shortcut with this id, with its keys as shown (`label`) and as `aria-keyshortcuts` wants them (`aria`). */
export function shortcut(id: string): Shortcut & { label: string; aria: string } {
  const s = BY_ID.get(id);
  if (!s) throw new Error(`Unknown shortcut ${id}`);
  return {
    ...s,
    label: s.keys.join(' / '),
    aria: s.keys.map((chord) => chord.split(' ').map((k) => ARIA_KEY[k] ?? k).join('+')).join(' '),
  };
}

/** The help centre's list: every shortcut, in scope order. */
export function shortcutGroups(): { scope: ShortcutScope; items: (Shortcut & { label: string })[] }[] {
  const scopes = [...new Set(SHORTCUTS.map((s) => s.scope))];
  return scopes.map((scope) => ({ scope, items: SHORTCUTS.filter((s) => s.scope === scope).map((s) => shortcut(s.id)) }));
}

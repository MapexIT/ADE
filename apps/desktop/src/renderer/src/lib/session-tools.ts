import type { AvailableCommand, Session } from '@ade/contracts';
import { givenTitle, isLive, isTerminal } from '@ade/session-core';
import {
  Activity,
  ArrowRightLeft,
  BookOpenText,
  Columns2,
  Copy,
  FileDown,
  FileOutput,
  GitCompareArrows,
  GitFork,
  History,
  Layers,
  ListTodo,
  MessageCircleQuestion,
  PencilLine,
  Pilcrow,
  Plug,
  RotateCcw,
  ScrollText,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  SquareTerminal,
  Undo2,
  type LucideIcon,
} from 'lucide-react';
import { create } from 'zustand';
import { INSTRUCTION_FILES } from './agent-ui.ts';
import { useAsideStore } from './aside.ts';
import { host } from './bridge.ts';
import { copyText } from './clipboard.ts';
import { canFreshStart, openFreshStart } from './context.ts';
import { agentLabel, joinPath } from './format.ts';
import { continueInTerminal, terminalBlocked } from './handover.ts';
import { renameSession, useRename } from './rename-session.ts';
import { useReplyFormat } from './reply-format.ts';
import { attempt, useStore } from './store.ts';
import { lastAnswer, transcriptMarkdown } from './transcript.ts';
import { openUsage } from './usage.ts';

export type ToolGroup = 'Conversation' | 'Agent' | 'Project' | 'View';
export const TOOL_GROUPS: readonly ToolGroup[] = ['Conversation', 'Agent', 'Project', 'View'];

/**
 * WA-19: one thing an agent's CLI can do that ADE does itself. The same list feeds the session menu and the `/` menu, so
 * each has a visible entry and the name people know from the CLI.
 */
export interface SessionTool {
  id: string;
  /** Its name after the slash, as the CLIs call it. */
  command: string;
  title: string;
  description: string;
  group: ToolGroup;
  icon: LucideIcon;
  /** Why it cannot be used now, in words. */
  blocked?: string;
  run(): void;
  /** Set when words may follow the command (`/rename New name`): runs it with them. */
  runWith?(words: string): void;
}

/** Opens the agent settings popover of a session from elsewhere (the menu, `/model`). */
export const useAgentSettingsUi = create<{ open: string | null; setOpen(sessionId: string | null): void }>((set) => ({
  open: null,
  setOpen: (open) => set({ open }),
}));

/** HI-21: which session's digest dialog is open. */
export const useDigestUi = create<{ sessionId: string | null; open(sessionId: string): void; close(): void }>((set) => ({
  sessionId: null,
  open: (sessionId) => set({ sessionId }),
  close: () => set({ sessionId: null }),
}));

const BUSY = 'Wait for the turn to finish';

/** Opens the agent's instruction file, or offers a message that asks for one when there is none. */
async function openInstructions(session: Session) {
  const name = INSTRUCTION_FILES[session.agentId];
  const path = joinPath(session.worktreePath!, name);
  const found = await host.call('files.read', { path }).then(
    () => true,
    () => false,
  );
  const s = useStore.getState();
  if (found) return s.openEditor(path, session.id);
  const init = s.views[session.id]?.commands.some((c) => c.name === 'init');
  s.set({ composerDraft: { sessionId: session.id, text: init ? '/init' : `Write an ${name} for this repository: what it is, how to build and test it, and the rules to follow.` } });
  s.toast(`This repository has no ${name} yet. Send the message to have one written.`);
}

/** The tools of a session, in menu order. Reads the stores once; call it when a menu opens. */
export function sessionTools(session: Session): SessionTool[] {
  const s = useStore.getState();
  const view = s.views[session.id];
  const items = view?.items ?? [];
  const turns = s.turns[session.id] ?? [];
  const agent = agentLabel(session.agentId);
  const live = isLive(session.state);
  const ended = isTerminal(session.state);
  const last = turns.at(-1);
  const answer = lastAnswer(items);
  const installed = s.agents.find((a) => a.id === session.agentId)?.path;
  const plan = view?.modes.find((m) => m.id === 'plan');
  const markdown = useReplyFormat.getState().format === 'markdown';
  const over = ended ? 'This session has ended' : undefined;
  const block = (why: string | undefined | false | null) => (why ? { blocked: why } : {});

  const tools: (SessionTool | null)[] = [
    {
      id: 'clear', command: 'clear', group: 'Conversation', icon: RotateCcw, title: 'Fresh start',
      description: 'Same worktree, new conversation, with a brief you check',
      ...block(over ?? (canFreshStart(session) ? undefined : 'Available when the session is Ready')),
      run: () => openFreshStart(session.id),
    },
    {
      id: 'rewind', command: 'rewind', group: 'Conversation', icon: Undo2, title: 'Undo the last turn',
      description: 'The files go back to how they were before it',
      ...block(over ?? (live ? BUSY : last?.startCheckpoint ? undefined : 'No turn to undo yet')),
      run: () =>
        last &&
        s.ask({
          title: `Undo turn ${last.index + 1}?`,
          body: `The worktree goes back to how it was before turn ${last.index + 1}. Every change from that turn is lost, including files it created.`,
          confirmLabel: 'Undo turn',
          danger: true,
          onConfirm: () => void attempt(() => host.call('sessions.undoTurn', { sessionId: session.id, turnIndex: last.index })),
        }),
    },
    {
      id: 'fork', command: 'fork', group: 'Conversation', icon: GitFork, title: 'Fork from here',
      description: 'A new session from the last finished turn',
      ...block(turns.some((t) => t.endCheckpoint) ? undefined : 'Available after the first turn'),
      run: () => {
        const from = turns.findLast((t) => t.endCheckpoint);
        if (from?.endCheckpoint) s.set({ newSession: { title: `Fork of ${givenTitle(session)}`, baseRef: from.endCheckpoint } });
      },
    },
    { id: 'resume', command: 'resume', group: 'Conversation', icon: History, title: 'Continue from a CLI', description: 'Pick up what you started in a terminal', run: () => s.set({ cliSessionsOpen: true }) },
    {
      id: 'copy', command: 'copy', group: 'Conversation', icon: Copy, title: 'Copy the last answer', description: 'As the Markdown the agent wrote',
      ...block(answer ? undefined : 'No answer yet'),
      run: () => answer && void copyText(answer, 'Answer copied.'),
    },
    {
      id: 'export', command: 'export', group: 'Conversation', icon: FileDown, title: 'Copy the conversation', description: 'Everything said here, as Markdown',
      ...block(items.length ? undefined : 'Nothing said yet'),
      run: () => void copyText(transcriptMarkdown(givenTitle(session), agent, items), 'Conversation copied.'),
    },
    {
      id: 'digest', command: 'digest', group: 'Conversation', icon: FileOutput, title: 'Save session digest',
      description: 'One offline file to send someone: answers, checks and the diff, redacted',
      ...block(items.length ? undefined : 'Nothing said yet'),
      run: () => useDigestUi.getState().open(session.id),
    },
    {
      id: 'rename', command: 'rename', group: 'Conversation', icon: PencilLine, title: 'Rename', description: 'The name this session shows everywhere',
      run: () => useRename.getState().start(session.id, 'header'),
      runWith: (words) => void renameSession(session, words),
    },
    {
      id: 'model', command: 'model', group: 'Agent', icon: SlidersHorizontal, title: 'Model and settings', description: 'Model, effort and what else the agent offers',
      ...block(over),
      run: () => useAgentSettingsUi.getState().setOpen(session.id),
    },
    plan && view?.modeId !== plan.id
      ? {
          id: 'plan', command: 'plan', group: 'Agent', icon: ListTodo, title: 'Plan first', description: 'The agent proposes before it changes anything',
          ...block(over),
          run: () => void attempt(() => host.call('sessions.setMode', { sessionId: session.id, modeId: plan.id })),
        }
      : null,
    {
      id: 'handoff', command: 'handoff', group: 'Agent', icon: ArrowRightLeft, title: 'Hand off', description: 'Continue this work with another agent',
      ...block(over ?? (live ? BUSY : undefined)),
      run: () => s.set({ handOffSessionId: session.id }),
    },
    session.compareGroup
      ? { id: 'compare', command: 'compare', group: 'Agent', icon: Columns2, title: 'Compare', description: 'Beside the others started from the same prompt', run: () => s.set({ compareGroup: session.compareGroup }) }
      : null,
    { id: 'btw', command: 'btw', group: 'Agent', icon: MessageCircleQuestion, title: 'Ask aside', description: 'A side question that does not disturb the work', run: () => useAsideStore.getState().openBox(session.id) },
    { id: 'tasks', command: 'tasks', group: 'Agent', icon: Layers, title: 'Background work', description: 'Sub-agents and background tasks', run: () => s.set({ subagents: { sessionId: session.id, source: 'session', cwd: null, selected: null } }) },
    {
      id: 'terminal-ui', command: 'cli', group: 'Agent', icon: SquareTerminal, title: 'Continue in terminal', description: `This conversation in ${agent}, on the Terminals page`,
      ...block(terminalBlocked(session, !!installed)),
      run: () => continueInTerminal(session),
    },
    { id: 'diff', command: 'diff', group: 'Project', icon: GitCompareArrows, title: 'Review changes', description: 'Every change of this session, ready to land', run: () => s.setTab('review') },
    {
      id: 'memory', command: 'memory', group: 'Project', icon: BookOpenText, title: 'Project instructions', description: `${INSTRUCTION_FILES[session.agentId]}, which ${agent} reads first`,
      ...block(session.worktreePath ? undefined : 'The worktree is gone'),
      run: () => void openInstructions(session),
    },
    { id: 'mcp', command: 'mcp', group: 'Project', icon: Plug, title: 'MCP servers', description: 'The tools sessions can reach', run: () => s.set({ mcpOpen: true }) },
    { id: 'skills', command: 'skills', group: 'Project', icon: Sparkles, title: 'Skills', description: 'What agents can load for a task', run: () => s.setTab('skills') },
    { id: 'permissions', command: 'permissions', group: 'Project', icon: ShieldCheck, title: 'Approval rules', description: 'What is allowed or refused without asking', run: () => s.set({ settingsOpen: true }) },
    { id: 'usage', command: 'usage', group: 'View', icon: Activity, title: 'Usage', description: 'Tokens, cost and limits of every CLI', run: openUsage },
    {
      id: 'format', command: 'format', group: 'View', icon: Pilcrow, title: markdown ? 'Show plain text' : 'Show Markdown', description: markdown ? 'Replies as the plain text the agent sent' : 'Replies with headings, lists and code',
      run: () => useReplyFormat.getState().setFormat(markdown ? 'plain' : 'markdown'),
    },
    { id: 'protocol', command: 'protocol', group: 'View', icon: ScrollText, title: 'Protocol', description: 'Every message between ADE and the agent', run: () => s.set({ protocolSessionId: session.id }) },
  ];
  return tools.filter((t): t is SessionTool => t !== null);
}

/** A `/` menu entry that ADE runs itself instead of sending it to the agent. */
export interface ToolCommand extends AvailableCommand {
  tool: SessionTool;
}
export const isToolCommand = (c: AvailableCommand): c is ToolCommand => 'tool' in c;

/** ADE's tools as `/` entries. A command the agent offers under the same name wins; a blocked tool is left out. Pure. */
export function toolCommands(tools: readonly SessionTool[], offered: readonly AvailableCommand[]): ToolCommand[] {
  const taken = new Set(offered.map((c) => c.name));
  return tools.filter((t) => !t.blocked && !taken.has(t.command)).map((tool) => ({ name: tool.command, description: `${tool.title}. ${tool.description}.`, tool }));
}

/** What a message such as `/rename New name` runs in ADE, or null for an ordinary message. Pure. */
export function toolWithWords(tools: readonly SessionTool[], offered: readonly AvailableCommand[], text: string): (() => void) | null {
  const typed = /^\s*\/(\S+)\s+(\S.*?)\s*$/.exec(text);
  const tool = typed && toolCommands(tools, offered).find((c) => c.name === typed[1])?.tool;
  return tool?.runWith ? () => tool.runWith!(typed![2]!) : null;
}

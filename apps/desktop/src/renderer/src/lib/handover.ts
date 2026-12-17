import { AGENT_LABELS, type AgentCli, type CommandBlock, type Session, type TerminalInfo } from '@ade/contracts';
import { isLive, isTerminal } from '@ade/session-core';
import { detectAgentCli } from '@ade/shell-integration/agent-alert';
import { create } from 'zustand';
import { agentUiCommand } from './agent-ui.ts';
import { host, pty } from './bridge.ts';
import { openSession } from './open-session.ts';
import { attempt, useStore } from './store.ts';
import { useTerminals } from './terminals.ts';

/** SM-23: a conversation moves between a session and the agent's own CLI in a terminal. */

/** Why a session cannot go on in a terminal now, or null when it can. Pure. */
export function terminalBlocked(session: Session, installed: boolean): string | null {
  const label = AGENT_LABELS[session.agentId];
  if (isTerminal(session.state)) return 'This session has ended';
  if (!agentUiCommand(session.agentId, session.agentSessionId)) return `${label} has no CLI of its own`;
  if (!installed) return `${label} was not found on this computer`;
  if (!session.worktreePath) return 'The worktree is not there yet';
  if (session.containment === 'wsl') return 'This session runs inside WSL; open the agent from a WSL shell';
  if (session.state === 'queued' || isLive(session.state)) return 'Wait for the agent to finish, or stop it first';
  return null;
}

/** Continue in terminal: ADE's agent stops, and the CLI opens the same conversation in a smart terminal. */
export function continueInTerminal(session: Session) {
  const s = useStore.getState();
  const ui = agentUiCommand(session.agentId, session.agentSessionId);
  if (!ui || !session.worktreePath) return;
  const label = AGENT_LABELS[session.agentId];
  const go = () =>
    void attempt(async () => {
      const { env } = await host.call('sessions.detach', { sessionId: session.id });
      const terminals = useTerminals.getState();
      const base = { cwd: session.worktreePath!, sessionId: session.id, title: label, env };
      // Remote workspaces have no smart terminals: there the CLI is the terminal's only program.
      const remote = s.workspaces.find((w) => w.id === session.workspaceId)?.remote;
      const terminal = remote ? null : await terminals.create({ ...base, kind: 'smart' });
      if (terminal?.smart) {
        const run = await pty.call('pty.runWhenReady', { id: terminal.id, command: ui.command.join(' ') });
        if (!run.started) s.toast(`The terminal was not ready in time. Type: ${ui.command.join(' ')}`);
      } else {
        if (terminal) await terminals.close(terminal.id);
        await terminals.create({ ...base, kind: 'agent-ui', command: ui.command, agentId: session.agentId });
      }
      return true;
    });
  const show = () => {
    s.set({ tab: 'terminals' });
    go();
  };
  // Asked only when something is different there; otherwise the way back is one click.
  const notes = [
    ui.resumes ? '' : 'The conversation has not started yet, so the CLI starts a new one.',
    session.containment !== 'none' ? "The CLI runs outside ADE's sandbox." : '',
  ].filter(Boolean);
  if (!notes.length) return show();
  s.ask({ title: 'Continue in a terminal?', body: notes.join(' '), confirmLabel: 'Continue', onConfirm: show });
}

export interface HeldCli {
  agentId: AgentCli;
  command: string;
  cwd: string;
  startedAt: number | null;
  running: boolean;
}

/** The agent CLI that runs in a terminal, or else the one that ran there last. Pure. */
export function heldCli(terminal: Pick<TerminalInfo, 'kind' | 'cwd' | 'agentId'> & { exited: boolean }, blocks: readonly CommandBlock[]): HeldCli | null {
  if (terminal.kind === 'agent-ui') {
    const agentId = terminal.agentId;
    return agentId && agentId !== 'fake' ? { agentId, command: '', cwd: terminal.cwd, startedAt: null, running: !terminal.exited } : null;
  }
  for (const b of [...blocks].reverse()) {
    const agentId = detectAgentCli(b.command);
    if (agentId) return { agentId, command: b.command, cwd: b.cwd ?? terminal.cwd, startedAt: b.startedAt, running: b.endedAt === null && !terminal.exited };
  }
  return null;
}

/** Terminals whose conversation is on its way to the Sessions page. */
export const useHandovers = create<{ busy: Readonly<Record<string, true>> }>(() => ({ busy: {} }));

/** Continue in Sessions: the CLI is closed when it still runs, and its conversation opens as a session. */
export async function continueInSessions(terminalId: string): Promise<void> {
  const { terminals, blocks } = useTerminals.getState();
  const terminal = terminals[terminalId];
  if (!terminal || useHandovers.getState().busy[terminalId]) return;
  const s = useStore.getState();
  const cli = heldCli(terminal, blocks[terminalId] ?? []);
  if (!cli) return s.toast('No agent CLI has run in this terminal yet. Start claude, codex or opencode here first.', 'danger');
  useHandovers.setState((h) => ({ busy: { ...h.busy, [terminalId]: true } }));
  try {
    const done = await attempt(async () => {
      if (cli.running && !(await pty.call('pty.endCli', { id: terminalId })).ended) {
        throw new Error(`${AGENT_LABELS[cli.agentId]} is still open in the terminal. Close it there, then try again.`);
      }
      return host.call('sessions.fromTerminal', { agentId: cli.agentId, command: cli.command.slice(0, 10_000), cwd: cli.cwd, startedAt: cli.startedAt, sessionId: terminal.sessionId });
    });
    if (!done) return;
    if (done.session.workspaceId === useStore.getState().workspaceId) useStore.getState().upsertSession(done.session);
    await openSession(done.session.id, done.session.workspaceId);
  } finally {
    useHandovers.setState((h) => {
      const busy = { ...h.busy };
      delete busy[terminalId];
      return { busy };
    });
  }
}

let wired = false;
/** Listens for `ade continue` run in a terminal. Safe to call more than once. */
export function wireHandover() {
  if (wired) return;
  wired = true;
  pty.on('pty.continueHere', ({ id }) => void continueInSessions(id));
}

import { realpathSync } from 'node:fs';
import { AGENT_LABELS, RpcError, type AgentId, type Session } from '@ade/contracts';
import type { ListedSession } from '@ade/acp-client';
import { git } from '@ade/git';
import { heldConversation, isTerminal, resumedConversation } from '@ade/session-core';
import { isSameOrInside } from '@ade/shell-integration/paths';
import type { Repositories } from './repositories.ts';
import type { SessionService } from './session-service.ts';

export interface FromTerminal {
  agentId: AgentId;
  command: string;
  cwd: string;
  startedAt: number | null;
  sessionId: string | null;
}

interface Deps {
  repos: Repositories;
  sessions: Pick<SessionService, 'create' | 'takeBack'>;
  /** The conversations an agent keeps for a folder; null when it does not list them (Gemini CLI). */
  list: (agentId: AgentId, cwd: string) => Promise<ListedSession[] | null>;
}

const real = (path: string) => {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
};

/**
 * SM-23: the conversation an agent CLI holds, or held, in a terminal goes on in a session. When it is a session's own
 * (it was continued in the terminal before), that session takes it back. Any other gets a new session in its own
 * worktree, starting from the folder the CLI worked in: its commit, and what was not committed there.
 */
export async function continueFromTerminal(from: FromTerminal, { repos, sessions, list }: Deps): Promise<{ session: Session; created: boolean }> {
  const label = AGENT_LABELS[from.agentId];
  const cwd = real(from.cwd);
  const open = repos.workspaces.list().flatMap((w) => repos.sessions.list(w.id).filter((s) => !isTerminal(s.state) && s.worktreePath && !s.benchRunId && !s.loopRunId));
  // A session in the user's checkout (CN-08) takes its own conversation back, but not whatever else ran in that folder.
  const worktrees = open.filter((s) => !s.inPlace);
  const inside = (folder: string) => isSameOrInside(cwd, real(folder), process.platform);
  const home = worktrees.find((s) => inside(s.worktreePath!)) ?? worktrees.find((s) => s.id === from.sessionId) ?? null;
  const workspace = home
    ? repos.workspaces.get(home.workspaceId)
    : repos.workspaces.list().filter((w) => inside(w.rootPath)).sort((a, b) => b.rootPath.length - a.rootPath.length)[0];
  if (!workspace) throw new RpcError('not_found', `${label} ran in ${from.cwd}, which is in no repository open in ADE. Open that repository first.`);
  if (workspace.remote) throw new RpcError('remote_unsupported', 'Continuing from a terminal works in repositories on this computer, not in remote ones yet.');

  const listed = await list(from.agentId, cwd);
  const asked = resumedConversation(from.command);
  const held = listed ? heldConversation(listed, from.command, from.startedAt) : null;
  // A CLI that does not list its conversations can still give back the one ADE handed it.
  const id = held?.sessionId ?? (asked && open.some((s) => s.agentSessionId === asked) ? asked : null);
  if (!id) {
    throw new RpcError(
      'no_conversation',
      listed ? `${label} keeps no conversation for ${from.cwd} yet. Say something to it first.` : `${label} does not tell ADE which conversations it keeps, so only one that came from a session in ADE can go back.`,
    );
  }
  // Some CLIs go on under a new id when they open a conversation: it is still the session it was opened from.
  const owner = open.find((s) => s.agentSessionId === id && s.agentId === from.agentId) ?? (asked && asked !== id ? open.find((s) => s.agentSessionId === asked && s.agentId === from.agentId) : undefined);
  if (owner) {
    await sessions.takeBack(owner.id, id);
    return { session: repos.sessions.require(owner.id), created: false };
  }
  const folder = home?.worktreePath ?? workspace.rootPath;
  const head = (await git(['rev-parse', 'HEAD'], { cwd: folder })).trim();
  const session = await sessions.create(
    { workspaceId: workspace.id, agentId: from.agentId, prompt: [], permissionProfile: 'ask', bringChanges: true, baseRef: head, continueFrom: id, ...(held?.title?.trim() ? { title: held.title.trim().slice(0, 200) } : {}) },
    { bringFrom: folder },
  );
  return { session, created: true };
}

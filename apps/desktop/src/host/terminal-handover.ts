import { realpathSync } from 'node:fs';
import { AGENT_LABELS, RpcError, type AgentId, type Session } from '@ade/contracts';
import type { ListedSession } from '@ade/acp-client';
import { git } from '@ade/git';
import { heldConversation, isLive, isTerminal, resumedConversation } from '@ade/session-core';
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
  /** Every conversation an agent keeps, of any folder; null when it does not list them (Gemini CLI). */
  list: (agentId: AgentId, cwd: string) => Promise<ListedSession[] | null>;
}

const real = (path: string) => {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
};

/** Where the CLI worked: the open sessions, the session whose worktree it is, and the repository. Throws when none can take it. */
function placeOf(from: FromTerminal, repos: Repositories) {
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
  const asked = resumedConversation(from.command, from.agentId);
  return { cwd, open, home, workspace, asked, owned: open.find((s) => asked !== null && s.agentSessionId === asked && s.agentId === from.agentId) };
}

const unlisted = (agentId: AgentId) => new RpcError('no_conversation', `${AGENT_LABELS[agentId]} does not tell ADE which conversations it keeps, so only one that came from a session in ADE can go back.`);

/** SM-23: throws when the conversation in a terminal cannot go on in a session, so that its CLI is not closed for nothing. */
export async function checkFromTerminal(from: FromTerminal, { repos, list }: Pick<Deps, 'repos' | 'list'>): Promise<void> {
  const { owned } = placeOf(from, repos);
  if (owned && isLive(owned.state)) throw new RpcError('busy', `${AGENT_LABELS[from.agentId]} is working on this conversation in ADE. Wait for it to finish, or stop it first.`);
  if (!owned && !(await list(from.agentId, real(from.cwd)))) throw unlisted(from.agentId);
}

/**
 * The conversations a CLI in `cwd` can have held. An agent lists all it keeps, for every folder: one of another folder
 * is never taken, however new it is. One that names a folder above (a CLI that keeps them by repository) counts only
 * when none names this one. Pure.
 */
export function conversationsOf<T extends Pick<ListedSession, 'sessionId' | 'cwd'>>(listed: readonly T[], cwd: string, root: string, asked: string | null): T[] {
  const at = listed.map((c) => ({ c, folder: real(c.cwd) }));
  const same = (a: string, b: string) => isSameOrInside(a, b, process.platform) && isSameOrInside(b, a, process.platform);
  const here = at.filter((x) => x.c.sessionId === asked || same(x.folder, cwd));
  return (here.length ? here : at.filter((x) => isSameOrInside(cwd, x.folder, process.platform) && isSameOrInside(x.folder, root, process.platform))).map((x) => x.c);
}

/**
 * SM-23: the conversation an agent CLI holds, or held, in a terminal goes on in a session. When it is a session's own
 * (it was continued in the terminal before), that session takes it back. Any other gets a new session in its own
 * worktree, starting from the folder the CLI worked in: its commit, and what was not committed there.
 */
export async function continueFromTerminal(from: FromTerminal, { repos, sessions, list }: Deps): Promise<{ session: Session; created: boolean }> {
  const label = AGENT_LABELS[from.agentId];
  const { cwd, open, home, workspace, asked, owned } = placeOf(from, repos);
  const all = await list(from.agentId, cwd);
  const listed = all && conversationsOf(all, cwd, real(home?.worktreePath ?? workspace.rootPath), asked);
  const held = listed ? heldConversation(listed, from.command, from.agentId, from.startedAt) : null;
  // A CLI that does not list its conversations can still give back the one ADE handed it.
  const id = held?.sessionId ?? owned?.agentSessionId ?? null;
  if (!id) throw listed ? new RpcError('no_conversation', `${label} keeps no conversation for ${from.cwd} yet. Say something to it first.`) : unlisted(from.agentId);
  // Some CLIs go on under a new id when they open a conversation: it is still the session it was opened from.
  const owner = open.find((s) => s.agentSessionId === id && s.agentId === from.agentId) ?? owned;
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

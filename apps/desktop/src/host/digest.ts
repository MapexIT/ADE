import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { AGENT_LABELS, type SessionDigest } from '@ade/contracts';
import { git, PATCH_FLAGS, snapshot } from '@ade/git';
import { buildDigest, digestFileName, givenTitle, isTerminal, makeRedactor, STATE_LABELS, type DigestChanges } from '@ade/session-core';
import type { Repositories } from './repositories.ts';
import type { TraceService } from './trace.ts';

/** The most patch a digest carries; a longer one is cut at a file boundary. */
export const DIGEST_PATCH_LIMIT = 5 * 1024 * 1024;

export interface DigestDeps {
  repos: Repositories;
  trace: Pick<TraceService, 'changesByPrompt'>;
  userData: string;
  home?: string;
  now?: () => Date;
}

/** Cuts a patch to `limit` characters at the start of a file, so no file is shown half. Pure. */
export function cutPatch(patch: string, limit: number): { patch: string; truncated: boolean } {
  if (patch.length <= limit) return { patch, truncated: false };
  const at = patch.lastIndexOf('\ndiff --git ', limit);
  return { patch: at > 0 ? patch.slice(0, at + 1) : '', truncated: true };
}

/** The session's changes: the worktree as it is now, or, once it is gone, the last checkpoint if Git still has it. */
async function changesOf(deps: DigestDeps, sessionId: string): Promise<DigestChanges> {
  const s = deps.repos.sessions.require(sessionId);
  const ws = deps.repos.workspaces.get(s.workspaceId);
  if (!s.baseCommit) return { kind: 'none', reason: 'This session has no worktree, so it has no changes to show.' };
  const diff = (cwd: string, to: string) => git(['-c', 'core.quotePath=false', 'diff', ...PATCH_FLAGS, '-M', s.baseCommit!, to], { cwd });
  if (s.worktreePath && !isTerminal(s.state) && existsSync(s.worktreePath)) {
    const now = await snapshot(s.worktreePath, null, 'ADE digest', s.inPlace);
    const cut = cutPatch(await diff(s.worktreePath, now), DIGEST_PATCH_LIMIT);
    const byPrompt = await deps.trace.changesByPrompt(sessionId).then(
      (c) => c.groups,
      () => null,
    );
    return { kind: 'patch', ...cut, byPrompt, note: null };
  }
  const last = deps.repos.turns.list(sessionId).findLast((t) => t.endCheckpoint)?.endCheckpoint;
  if (last && ws && existsSync(ws.rootPath)) {
    const patch = await diff(ws.rootPath, last).catch(() => null);
    if (patch !== null) return { kind: 'patch', ...cutPatch(patch, DIGEST_PATCH_LIMIT), byPrompt: null, note: "From the session's last checkpoint: its worktree is gone." };
  }
  return { kind: 'none', reason: "The changes are no longer kept: the session's worktree was removed." };
}

/**
 * HI-21: a session's digest as HTML and Markdown, redacted as the audit export is (HI-07). Nothing is written or
 * sent: the window saves the file the user picks.
 */
export async function sessionDigest(deps: DigestDeps, sessionId: string): Promise<SessionDigest> {
  const s = deps.repos.sessions.require(sessionId);
  const ws = deps.repos.workspaces.get(s.workspaceId);
  const generatedAt = (deps.now?.() ?? new Date()).toISOString();
  const title = givenTitle(s);
  const worktrees = ws ? deps.repos.sessions.list(ws.id).flatMap((x) => (x.worktreePath && x.worktreePath !== ws.rootPath ? [x.worktreePath] : [])) : [];
  const redactor = makeRedactor({ workspace: ws?.rootPath ?? '', userData: deps.userData, worktrees, home: deps.home ?? homedir() });
  const digest = buildDigest(
    {
      title,
      agent: AGENT_LABELS[s.agentId],
      agentId: s.agentId,
      workspaceName: ws?.name ?? 'Unknown workspace',
      startedAt: s.createdAt,
      endedAt: s.endedAt,
      state: STATE_LABELS[s.state],
      events: deps.repos.events.list(sessionId),
      changes: await changesOf(deps, sessionId),
      generatedAt,
    },
    redactor,
  );
  return { ...digest, htmlName: digestFileName(title, generatedAt, 'html'), markdownName: digestFileName(title, generatedAt, 'md') };
}

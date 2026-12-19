import { LINKED_BY_AGENT, LINKED_LIMITS, LINKED_PROMPT_ONLY, LINKED_REMOTE_NOTE, type LinkedView, type Workspace } from '@ade/contracts';

/** ST-12: a workspace offered as a linked repository in New session, and why it cannot be picked. */
export interface LinkOption {
  id: string;
  name: string;
  rootPath: string;
  /** Null when it can be picked. */
  reason: string | null;
}

/**
 * ST-12: the workspaces New session offers to link: every open workspace but the session's own, local ones only, in
 * name order. Remote and missing ones are listed with the reason, so the limit is visible.
 */
export function linkOptions(workspaces: readonly Workspace[], primaryId: string | null, chosen: readonly string[]): LinkOption[] {
  const full = chosen.length >= LINKED_LIMITS.repos;
  return workspaces
    .filter((w) => w.id !== primaryId && !chosen.includes(w.id))
    .map((w) => ({
      id: w.id,
      name: w.name,
      rootPath: w.remote ? `${w.remote.host}:${w.remote.path}` : w.rootPath,
      reason: w.remote ? LINKED_REMOTE_NOTE : w.missing ? 'Its folder is missing.' : full ? `At most ${LINKED_LIMITS.repos} linked repositories.` : null,
    }))
    .sort((a, b) => Number(a.reason !== null) - Number(b.reason !== null) || a.name.localeCompare(b.name));
}

/** ST-12: why linking is off for this start, or null. Mirrors the host's refusals so the dialog says it first. */
export function linkBlockedReason(opts: { mode: string; inPlace: boolean; remote: boolean; fenced: boolean; continued: boolean }): string | null {
  if (opts.mode !== 'agent') return 'Linked repositories are for one agent in one session.';
  if (opts.remote) return 'Linked repositories are not available for a remote workspace.';
  if (opts.inPlace) return 'A session in your checkout cannot link other repositories.';
  if (opts.fenced) return 'A fenced session cannot link other repositories: a fence covers one repository.';
  return null;
}

/** ST-12: the header chip, "Linked: api, web". */
export function linkedChipLabel(view: LinkedView): string {
  return `Linked: ${view.repos.filter((r) => r.position > 0).map((r) => r.name).join(', ')}`;
}

/** ST-12: how the agent was told about the linked folders, in words for the header; null before the agent started. */
export function linkedDirectoriesText(view: LinkedView): string | null {
  return view.directories === 'agent' ? LINKED_BY_AGENT : view.directories === 'prompt' ? LINKED_PROMPT_ONLY : null;
}

/** ST-12: the state of one repository in Review's switcher. */
export function linkedRepoState(repo: LinkedView['repos'][number]): string {
  if (repo.landed) return repo.landed.mode === 'apply' ? 'Landed: applied' : 'Landed: committed';
  if (repo.missing) return 'Worktree missing';
  return 'Not landed';
}

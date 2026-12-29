import { LINKED_LIMITS, LINKED_REMOTE_NOTE, type LandAllCheck, type LandAllRepoCheck, type LandAllResult, type LinkedRepo, type SessionEvent } from '@ade/contracts';
import { nameList } from './fence.ts';

/** ST-12: a workspace the user may pick as a linked repository, as the host knows it. */
export interface LinkCandidate {
  id: string;
  name: string;
  rootPath: string;
  /** HI-17: a workspace on another machine. */
  remote: boolean;
  /** HI-19: its folder is gone. */
  missing?: boolean;
}

/** What else the new session is, for the refusals of `linkProblem`. */
export interface LinkStart {
  primaryId: string;
  primaryRemote: boolean;
  inPlace: boolean;
  /** A fence set at start (Territory's "Start session here"). */
  fenced: boolean;
  /** HI-16 isolated copies (bench attempts). */
  isolated: boolean;
}

/**
 * ST-12: why the chosen linked repositories cannot be used, in words, or null when they can. Pure: `known` holds every
 * workspace the host knows. Rules: at most three, each once, never the session's own repository, only local
 * repositories that exist, and only for a plain session in a worktree.
 */
export function linkProblem(chosen: readonly string[], known: ReadonlyMap<string, LinkCandidate>, start: LinkStart): string | null {
  if (!chosen.length) return null;
  if (chosen.length > LINKED_LIMITS.repos) return `A session can link at most ${LINKED_LIMITS.repos} repositories.`;
  if (new Set(chosen).size !== chosen.length) return 'A repository is linked twice.';
  if (chosen.includes(start.primaryId)) return 'The session’s own repository cannot also be linked.';
  if (start.primaryRemote) return 'Linked repositories are not available for a remote workspace.';
  if (start.inPlace) return 'A session in your checkout cannot link other repositories.';
  if (start.isolated) return 'An isolated copy cannot link other repositories.';
  if (start.fenced) return 'A fenced session cannot link other repositories: a fence covers one repository.';
  const roots = new Set<string>();
  const primary = known.get(start.primaryId);
  if (primary) roots.add(primary.rootPath);
  for (const id of chosen) {
    const w = known.get(id);
    if (!w) return 'A linked repository is not an open workspace any more.';
    if (w.remote) return `${w.name}: ${LINKED_REMOTE_NOTE}`;
    if (w.missing) return `${w.name}: its folder is missing.`;
    if (roots.has(w.rootPath)) return `${w.name} is the same folder as another repository of this session.`;
    roots.add(w.rootPath);
  }
  return null;
}

/** One linked repository before its worktree exists: where it goes, from what. */
export interface LinkPlanInput {
  workspaceId: string;
  name: string;
  rootPath: string;
  baseCommit: string;
  /** ADE's worktrees folder for that workspace. */
  worktreesDir: string;
}

/**
 * ST-12: the worktree of each linked repository: the session's own branch name (agent/...) in the linked workspace's
 * worktrees folder, numbered 1 to 3 in the order chosen. `join` is `node:path` join (kept out of this pure module).
 */
export function planLinkedWorktrees(branch: string, links: readonly LinkPlanInput[], join: (...parts: string[]) => string): LinkedRepo[] {
  const leaf = branch.startsWith('agent/') ? branch.slice('agent/'.length) : branch;
  return links.slice(0, LINKED_LIMITS.repos).map((l, i) => ({
    position: i + 1,
    workspaceId: l.workspaceId,
    name: l.name,
    rootPath: l.rootPath,
    baseCommit: l.baseCommit,
    branch,
    worktreePath: join(l.worktreesDir, leaf),
  }));
}

/** ST-12: the session's linked repositories, from its events (none for a session without links). */
export function linkedReposOf(events: readonly SessionEvent[]): LinkedRepo[] {
  for (const e of events) if (e.type === 'links.set') return e.repos;
  return [];
}

export interface LandedRepo {
  mode: 'apply' | 'commit';
  at: string;
  commit: string | null;
  /** The worktree as it was when it landed. */
  snapshot?: string;
}

/** ST-12: the positions that landed (0 is the session's own repository), with how and when. */
export function landedPositions(events: readonly SessionEvent[]): Map<number, LandedRepo> {
  const out = new Map<number, LandedRepo>();
  for (const e of events) if (e.type === 'link.landed' && !out.has(e.position)) out.set(e.position, { mode: e.mode, at: e.ts, commit: e.commit, ...(e.snapshot ? { snapshot: e.snapshot } : {}) });
  return out;
}

/**
 * ST-12: the repositories that still have something to land. The session ends when this is empty: every repository
 * either landed or has no changes. `files` is the number of changed files now.
 */
export function leftToLand(repos: readonly { position: number; files: number; landed: boolean }[]): number[] {
  return repos.filter((r) => !r.landed && r.files > 0).map((r) => r.position);
}

/**
 * ST-12: Land all may go ahead only when every repository that has not landed and has changes passes its check.
 * Repositories with nothing to land, or that landed already, are not in the way.
 */
export function landAllVerdict(repos: readonly LandAllRepoCheck[]): LandAllCheck {
  const toLand = repos.filter((r) => !r.alreadyLanded && r.files > 0);
  const blocked = toLand.filter((r) => r.problem !== null);
  if (!toLand.length) return { ok: false, repos: [...repos], summary: 'Nothing is left to land in any repository.' };
  if (blocked.length) {
    return {
      ok: false,
      repos: [...repos],
      summary: `Nothing lands: ${blocked.map((r) => `${r.name} (${r.problem!.replace(/\.$/, '')})`).join('; ')}.`,
    };
  }
  const files = toLand.reduce((n, r) => n + r.files, 0);
  return {
    ok: true,
    repos: [...repos],
    summary: `Every check passed. ${files} file${files === 1 ? '' : 's'} in ${toLand.length === 1 ? toLand[0]!.name : `${toLand.length} repositories (${nameList(toLand.map((r) => r.name), LINKED_LIMITS.repos + 1)})`} will land.`,
  };
}

/** ST-12: what Land all did, naming exactly which repositories landed and which did not. */
export function landAllSummary(landed: LandAllResult['landed'], notLanded: LandAllResult['notLanded']): string {
  const max = LINKED_LIMITS.repos + 1;
  if (!notLanded.length) return landed.length ? `Landed ${nameList(landed.map((r) => r.name), max)}.` : 'Nothing landed.';
  const failed = notLanded.map((r) => `${r.name} (${r.reason.replace(/\.$/, '')})`).join('; ');
  return landed.length ? `Landed ${nameList(landed.map((r) => r.name), max)}. Not landed: ${failed}.` : `Nothing landed. Not landed: ${failed}.`;
}

/**
 * ST-12: the block added to the first prompt for an agent that does not take extra workspace roots. It names each
 * folder; nothing enforces it, which the session header says.
 */
export function linkedPromptNote(own: string, links: readonly Pick<LinkedRepo, 'name' | 'worktreePath'>[]): string {
  return [
    'This session also works in linked repositories. Each is a Git worktree on the same branch as this one; read and change files there as the task needs:',
    ...links.map((l) => `- ${l.name}: ${l.worktreePath}`),
    `Your own repository is ${own}.`,
  ].join('\n');
}

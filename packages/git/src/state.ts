import type { GitFileStatus, GitOperation } from '@ade/contracts';
import { join } from 'node:path';
import { outputPath, readFile, stat } from './fs.ts';
import { git } from './runner.ts';

/** HI-18: what the Git page shows of a folder: its branch, changed files, remotes, stashes, worktrees and more. Read-only. */

const CONFLICTS: Record<string, string> = {
  DD: 'Deleted on both sides',
  AU: 'Added on this side',
  UD: 'Changed here, deleted there',
  UA: 'Added on the other side',
  DU: 'Deleted here, changed there',
  AA: 'Added on both sides',
  UU: 'Changed on both sides',
};

export interface WorkingStatus {
  branch: string | null;
  head: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: GitFileStatus[];
}

/** Reads `git status --porcelain=v2 -z --branch`. Pure. */
export function parseStatus(out: string): WorkingStatus {
  const res: WorkingStatus = { branch: null, head: null, upstream: null, ahead: 0, behind: 0, files: [] };
  const tokens = out.split('\0');
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.startsWith('# branch.oid ')) res.head = t.slice(13) === '(initial)' ? null : t.slice(13);
    else if (t.startsWith('# branch.head ')) res.branch = t.slice(14) === '(detached)' ? null : t.slice(14);
    else if (t.startsWith('# branch.upstream ')) res.upstream = t.slice(18);
    else if (t.startsWith('# branch.ab ')) {
      const m = /\+(\d+) -(\d+)/.exec(t);
      res.ahead = Number(m?.[1] ?? 0);
      res.behind = Number(m?.[2] ?? 0);
    } else if (t.startsWith('? ')) res.files.push({ path: t.slice(2), oldPath: null, staged: null, unstaged: '?', conflict: null, submodule: false });
    else if (/^[12u] /.test(t)) {
      const fields = t[0] === '1' ? 8 : t[0] === '2' ? 9 : 10;
      const parts = t.split(' ');
      const path = parts.slice(fields).join(' ');
      const xy = parts[1]!;
      const letter = (c: string | undefined) => (c && 'AMDRCT'.includes(c) ? (c as 'A' | 'M' | 'D' | 'R' | 'C' | 'T') : null);
      const oldPath = t[0] === '2' ? (tokens[++i] ?? null) : null;
      const conflict = t[0] === 'u' ? (CONFLICTS[xy] ?? 'In conflict') : null;
      res.files.push({ path, oldPath, staged: conflict ? null : letter(xy[0]), unstaged: conflict ? null : letter(xy[1]), conflict, submodule: parts[2]!.startsWith('S') });
    }
  }
  return res;
}

export async function workingStatus(cwd: string): Promise<WorkingStatus> {
  return parseStatus(await git(['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all'], { cwd }));
}

/** The merge, rebase, cherry-pick, revert or bisect a folder is in the middle of, or null. */
export async function currentOperation(cwd: string): Promise<GitOperation | null> {
  const dir = outputPath(cwd, (await git(['rev-parse', '--git-dir'], { cwd })).trim());
  const has = (name: string) => stat(join(dir, name)).then(() => true, () => false);
  const num = (name: string) => readFile(join(dir, name)).then((b) => Number(b.toString('utf8').trim()) || null, () => null);
  if (await has('rebase-merge')) return { kind: 'rebase', step: await num('rebase-merge/msgnum'), total: await num('rebase-merge/end') };
  if (await has('rebase-apply')) return { kind: (await has('rebase-apply/applying')) ? 'apply' : 'rebase', step: await num('rebase-apply/next'), total: await num('rebase-apply/last') };
  if (await has('MERGE_HEAD')) return { kind: 'merge', step: null, total: null };
  if (await has('CHERRY_PICK_HEAD')) return { kind: 'cherry-pick', step: null, total: null };
  if (await has('REVERT_HEAD')) return { kind: 'revert', step: null, total: null };
  // Several commits picked at once: between two of them only the sequencer's list is left.
  if (await has('sequencer/todo')) {
    const todo = (await readFile(join(dir, 'sequencer/todo'))).toString('utf8');
    return { kind: /^\s*revert /m.test(todo) ? 'revert' : 'cherry-pick', step: null, total: null };
  }
  if (await has('BISECT_LOG')) return { kind: 'bisect', step: null, total: null };
  return null;
}

/**
 * Names the operation in progress, the same at each of its steps, so the undo of the whole can tell it from another
 * one begun since. Null when none is, or for a bisect.
 */
export async function operationMark(cwd: string): Promise<string | null> {
  const dir = outputPath(cwd, (await git(['rev-parse', '--git-dir'], { cwd })).trim());
  const text = (name: string) => readFile(join(dir, name)).then((b) => b.toString('utf8').trim(), () => '');
  for (const d of ['rebase-merge', 'rebase-apply']) {
    const orig = await text(`${d}/orig-head`);
    if (orig) return `rebase ${orig} ${await text(`${d}/onto`)}`;
  }
  const sequence = await text('sequencer/head');
  if (sequence) return `sequence ${sequence}`;
  const head = (await git(['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd, okCodes: [1] })).trim();
  for (const name of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD']) {
    const other = await text(name);
    if (other) return `${name} ${head} ${other}`;
  }
  return null;
}

export interface WorktreeEntry {
  path: string;
  head: string | null;
  branch: string | null;
  locked: string | null;
  missing: boolean;
}

/** Reads `git worktree list --porcelain`, with or without `-z`; the first entry is the main checkout. Pure. */
export function parseWorktreeList(out: string): WorktreeEntry[] {
  const list: WorktreeEntry[] = [];
  for (const t of out.split(out.includes('\0') ? '\0' : /\r?\n/)) {
    const last = list.at(-1);
    if (t.startsWith('worktree ')) list.push({ path: t.slice(9), head: null, branch: null, locked: null, missing: false });
    else if (!last) continue;
    else if (t.startsWith('HEAD ')) last.head = /^0+$/.test(t.slice(5)) ? null : t.slice(5);
    else if (t.startsWith('branch refs/heads/')) last.branch = t.slice(18);
    else if (t === 'locked' || t.startsWith('locked ')) last.locked = t.slice(7);
    else if (t === 'prunable' || t.startsWith('prunable ')) last.missing = true;
  }
  return list;
}

export async function listWorktrees(cwd: string): Promise<WorktreeEntry[]> {
  const list = ['worktree', 'list', '--porcelain'];
  // `-z` came with Git 2.36; before that a path holding a line break cannot be read.
  return parseWorktreeList(await git([...list, '-z'], { cwd }).catch(() => git(list, { cwd })));
}

/** Text with the user name and password some addresses carry left out. Pure. */
export const withoutCredentials = (text: string) => text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s'"]*@/gi, '$1');

/** Reads `git remote -v`. Pure. */
export function parseRemotes(out: string): { name: string; fetchUrl: string; pushUrl: string }[] {
  const map = new Map<string, { name: string; fetchUrl: string; pushUrl: string }>();
  for (const line of out.split(/\r?\n/)) {
    const m = /^(\S+)\t(.*) \((fetch|push)\)/.exec(line);
    if (!m) continue;
    const r = map.get(m[1]!) ?? { name: m[1]!, fetchUrl: '', pushUrl: '' };
    r[m[3] === 'fetch' ? 'fetchUrl' : 'pushUrl'] = withoutCredentials(m[2]!);
    map.set(r.name, r);
  }
  return [...map.values()];
}

export interface StashEntry {
  sha: string;
  message: string;
  time: number;
}

export async function listStashes(cwd: string): Promise<StashEntry[]> {
  const out = await git(['stash', 'list', '-z', '--format=%H%x1f%ct%x1f%gs'], { cwd }).catch(() => '');
  return out
    .split('\0')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [sha = '', time = '0', ...message] = l.split('\x1f');
      return { sha, time: Number(time) || 0, message: message.join('\x1f') };
    });
}

const SUBMODULE = { ' ': 'ok', '-': 'not-initialised', '+': 'different', U: 'conflict' } as const;

export async function listSubmodules(cwd: string): Promise<{ path: string; hash: string; state: 'ok' | 'not-initialised' | 'different' | 'conflict' }[]> {
  if (!(await stat(join(cwd, '.gitmodules')).then(() => true, () => false))) return [];
  const out = await git(['submodule', 'status'], { cwd }).catch(() => '');
  return out.split(/\r?\n/).flatMap((l) => {
    const m = /^([ +U-])([0-9a-f]+) (.*?)(?: \([^()]*\))?$/.exec(l);
    return m ? [{ path: m[3]!, hash: m[2]!, state: SUBMODULE[m[1] as keyof typeof SUBMODULE] }] : [];
  });
}

/** Newest first; an annotated tag's hash is the commit it names. */
export async function listTags(cwd: string): Promise<{ name: string; hash: string; annotated: boolean }[]> {
  const out = await git(['for-each-ref', '--sort=-creatordate', '--format=%(refname:strip=2)%1f%(objectname)%1f%(*objectname)', 'refs/tags'], { cwd });
  return out
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => {
      const [name = '', hash = '', peeled = ''] = l.split('\x1f');
      return { name, hash: peeled || hash, annotated: !!peeled };
    });
}

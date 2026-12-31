import { join } from 'node:path';
import { remoteFor } from '@ade/remote';
import { lstat, rm, tempDir } from './fs.ts';
import { git } from './runner.ts';

/** ST-13: making a folder a Git repository with a first commit, on this computer or a remote one. */

const LIST_LIMIT_MS = 30_000;
const COMMIT_LIMIT_MS = 240_000;
const FIRST_COMMIT = 'First commit';

/** Files that usually hold secrets. A first commit made by a button leaves them out; examples of them are fine. Pure. */
export function looksPrivate(path: string): boolean {
  const name = path.split('/').pop()!.toLowerCase();
  if (/\.(?:example|sample|template|dist)$/.test(name)) return false;
  return /^\.env(?:\..+)?$/.test(name) || /\.(?:pem|key|p12|pfx|jks|keystore|ppk)$/.test(name) || /^id_(?:rsa|dsa|ecdsa|ed25519)$/.test(name) || /^[._]netrc$/.test(name);
}

export interface NewFiles {
  files: string[];
  privateFiles: string[];
  /** Repositories inside the folder: Git would record them as broken submodules. */
  repositories: string[];
}

/** Splits what `git ls-files --others -z` printed. Pure. */
export function sortNewFiles(printed: string): NewFiles {
  const out: NewFiles = { files: [], privateFiles: [], repositories: [] };
  for (const p of printed.split('\0')) if (p) (p.endsWith('/') ? out.repositories : looksPrivate(p) ? out.privateFiles : out.files).push(p);
  return out;
}

/** The files Git does not know in `folder` (`.gitignore` applies). For a folder that is no repository, an empty one elsewhere is asked. */
export async function newFiles(folder: string, isRepository: boolean): Promise<NewFiles> {
  const list = (env: Record<string, string>) => git(['ls-files', '--others', '--exclude-standard', '-z'], { cwd: folder, env, timeoutMs: LIST_LIMIT_MS });
  if (isRepository) return sortNewFiles(await list({}));
  const there = (p: string) => remoteFor(p)?.toRemote(p) ?? p;
  const tmp = await tempDir(folder, 'ade-look-');
  try {
    await git(['init', '-q'], { cwd: tmp });
    return sortNewFiles(await list({ GIT_DIR: there(join(tmp, '.git')), GIT_WORK_TREE: there(folder) }));
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
}

export const hasCommit = (repo: string): Promise<boolean> => git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], { cwd: repo }).then(() => true, () => false);

export const isThere = (path: string): Promise<boolean> => lstat(path).then(() => true, () => false);

/**
 * Makes `folder` a repository (unless it is one) and gives it its first commit, with the files there or empty. No hook
 * runs. When something fails, a `.git` made here is taken away again, so the folder is as it was.
 */
export async function startRepository(folder: string, commitFiles: boolean): Promise<void> {
  const made = !(await isThere(join(folder, '.git')));
  try {
    if (made) {
      await git(['init', '-q'], { cwd: folder });
      const branch = (await git(['config', 'init.defaultBranch'], { cwd: folder, okCodes: [1] })).trim();
      if (!branch) await git(['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd: folder });
    }
    let tree: string;
    if (commitFiles) {
      const { files } = await newFiles(folder, true);
      await git(['-c', 'core.safecrlf=false', 'update-index', '--add', '--remove', '-z', '--stdin'], { cwd: folder, input: files.map((f) => `${f}\0`).join(''), timeoutMs: COMMIT_LIMIT_MS });
      tree = await git(['write-tree'], { cwd: folder, timeoutMs: COMMIT_LIMIT_MS });
    } else {
      // Beside the index: what the user staged stays staged.
      tree = await git(['mktree'], { cwd: folder, input: '' });
    }
    const commit = (await git(['commit-tree', tree.trim(), '-m', FIRST_COMMIT], { cwd: folder })).trim();
    // The empty old value: only while there is no commit yet.
    await git(['update-ref', '-m', 'commit (initial): First commit', 'HEAD', commit, ''], { cwd: folder });
  } catch (err) {
    if (made) await rm(join(folder, '.git'), { recursive: true, force: true }).catch(() => undefined);
    throw err;
  }
}

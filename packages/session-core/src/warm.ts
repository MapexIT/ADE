/**
 * CN-14 Warm worktrees: the pure part. A spare worktree has the workspace setup (CN-02) already run in it. Whether that
 * setup can be reused for another commit is decided by its inputs: the setup commands and the files at the commit that
 * an install reads (lockfiles, package manifests, tool versions, `.ade/workspace.yaml`). Nothing here touches the disk.
 */

/** Lockfiles: a change here is named "the lockfile changed". */
export const LOCKFILE_NAMES: ReadonlySet<string> = new Set([
  'pnpm-lock.yaml',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'Cargo.lock',
  'poetry.lock',
  'uv.lock',
  'Pipfile.lock',
  'pdm.lock',
  'Gemfile.lock',
  'composer.lock',
  'go.sum',
  'packages.lock.json',
  'gradle.lockfile',
  'mix.lock',
  'pubspec.lock',
  'flake.lock',
]);

/** Other files an install or a toolchain reads. */
const MANIFEST_NAMES: ReadonlySet<string> = new Set([
  'package.json',
  'pnpm-workspace.yaml',
  '.npmrc',
  '.yarnrc.yml',
  '.nvmrc',
  '.node-version',
  '.tool-versions',
  'Cargo.toml',
  'rust-toolchain',
  'rust-toolchain.toml',
  'pyproject.toml',
  'Pipfile',
  'requirements.txt',
  'Gemfile',
  'composer.json',
  'go.mod',
  'global.json',
  'Directory.Packages.props',
]);

/** The key the setup commands are kept under, beside the file paths. */
export const SETUP_COMMANDS_KEY = '<setup commands>';
/** Folders whose files never count, even when Git tracks them. */
const SKIPPED_FOLDERS = ['node_modules/', 'vendor/'];

/** Whether a repository path (with `/`) is an input of the workspace setup. */
export function isSetupInput(path: string): boolean {
  if (path === '.ade/workspace.yaml') return true;
  if (SKIPPED_FOLDERS.some((f) => path.startsWith(f) || path.includes(`/${f}`))) return false;
  const name = path.slice(path.lastIndexOf('/') + 1);
  return LOCKFILE_NAMES.has(name) || MANIFEST_NAMES.has(name) || /^requirements[-.\w]*\.txt$/.test(name);
}

/** What a setup depends on: blob id by path, and the setup commands as one line each. */
export type SetupInputs = Readonly<Record<string, string>>;

/**
 * The inputs from `git ls-tree -r -z --full-tree <commit>` (entries `<mode> <type> <id>\t<path>`, NUL-separated) and
 * the workspace's setup commands.
 */
export function setupInputs(lsTree: string, setupCommands: readonly (string | readonly string[])[]): SetupInputs {
  const out: Record<string, string> = {};
  for (const entry of lsTree.split('\0')) {
    const tab = entry.indexOf('\t');
    if (tab < 0) continue;
    const [, type, id] = entry.slice(0, tab).split(' ');
    const path = entry.slice(tab + 1);
    if (type === 'blob' && id && isSetupInput(path)) out[path] = id;
  }
  out[SETUP_COMMANDS_KEY] = setupCommands.map((c) => (typeof c === 'string' ? c : JSON.stringify(c))).join('\n');
  return out;
}

/** One stable text for the inputs, to hash: the same inputs always give the same text. */
export function canonicalInputs(inputs: SetupInputs): string {
  return Object.keys(inputs)
    .sort()
    .map((k) => `${k}\0${inputs[k]}`)
    .join('\n');
}

/** Why a spare's setup cannot be reused, in words that finish "setup rerun because ...". Null when it can. */
export function inputsChange(before: SetupInputs, after: SetupInputs): string | null {
  const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => before[k] !== after[k]).sort();
  if (!changed.length) return null;
  const files = changed.filter((k) => k !== SETUP_COMMANDS_KEY);
  const locks = files.filter((f) => LOCKFILE_NAMES.has(f.slice(f.lastIndexOf('/') + 1)));
  const list = (paths: string[]) => (paths.length <= 2 ? paths.join(' and ') : `${paths[0]} and ${paths.length - 1} more`);
  if (locks.length) return `the lockfile changed (${list(locks)})`;
  if (changed.includes(SETUP_COMMANDS_KEY)) return 'the setup commands changed';
  return files.length === 1 ? `${files[0]} changed` : `${files.length} setup files changed (${list(files)})`;
}

/** The timeline line of a session that started from a spare. */
export function warmNotice(rerunBecause: string | null): string {
  return rerunBecause ? `Started from a warm worktree; setup rerun because ${rerunBecause}.` : 'Started from a warm worktree, setup reused.';
}

export const WARM_MAX = 3;

export interface RefillInput {
  /** The workspace's setting, 0 to 3. */
  wanted: number;
  /** Spares that exist or are being made. */
  have: number;
  remote: boolean;
  /** A session is starting or working, or a session setup runs. */
  busy: boolean;
  /** Null while main has not said yet. */
  onBattery: boolean | null;
  /** The setup already failed for these inputs: not tried again until they change. */
  failedForCurrent: boolean;
}

export type RefillDecision = { make: true } | { make: false; why: string | null };

/** Whether to make one more spare now, and when not, why in words for the page (null: nothing is missing). */
export function refillDecision(i: RefillInput): RefillDecision {
  if (i.remote) return { make: false, why: 'Warm worktrees are off for remote workspaces in this version.' };
  if (i.have >= Math.min(i.wanted, WARM_MAX)) return { make: false, why: null };
  if (i.failedForCurrent) return { make: false, why: 'The workspace setup failed in a spare. ADE tries again when the setup or its files change.' };
  if (i.onBattery) return { make: false, why: 'Waiting: the computer runs on battery.' };
  if (i.busy) return { make: false, why: 'Waiting until no agent is starting or working.' };
  return { make: true };
}

/** A spare's fingerprint state for the Worktrees page. */
export function spareStateText(state: 'preparing' | 'ready', change: string | null): string {
  if (state === 'preparing') return 'Preparing: running the workspace setup';
  return change ? `Setup out of date: ${change}` : 'Setup matches the checkout';
}

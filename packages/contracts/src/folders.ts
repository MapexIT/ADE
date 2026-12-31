import { z } from 'zod';
import { RemoteHost } from './remote.ts';

/** ST-13: any folder as a workspace, and new folders, on this computer (`host: null`) or one reached over SSH. */
const Where = z.object({ host: RemoteHost.nullable() });
/** A full path, or `~/...` for the home folder of that computer. */
const FolderPath = z.string().trim().min(1).max(4096);

export const FOLDER_NAME_MAX = 100;

/** What a chosen folder is, before it is opened. */
export const FolderLook = z.object({
  /** The folder as that computer names it. */
  path: z.string(),
  name: z.string(),
  /** `no-commits`: a repository without a first commit. `plain`: not a repository. */
  state: z.enum(['repo', 'no-commits', 'plain']),
  /** The repository's own folder, when the chosen one is inside it. */
  repository: z.string().nullable(),
  /** Files a first commit would hold (`.gitignore` applies); null when they could not be counted in time. */
  files: z.number().int().nonnegative().nullable(),
  /** Files that look private (keys, `.env`) and stay out of it: the first few, and how many. */
  privateFiles: z.array(z.string()),
  privateCount: z.number().int().nonnegative(),
  /** Repositories inside the folder, which stay out of it too. */
  repositories: z.number().int().nonnegative(),
});
export type FolderLook = z.infer<typeof FolderLook>;

/** Whether a new folder can be made, in words. */
export const NewFolderCheck = z.object({
  /** Where the new folder will be, or null while that cannot be said. */
  path: z.string().nullable(),
  problem: z.string().nullable(),
  /** A free name close to the one asked for, when that one is taken. */
  suggestion: z.string().nullable(),
  /** Worth knowing, but no reason to stop. */
  notes: z.array(z.string()),
});
export type NewFolderCheck = z.infer<typeof NewFolderCheck>;

export const folderRequests = {
  look: Where.extend({ path: FolderPath }),
  check: Where.extend({ parent: FolderPath, name: z.string().max(300) }),
  create: Where.extend({ parent: FolderPath, name: z.string().max(300) }),
  makeRepository: Where.extend({ path: FolderPath, commitFiles: z.boolean() }),
};

/**
 * Why `name` cannot be a new folder's name, or null. The strictest computer's rules hold everywhere, so a repository
 * made on Linux can be cloned on Windows. Pure.
 */
export function folderNameProblem(name: string): string | null {
  const n = name.trim();
  if (!n) return 'Give the folder a name.';
  if (n.length > FOLDER_NAME_MAX || new TextEncoder().encode(n).length > 255) return `Use a shorter name (at most ${FOLDER_NAME_MAX} characters).`;
  if (/[\\/]/.test(n)) return 'Give one folder name, without / or \\.';
  // eslint-disable-next-line no-control-regex -- control characters are what this looks for
  if (/[<>:"|?*\u0000-\u001f\u007f]/.test(n)) return 'A folder name cannot contain < > : " | ? * or control characters.';
  if (/^\.+$/.test(n) || /^\.git$/i.test(n)) return `"${n}" cannot be a folder's name.`;
  if (n.endsWith('.')) return 'A folder name cannot end with a full stop.';
  if (n.startsWith('-') || n.startsWith('~')) return `A folder name cannot start with ${n[0]}.`;
  if (/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(n)) return `Windows keeps the name "${n}" for itself.`;
  return null;
}

/** `name`, or `name-2`, `name-3`... : the first that is not among `taken`, whatever the case or accents' form. Pure. */
export function freeFolderName(name: string, taken: readonly string[]): string {
  const key = (s: string) => s.normalize('NFC').toLowerCase();
  const used = new Set(taken.map(key));
  if (!used.has(key(name))) return name;
  for (let n = 2; ; n++) {
    const end = `-${n}`;
    const next = `${name.slice(0, FOLDER_NAME_MAX - end.length)}${end}`;
    if (!used.has(key(next))) return next;
  }
}

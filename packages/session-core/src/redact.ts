import { redactSecretsCounted } from '@ade/contracts';

/** The local folders an export hides behind placeholders. */
export interface LocalPaths {
  workspace: string;
  userData: string;
  worktrees: readonly string[];
  home: string;
}

/** Cleans texts for leaving the machine and counts what it hid. */
export interface Redactor {
  text(value: string): string;
  /** `text` on every string inside a value. */
  deep<T>(value: T): T;
  counts(): { secrets: number; paths: number };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A user's folder anywhere, not only this user's: `C:\Users\<name>`, `/home/<name>`, `/Users/<name>`. The name is
// replaced, the rest of the path kept. Placeholders already put in (`<home>`) start with `<` and are left alone.
const WINDOWS_USER = /\b([A-Za-z]:[\\/]+Users[\\/]+)(?!<)[^\\/\s"'`<>|:*?]+/giu;
const POSIX_USER = /(^|[\s"'`(=:[,])(\/(?:home|Users)\/)(?!<)[^/\s"'`<>]+/gu;

/**
 * HI-07, HI-21: hides local paths and secrets. Paths become placeholders (each worktree, the repository, ADE's data
 * folder, the home folder), longest first and in both slash styles; a Windows path matches in any letter case.
 * Anything else under a users' folder loses the user name. Then anything that looks like a secret becomes
 * `[redacted]`. Pure.
 */
export function makeRedactor(paths: LocalPaths): Redactor {
  const pairs: [string, string][] = [
    ...paths.worktrees.map((w) => [w, '<worktree>'] as [string, string]),
    [paths.workspace, '<repository>'],
    [paths.userData, '<ade-data>'],
    [paths.home, '<home>'],
  ];
  const variants = pairs
    .flatMap(([p, label]) => [p, p.replace(/\\/g, '/'), p.replace(/\//g, '\\')].map((v) => [v, label] as [string, string]))
    .filter(([p]) => p.length > 2)
    .sort((a, b) => b[0].length - a[0].length);
  const patterns = variants.map(([p, label]) => [new RegExp(escapeRe(p), /^([A-Za-z]:|\\\\|\/\/)/.test(p) ? 'giu' : 'gu'), label] as const);
  let secrets = 0;
  let found = 0;
  const text = (value: string): string => {
    let out = value;
    for (const [re, label] of patterns)
      out = out.replace(re, () => {
        found += 1;
        return label;
      });
    out = out.replace(WINDOWS_USER, (_all, prefix: string) => {
      found += 1;
      return `${prefix}<user>`;
    });
    out = out.replace(POSIX_USER, (_all, before: string, prefix: string) => {
      found += 1;
      return `${before}${prefix}<user>`;
    });
    const cleaned = redactSecretsCounted(out);
    secrets += cleaned.count;
    return cleaned.text;
  };
  const deep = <T>(value: T): T => {
    if (typeof value === 'string') return text(value) as T;
    if (Array.isArray(value)) return value.map((v) => deep(v)) as T;
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, deep(v)])) as T;
    return value;
  };
  return { text, deep, counts: () => ({ secrets, paths: found }) };
}

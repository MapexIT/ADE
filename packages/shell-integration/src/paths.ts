/**
 * Working folders reported by shells (OSC 7) in the form the rest of ADE uses. No Node imports: the renderer uses
 * this too. `platform` is `process.platform` (or the renderer's copy of it).
 *
 * On Windows, PowerShell reports `C:/Users/x` and Git Bash reports the MSYS form `/c/Users/x`; both become
 * `C:\Users\x`. Other MSYS paths (`/home/x`, `/tmp`) cannot be mapped without asking Git Bash, so they stay as
 * they are. On Linux the path is left alone.
 */
export function normaliseShellPath(path: string, platform: string): string {
  if (platform !== 'win32' || !path) return path;
  // PowerShell reports a UNC folder as `file://localhost///server/share`, which arrives as `///server/share`.
  let p = path.replace(/^\/{3,}(?=[^/])/, '//');
  const cygdrive = /^\/cygdrive\/([A-Za-z])(?=\/|$)/.exec(p);
  const msys = /^\/([A-Za-z])(?=\/|$)/.exec(p);
  if (cygdrive) p = `${cygdrive[1]!}:${p.slice(cygdrive[0].length)}`;
  else if (msys) p = `${msys[1]!}:${p.slice(2)}`;
  if (/^[A-Za-z]:/.test(p)) {
    p = `${p[0]!.toUpperCase()}:${p.slice(2).replace(/\//g, '\\')}`;
    if (p.length === 2) p += '\\';
  } else if (/^(\/\/|\\\\)[^/\\]/.test(p)) {
    // UNC: //server/share/x -> \\server\share\x
    p = p.replace(/\//g, '\\');
  } else return path;
  // No trailing separator except at a drive root.
  return /^[A-Z]:\\$/.test(p) ? p : p.replace(/\\+$/, '');
}

function comparable(path: string, platform: string): string {
  let p = normaliseShellPath(path, platform);
  if (platform === 'win32') p = p.replace(/\//g, '\\').toLowerCase();
  return p.replace(/[\\/]+$/, '');
}

/** True when `path` is `folder` or inside it. Case-insensitive on Windows, and either separator or form is fine there. */
export function isSameOrInside(path: string, folder: string, platform: string): boolean {
  const p = comparable(path, platform);
  const f = comparable(folder, platform);
  if (!f) return false;
  const sep = platform === 'win32' ? '\\' : '/';
  return p === f || p.startsWith(f + sep);
}

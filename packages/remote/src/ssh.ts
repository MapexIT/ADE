import { existsSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import { controlOptions } from './askpass.ts';
import { shJoin, shQuote } from './quote.ts';

/**
 * HI-17: where a remote workspace lives, as the user typed it: an alias from `~/.ssh/config`, `host`,
 * `user@host`, or either with `:port`. ADE passes it to the system OpenSSH client and never reads keys.
 */
export interface SshDestination {
  /** `user@host` or the alias, exactly what `ssh` gets as its destination. */
  target: string;
  port: number | null;
}

const USER = /^[A-Za-z0-9._][A-Za-z0-9._-]*$/;
const HOST = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
const IPV6 = /^\[([0-9A-Fa-f:.]+)\]$/;

/**
 * Parses `alias`, `host`, `user@host`, `user@host:port` or `user@[::1]:port`. Returns null for anything else, so a
 * value can never be read by `ssh` as an option (`-oProxyCommand=...`) or carry spaces or shell characters. Pure.
 */
export function parseDestination(input: string): SshDestination | null {
  const text = input.trim();
  if (!text || text.length > 255 || text.startsWith('-')) return null;
  const at = text.lastIndexOf('@');
  const user = at >= 0 ? text.slice(0, at) : null;
  let rest = at >= 0 ? text.slice(at + 1) : text;
  if (user !== null && !USER.test(user)) return null;
  let port: number | null = null;
  const v6 = /^(\[[^\]]+\])(?::(\d+))?$/.exec(rest);
  if (v6) {
    if (!IPV6.test(v6[1]!)) return null;
    rest = v6[1]!.slice(1, -1);
    port = v6[2] ? Number(v6[2]) : null;
  } else {
    const colon = rest.lastIndexOf(':');
    if (colon >= 0) {
      const p = rest.slice(colon + 1);
      if (!/^\d+$/.test(p)) return null;
      port = Number(p);
      rest = rest.slice(0, colon);
    }
    if (!HOST.test(rest)) return null;
  }
  if (port !== null && (port < 1 || port > 65535)) return null;
  return { target: user !== null ? `${user}@${rest}` : rest, port };
}

/** The canonical text of a destination (`user@host:port`, IPv6 in brackets); `parseDestination` reads it back. Pure. */
export function formatDestination(d: SshDestination): string {
  if (d.port === null) return d.target;
  const at = d.target.lastIndexOf('@');
  const user = at >= 0 ? d.target.slice(0, at + 1) : '';
  const host = d.target.slice(at + 1);
  return `${user}${host.includes(':') ? `[${host}]` : host}:${d.port}`;
}

export interface SshArgOptions {
  destination: SshDestination;
  /**
   * Background connections never ask: no password prompt, no host key question (`BatchMode=yes`). Connections the
   * user started ask through ADE's sign-in dialog instead (`SSH_ASKPASS`, set in the environment, not here).
   */
  batch: boolean;
  /** `-tt` for terminals (a pty even without a local terminal), `-T` for the helper's byte stream. */
  tty: boolean;
  /** The remote command line, already quoted for POSIX `sh`. Left out, `ssh` starts the login shell. */
  command?: string;
  /** Linux: the shared connection's socket (`controlPath`), so one sign-in serves the helper, terminals and checks. */
  control?: string | null;
}

/**
 * The argument array for the system `ssh` (OpenSSH, also Windows' built-in client). Options verified with `ssh -G`
 * on OpenSSH 10.5 and OpenSSH for Windows 9.5 (docs/DECISIONS.md, HI-17). `--` ends the options, so the
 * destination is never read as one. Pure.
 */
export function sshArgs(o: SshArgOptions): string[] {
  const args: string[] = [];
  if (o.batch) args.push('-o', 'BatchMode=yes');
  args.push('-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3');
  args.push(...controlOptions(o.control ?? null));
  if (o.destination.port !== null) args.push('-p', String(o.destination.port));
  args.push(o.tty ? '-tt' : '-T');
  args.push('--', o.destination.target);
  if (o.command !== undefined) args.push(o.command);
  return args;
}

/**
 * The fixed command the remote login shell runs for the helper connection. It is the same text whatever the user's
 * shell is (bash, zsh, fish or csh read it alike: one quoted word), and hands over to POSIX `sh`, which reads the
 * real bootstrap as the first line of the stream (`read` takes one byte at a time from a pipe, so nothing after
 * the line is consumed). Pure.
 */
export const HELPER_REMOTE_COMMAND = `exec /bin/sh -c 'IFS= read -r l && eval "$l"'`;

/**
 * The first line sent on the helper connection, run by `sh`: find `node` (the login PATH, then the usual install
 * folders), refuse clearly when there is none, and start the loader in `~/.ade-remote/<version>/`. Pure.
 */
export function bootstrapLine(version: string, loader: string): string {
  if (!/^[0-9A-Za-z._-]+$/.test(version)) throw new Error('Bad helper version');
  const dir = `"$HOME"/.ade-remote/${version}`;
  const search = [
    'PATH="$PATH:$HOME/.local/bin:$HOME/bin:/usr/local/bin:/opt/homebrew/bin:$HOME/.volta/bin"',
    'command -v node >/dev/null 2>&1 || for d in "$HOME"/.nvm/versions/node/*/bin "$HOME"/.local/share/fnm/aliases/default/bin; do [ -x "$d/node" ] && PATH="$d:$PATH"; done',
    `command -v node >/dev/null 2>&1 || { printf '%s\\n' '{"t":"no-node"}'; exit 0; }`,
    'export PATH',
    `mkdir -p ${dir} && cd ${dir} && exec node -e ${shQuote(loader)} ${shQuote(version)}`,
  ];
  return search.join('; ');
}

const USUAL_PATH = [
  'PATH="$PATH:$HOME/.local/bin:$HOME/bin:$HOME/.npm-global/bin:$HOME/.opencode/bin:$HOME/.bun/bin:$HOME/.volta/bin:/usr/local/bin:/opt/homebrew/bin:/home/linuxbrew/.linuxbrew/bin"',
  'for d in "$HOME"/.nvm/versions/node/*/bin; do [ -d "$d" ] && PATH="$PATH:$d"; done',
  'export PATH',
].join('; ');

/**
 * HI-17 / SM-16: the POSIX `sh` script of a terminal: `cd` into the folder, then the user's login shell, or a program
 * (a run configuration, an agent's own terminal interface) in its place. Pure.
 */
export function terminalScript(remotePath: string, program?: readonly string[]): string {
  if (!program?.length) return `exec /bin/sh -c ${shQuote('cd "$1" && exec "${SHELL:-/bin/sh}" -l')} sh ${shQuote(remotePath)}`;
  // `ssh host command` reads no profile, so a CLI that only the user's own shell has on its PATH would not be found: that
  // shell starts the program, as when it is typed there. It reads one plain word (see REMOTE_DECODER). csh takes no `-ilc`.
  const start = wrapForLoginShell(`${USUAL_PATH}; exec ${shJoin(program)}`);
  const inner = `cd "$1" || exit; case "\${SHELL:-}" in *csh|"") exec /bin/sh -c "$2";; *) exec "$SHELL" -ilc "$2";; esac`;
  return `exec /bin/sh -c ${shQuote(inner)} sh ${shJoin([remotePath, start])}`;
}

/**
 * Hunt 7: the text the remote login shell reads. POSIX quoting is not safe there: fish reads `\\` and `\'` inside
 * single quotes, csh expands `!` and refuses a newline in quotes. So the login shell only ever sees this fixed,
 * metacharacter-free decoder plus the script in base64 (`[A-Za-z0-9+/=]`), which bash, zsh, fish and csh all pass
 * through as one plain word; `/bin/sh` decodes it with `base64 -d` (coreutils or BusyBox) and runs it.
 */
export const REMOTE_DECODER = `exec /bin/sh -c 'eval "$(printf %s "$1" | base64 -d)"' sh`;

export function wrapForLoginShell(script: string): string {
  if (script.includes('\0')) throw new Error('A command for the remote machine cannot contain a NUL character.');
  return `${REMOTE_DECODER} ${Buffer.from(script, 'utf8').toString('base64')}`;
}

/** The remote command of a terminal (see `terminalScript`), safe under any login shell. Pure. */
export function terminalCommand(remotePath: string, program?: readonly string[]): string {
  return wrapForLoginShell(terminalScript(remotePath, program));
}

/**
 * The system OpenSSH client: on Windows the built-in one first (it talks to the Windows ssh-agent service, where
 * Git for Windows' copy would not), then the PATH.
 */
export function findSsh(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, exists: (p: string) => boolean = existsSync): string | null {
  const p = platform === 'win32' ? win32 : posix;
  if (platform === 'win32') {
    const builtIn = p.join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe');
    if (exists(builtIn)) return builtIn;
  }
  const dirs = (env.PATH ?? env.Path ?? '').split(platform === 'win32' ? ';' : ':').filter(Boolean);
  for (const dir of dirs) {
    for (const ext of platform === 'win32' ? ['.exe', ''] : ['']) {
      const candidate = p.join(dir, `ssh${ext}`);
      if (exists(candidate)) return candidate;
    }
  }
  return null;
}

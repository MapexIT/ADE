import { createHash } from 'node:crypto';
import { posix, win32 } from 'node:path';

/**
 * HI-17: signing in to a remote host inside ADE. OpenSSH asks for a password, a key passphrase, a one-time code or a
 * host key decision through the program named in `SSH_ASKPASS` (with `SSH_ASKPASS_REQUIRE=force`, OpenSSH 8.4 and
 * newer, Windows' built-in client included). ADE's askpass program passes the prompt to ADE over a local, per-launch
 * channel, and ADE shows it in a dialog. This module holds the pure parts: what a prompt asks for, the protocol on
 * that channel, and where the channel and the connection sockets live.
 */

/** What ssh asks for. `notice` only tells (`SSH_ASKPASS_PROMPT=none`, a security key touch); nothing is answered. */
export type AskpassKind = 'password' | 'passphrase' | 'code' | 'host-key' | 'confirm' | 'notice' | 'secret';

export interface AskpassPrompt {
  kind: AskpassKind;
  /** The prompt as ssh gave it, with control characters made visible (the server chooses some prompts). */
  text: string;
  /** For `host-key`: the fingerprint ssh shows, so the dialog can set it apart. */
  fingerprint: string | null;
}

/** The longest prompt ADE shows; OpenSSH's own are a few lines. */
export const MAX_PROMPT_LENGTH = 4000;
/** The longest answer ADE passes to ssh. */
export const MAX_ANSWER_LENGTH = 4096;

/**
 * The prompt as text to show: line endings as `\n`, other control characters (escape sequences a server could send)
 * as `^X`, cut at `MAX_PROMPT_LENGTH`, trailing white space removed. React escapes the rest when it renders. Pure.
 */
export function cleanPromptText(raw: string): string {
  const text = raw
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex -- control characters are exactly what is replaced here
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, (c) => (c === '\u007f' ? '^?' : `^${String.fromCharCode(c.charCodeAt(0) + 64)}`))
    .slice(0, MAX_PROMPT_LENGTH);
  return text.replace(/\s+$/, '');
}

/**
 * What a prompt asks for, from its words (OpenSSH's own wording, the same on Windows and Linux) and the
 * `SSH_ASKPASS_PROMPT` hint (`confirm` for a yes/no question, `none` for a notice). Pure.
 */
export function parseAskpassPrompt(raw: string, hint: string | null): AskpassPrompt {
  const text = cleanPromptText(raw);
  const fp = /\b(SHA256:[A-Za-z0-9+/]+=*|MD5(?::[0-9a-fA-F]{2}){16})/.exec(text);
  if (hint === 'none') return { kind: 'notice', text, fingerprint: null };
  if (/continue connecting \(yes\/no/i.test(text)) return { kind: 'host-key', text, fingerprint: fp?.[1] ?? null };
  if (hint === 'confirm' || /\(yes\/no\)\??\s*$/i.test(text)) return { kind: 'confirm', text, fingerprint: null };
  if (/passphrase/i.test(text)) return { kind: 'passphrase', text, fingerprint: null };
  if (/password/i.test(text)) return { kind: 'password', text, fingerprint: null };
  if (/verification code|one[- ]time|\botp\b|\bcode\b|token|authenticator|\bpin\b/i.test(text)) return { kind: 'code', text, fingerprint: null };
  return { kind: 'secret', text, fingerprint: null };
}

/** One request from the askpass program: the per-launch token, the connection attempt, and the prompt. */
export interface AskpassRequest {
  token: string;
  id: string;
  prompt: string;
  hint: string | null;
}

export const ASKPASS_PROTOCOL = 1;

/** Reads the askpass program's one line; null for anything malformed or too long. Pure. */
export function parseAskpassRequest(line: string): AskpassRequest | null {
  if (line.length > MAX_PROMPT_LENGTH * 4 + 1000) return null;
  let m: unknown;
  try {
    m = JSON.parse(line);
  } catch {
    return null;
  }
  if (!m || typeof m !== 'object') return null;
  const r = m as Record<string, unknown>;
  if (r.v !== ASKPASS_PROTOCOL || typeof r.token !== 'string' || typeof r.id !== 'string' || typeof r.prompt !== 'string') return null;
  if (r.hint !== undefined && r.hint !== null && typeof r.hint !== 'string') return null;
  if (!/^[0-9a-f]{16,128}$/.test(r.token) || !/^[0-9a-f]{8,64}$/.test(r.id)) return null;
  return { token: r.token, id: r.id, prompt: r.prompt, hint: typeof r.hint === 'string' && r.hint ? r.hint : null };
}

/** ADE's one line back: the answer, or no answer (ssh then fails, and ADE ends the attempt). Pure. */
export function encodeAskpassReply(answer: string | null): string {
  return `${JSON.stringify(answer === null ? { v: ASKPASS_PROTOCOL, cancel: true } : { v: ASKPASS_PROTOCOL, answer })}\n`;
}

/**
 * The owner-only folder for this ADE profile's askpass program and, on Linux, its socket and the ssh connection
 * sockets: `$XDG_RUNTIME_DIR/ade-<profile>` when there is one (a per-user tmpfs), otherwise `<userData>/ssh-runtime`.
 * `<profile>` is a short hash of the profile folder, so two ADE profiles never share sockets. Pure.
 */
export function sshRuntimeDir(userData: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const p = platform === 'win32' ? win32 : posix;
  const runtime = platform === 'win32' ? '' : (env.XDG_RUNTIME_DIR ?? '');
  if (runtime && p.isAbsolute(runtime)) return p.join(runtime, `ade-${createHash('sha256').update(userData).digest('hex').slice(0, 10)}`);
  return p.join(userData, 'ssh-runtime');
}

/**
 * Unix sockets hold at most 108 bytes of path on Linux (104 on macOS); ADE stays under the smaller. OpenSSH first
 * binds the master socket at the path plus a 17-character random suffix, then renames it.
 */
const MAX_SOCKET_PATH = 104;
const MASTER_SUFFIX = 17;

/**
 * Linux (and later macOS): one shared ssh connection per host, so ADE's helper, its terminals and Check connection
 * sign in once. `%C` is OpenSSH's hash of the connection (local host, remote host, port, user), 40 characters.
 * Null on Windows (its OpenSSH has no connection sharing) and when the path would be too long for a socket. Pure.
 */
export function controlPath(runtimeDir: string, platform: NodeJS.Platform = process.platform): string | null {
  if (platform === 'win32') return null;
  const path = posix.join(runtimeDir, 'cm-%C');
  return path.length - '%C'.length + 40 + MASTER_SUFFIX <= MAX_SOCKET_PATH ? path : null;
}

/** How long a shared connection stays open after its last user ends (ADE also closes them when it quits). */
export const CONTROL_PERSIST = '10m';

/** The ssh options for connection sharing at `path` (see `controlPath`). Pure. */
export function controlOptions(path: string | null): string[] {
  if (!path) return [];
  return ['-o', 'ControlMaster=auto', '-o', `ControlPath=${path}`, '-o', `ControlPersist=${CONTROL_PERSIST}`];
}

/** The local channel the askpass program reaches ADE on: a named pipe on Windows, a socket in the runtime folder elsewhere. Pure. */
export function askpassEndpoint(runtimeDir: string, nonce: string, platform: NodeJS.Platform = process.platform): string {
  if (!/^[0-9a-f]{8,64}$/.test(nonce)) throw new Error('Bad askpass nonce');
  return platform === 'win32' ? `\\\\.\\pipe\\ade-askpass-${nonce}` : posix.join(runtimeDir, `askpass-${nonce.slice(0, 16)}.sock`);
}

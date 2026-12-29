import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/** HI-17: where the helper looks for CLIs. It asks the user's shell, so this runs where there is a POSIX one. */
const HELPER = fileURLToPath(new URL('../helper/ade-remote-helper.cjs', import.meta.url));
let home: string;

/** A program in `dir` under the home folder; returns its path. */
function program(dir: string, name: string, text = 'echo hi'): string {
  const path = join(home, dir, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n${text}\n`);
  chmodSync(path, 0o755);
  return path;
}

/** One request to a helper started the way sshd starts it: a bare PATH and no profile read. */
function ask(shell: string, m: string, p: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', 'require(process.argv[1]).start()', HELPER], { env: { PATH: '/usr/bin:/bin', SHELL: shell, HOME: home }, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
    let text = '';
    child.stdout.on('data', (d: Buffer) => {
      text += d.toString('utf8');
      const answer = text.split('\n').slice(0, -1).map((l) => JSON.parse(l) as { id?: number; r?: unknown; e?: { message: string } }).find((x) => x.id === 1);
      if (!answer) return;
      child.stdin.end();
      if (answer.e) reject(new Error(answer.e.message));
      else resolve(answer.r);
    });
    child.on('error', reject);
    child.stdin.write(`${JSON.stringify({ id: 1, m, p })}\n`);
  });
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'ade-helper-path-'));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

describe.skipIf(process.platform === 'win32')('where the helper finds CLIs (HI-17)', () => {
  it('finds a CLI only the user’s interactive shell has on its PATH, whatever the profile prints', async () => {
    const codex = program('tools/bin', 'codex');
    writeFileSync(join(home, '.bashrc'), `case $- in *i*) ;; *) return;; esac\necho welcome\nexport PATH="${join(home, 'tools/bin')}:$PATH"\n`);
    writeFileSync(join(home, '.bash_profile'), `. "${join(home, '.bashrc')}"\n`);
    expect(await ask('/bin/bash', 'which', { names: ['codex', 'gemini'] })).toEqual({ codex, gemini: null });
    // And starts it by name with that PATH.
    const run = (await ask('/bin/bash', 'exec', { cmd: 'codex', args: [], cwd: home })) as { code: number; stdout: string };
    expect([run.code, Buffer.from(run.stdout, 'base64').toString('utf8')]).toEqual([0, 'hi\n']);
  });

  it('looks in the usual install folders when the shell cannot say', async () => {
    const claude = program('.local/bin', 'claude');
    const old = program('.nvm/versions/node/v9.0.0/bin', 'codex');
    const codex = program('.nvm/versions/node/v22.1.0/bin', 'codex');
    expect(old).not.toBe(codex);
    expect(await ask('/bin/false', 'which', { names: ['claude', 'codex'] })).toEqual({ claude, codex });
  });

  it('does not wait for ever for a profile that hangs', async () => {
    const claude = program('.local/bin', 'claude');
    const shell = program('.', 'hangs', 'sleep 60');
    const started = Date.now();
    expect(await ask(shell, 'which', { names: ['claude'] })).toEqual({ claude });
    expect(Date.now() - started).toBeLessThan(15_000);
  }, 20_000);
});

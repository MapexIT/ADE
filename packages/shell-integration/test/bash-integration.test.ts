import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_SCRIPTS_DIR, ShellIntegrationParser } from '../src/index.ts';

const bash = ['/bin/bash', '/usr/bin/bash', 'C:\\Program Files\\Git\\bin\\bash.exe'].find((p) => existsSync(p));
const homes: string[] = [];
afterEach(() => {
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});

/**
 * Runs an interactive bash with ADE's integration and the given lines on stdin (no tty, so no readline, but history,
 * PROMPT_COMMAND and the DEBUG trap work as in a terminal). Returns the command lines it reported and its output.
 */
function runBash(lines: string[], opts: { bashrc?: string; histcontrol?: string; nonce?: string } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'ade-bash-'));
  homes.push(home);
  if (opts.bashrc) writeFileSync(join(home, '.bashrc'), opts.bashrc);
  const out = execFileSync(bash!, ['--init-file', join(DEFAULT_SCRIPTS_DIR, 'ade.bash'), '-i'], {
    input: `${lines.join('\n')}\nexit\n`,
    encoding: 'utf8',
    windowsHide: true,
    env: { ...process.env, HOME: home, HISTFILE: join(home, '.bash_history'), HISTCONTROL: opts.histcontrol ?? 'ignoreboth', PROMPT_COMMAND: '', ...(opts.nonce ? { ADE_SHELL_NONCE: opts.nonce } : {}) },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const commands = new ShellIntegrationParser(opts.nonce ?? null)
    .feed(out)
    .flatMap((e) => (e.type === 'command-line' ? [e.command] : []))
    .filter((c) => c !== 'exit');
  return { commands, out };
}

describe.skipIf(!bash)('bash integration (SM-02)', () => {
  it('reports the line typed, also when HISTCONTROL=ignoreboth leaves it out of the history', () => {
    const { commands } = runBash(['echo one', ' echo two', 'echo one', 'echo one', '', 'echo three']);
    expect(commands).toEqual(['echo one', 'echo two', 'echo one', 'echo one', 'echo three']);
  });

  it('signs its sequences with the nonce and keeps the nonce from the commands it runs (hunt 7)', () => {
    const nonce = 'f00dfeed0123456789abcdef01234567';
    const { commands, out } = runBash(['echo "seen=[$ADE_SHELL_NONCE]"', 'echo "count=$(env | grep -c ADE_SHELL_NONCE)"'], { nonce });
    expect(commands).toEqual(['echo "seen=[$ADE_SHELL_NONCE]"', 'echo "count=$(env | grep -c ADE_SHELL_NONCE)"']);
    expect(out).toContain('seen=[]');
    expect(out).toContain('count=0');
    expect(out).toContain(`\x1b]133;D;0;n=${nonce}\x07`);
  });

  it('reports pipelines, lists and compound commands whole when they reach the history', () => {
    const { commands } = runBash(['echo a | cat', 'cd . && echo b', 'false; echo c', 'for i in 1 2; do :; done', 'echo a | cat']);
    expect(commands).toEqual(['echo a | cat', 'cd . && echo b', 'false; echo c', 'for i in 1 2; do :; done', 'echo a | cat']);
  });

  it('reports the first simple command of a line kept out of the history (the documented limit)', () => {
    expect(runBash([' echo a | cat']).commands).toEqual(['echo a']);
  });

  it("keeps $_, the user's own DEBUG trap and a prompt command ending in ;", () => {
    const { commands, out } = runBash(['echo first-arg >/dev/null; echo "last=$_"', 'echo done'], {
      bashrc: "trap 'ADE_TEST_TRAPS=$((ADE_TEST_TRAPS+1))' DEBUG\nPROMPT_COMMAND='ADE_TEST_PC=1;'\n",
    });
    expect(out).toContain('last=first-arg');
    expect(commands).toEqual(['echo first-arg >/dev/null; echo "last=$_"', 'echo done']);
    const { out: counted } = runBash(['echo "traps=$ADE_TEST_TRAPS pc=$ADE_TEST_PC"'], { bashrc: "trap 'ADE_TEST_TRAPS=$((ADE_TEST_TRAPS+1))' DEBUG\nPROMPT_COMMAND='ADE_TEST_PC=1;'\n" });
    expect(counted).toMatch(/traps=[1-9]\d* pc=1/);
  });

  it('keeps a PROMPT_COMMAND array (bash 5.1 and later) out of the commands it reports', () => {
    const bashrc = "PROMPT_COMMAND=('ADE_TEST_PC1=1' 'ADE_TEST_PC2=1')\n";
    const { commands, out } = runBash(['echo one', 'echo "pc=$ADE_TEST_PC1$ADE_TEST_PC2"'], { bashrc });
    expect(commands).toEqual(['echo one', 'echo "pc=$ADE_TEST_PC1$ADE_TEST_PC2"']);
    expect(out).toContain('pc=11');
  });
});

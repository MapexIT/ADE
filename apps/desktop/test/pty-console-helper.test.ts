import { fork, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

/** TM-06: ending a terminal whose shell is already gone must not crash node-pty's helper, nor name the old process id. */
describe.runIf(process.platform === 'win32')('the console helper of node-pty', () => {
  const helper = createRequire(import.meta.url).resolve('node-pty/lib/conpty_console_list_agent.js');

  it('finds nothing to end, without an error, when the shell has already ended', async () => {
    const shell = spawn(process.execPath, ['-e', ''], { windowsHide: true, stdio: 'ignore' });
    await once(shell, 'exit');
    const child = fork(helper, [String(shell.pid)], { windowsHide: true, silent: true, execArgv: [] });
    let printed = '';
    child.stderr!.on('data', (d: Buffer) => (printed += d.toString()));
    const answer = once(child, 'message');
    const [code] = (await once(child, 'exit')) as [number];
    expect(printed).toBe('');
    expect(code).toBe(0);
    expect((await answer)[0]).toEqual({ consoleProcessList: [] });
  });
});

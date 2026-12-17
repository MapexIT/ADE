import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { removeTemp } from './cleanup.ts';

const HOOK = join(__dirname, '../resources/hide-windows.cjs');
let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'ade-hide-'))));
afterEach(() => removeTemp(dir));

const run = (file: string, args: string[]) =>
  new Promise<string>((done, fail) =>
    execFile(file, args, { windowsHide: true, timeout: 60_000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }, (err, stdout, stderr) => (err ? fail(new Error(`${err.message}\n${stderr}`)) : done(stdout.trim()))),
  );

/** The way Codex's adapter starts Codex: a script run with the same binary, which starts a program, both unhidden. */
function adapter(program: string[]): string {
  writeFileSync(join(dir, 'cli.mjs'), `import { spawn } from 'node:child_process';\nspawn(${JSON.stringify(program[0])}, ${JSON.stringify(program.slice(1))}, { stdio: 'inherit' });\n`);
  const file = join(dir, 'adapter.mjs');
  writeFileSync(file, `import { spawn } from 'node:child_process';\nspawn(process.execPath, [${JSON.stringify(join(dir, 'cli.mjs'))}]).stdout.pipe(process.stdout);\n`);
  return file;
}

describe('hide-windows.cjs', () => {
  it('goes along into the scripts an adapter runs, once, and leaves their arguments alone', async () => {
    const leaf = join(dir, 'leaf.mjs');
    writeFileSync(leaf, 'console.log(JSON.stringify([process.execArgv, process.argv.slice(2)]));\n');
    expect(JSON.parse(await run(process.execPath, ['--require', HOOK, adapter([process.execPath, leaf, 'a b', '--c'])]))).toEqual([['--require', HOOK], ['a b', '--c']]);
  });

  it('keeps the ways of starting a program that wait, with and without arguments', async () => {
    const file = join(dir, 'sync.mjs');
    writeFileSync(
      file,
      `import { execFileSync, spawnSync } from 'node:child_process';
const node = process.execPath;
console.log(execFileSync(node, ['-p', '1'], { encoding: 'utf8' }).trim(), spawnSync(node, ['-p', '2'], { encoding: 'utf8' }).stdout.trim(), spawnSync(node, { input: 'console.log(3)', encoding: 'utf8' }).stdout.trim());\n`,
    );
    expect(await run(process.execPath, ['--require', HOOK, file])).toBe('1 2 3');
  });

  // Electron has no console, as in the app; what it starts would get a window of its own without the hook.
  it.runIf(process.platform === 'win32')('gives a program two steps down no console window', async () => {
    const electron = createRequire(join(__dirname, '../package.json'))('electron') as unknown as string;
    const script = join(dir, 'window.ps1');
    // A hidden console has a window handle too, so the question is whether it shows.
    writeFileSync(
      script,
      `Add-Type -Name W -Namespace A -MemberDefinition '[DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow(); [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);'
Start-Sleep -Milliseconds 800
"visible=$([A.W]::IsWindowVisible([A.W]::GetConsoleWindow()))"\n`,
    );
    expect(await run(electron, ['--require', HOOK, adapter(['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script])])).toBe('visible=False');
  });
});

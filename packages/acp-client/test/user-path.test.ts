import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { askUserPath, extendPath, findOnPath, readPrintedPath, UserPath, usualDirs } from '../src/index.ts';

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'ade-user-path-'));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});
const folder = (...p: string[]) => {
  const dir = join(home, ...p);
  mkdirSync(dir, { recursive: true });
  return dir;
};
const program = (dir: string, name: string) => {
  const path = join(dir, process.platform === 'win32' ? `${name}.cmd` : name);
  writeFileSync(path, '');
  chmodSync(path, 0o755);
  return path;
};

describe('the folders the user’s CLIs are in (ST-01)', () => {
  it('reads the printed PATH whatever a profile prints around it', () => {
    expect(readPrintedPath('welcome\nADE_PATH_BEGIN\n/a:/b\nADE_PATH_END\nbye')).toBe('/a:/b');
    expect(readPrintedPath('ADE_PATH_BEGIN\r\nC:\\Users\\Máté\\bin;C:\\x\r\nADE_PATH_END\r\n')).toBe('C:\\Users\\Máté\\bin;C:\\x');
    expect(readPrintedPath('ADE_PATH_BEGIN\n/a')).toBeNull();
    expect(readPrintedPath('ADE_PATH_BEGIN\n\nADE_PATH_END')).toBeNull();
  });

  it('adds only folders that exist and are not there yet, after the PATH as it was', () => {
    const [a, b] = [folder('a'), folder('b')];
    expect(extendPath(a, [b, a, join(home, 'missing'), 'relative', '']).split(delimiter)).toEqual([a, b]);
  });

  it('finds a CLI only the user’s shell knows, one in a usual folder, and one installed later', async () => {
    const [own, shell, usual, later] = [folder('own'), folder('shell'), folder('usual'), folder('later')];
    const codex = program(shell, 'codex');
    const claude = program(usual, 'claude');
    const env: NodeJS.ProcessEnv = { PATH: own };
    let answer: string | null = shell;
    const path = new UserPath(env, async () => answer, () => [usual]);
    // The usual folders at once; the shell's when it has answered.
    expect(findOnPath('claude', env)).toBe(claude);
    expect(findOnPath('codex', env)).toBeNull();
    await path.ready();
    expect(findOnPath('codex', env)).toBe(codex);
    const gemini = program(later, 'gemini');
    answer = [shell, later].join(delimiter);
    await path.ready();
    expect(findOnPath('gemini', env)).toBeNull();
    await path.ready(true);
    expect(findOnPath('gemini', env)).toBe(gemini);
    // A shell that cannot say changes nothing.
    answer = null;
    const before = env.PATH;
    await path.ready(true);
    expect(env.PATH).toBe(before);
  });

  it('knows where npm puts CLIs on Windows, and nvm’s newest Node first elsewhere', () => {
    expect(usualDirs('win32', { APPDATA: join(home, 'Roaming'), LOCALAPPDATA: join(home, 'Local') }, home)).toContain(join(home, 'Roaming', 'npm'));
    const old = folder('.nvm', 'versions', 'node', 'v9.0.0');
    const now = folder('.nvm', 'versions', 'node', 'v22.1.0');
    const dirs = usualDirs('linux', {}, home);
    expect(dirs.indexOf(join(now, 'bin'))).toBeLessThan(dirs.indexOf(join(old, 'bin')));
  });

  it.runIf(process.platform === 'win32')('asks Windows for the PATH a new program gets', async () => {
    expect((await askUserPath())?.toLowerCase()).toContain('system32');
  }, 20_000);

  it.skipIf(process.platform === 'win32')('asks the user’s interactive shell', async () => {
    const dir = folder('tools');
    const shell = join(home, 'shell');
    // Stands in for the user's shell: only an interactive one has the folder.
    writeFileSync(shell, `#!/bin/sh\ncase "$1" in *i*) PATH="${dir}:$PATH";; esac\nexport PATH\necho welcome\nexec /bin/sh -c "$2"\n`);
    chmodSync(shell, 0o755);
    expect((await askUserPath({ SHELL: shell }, home))?.split(':')[0]).toBe(dir);
  }, 20_000);
});

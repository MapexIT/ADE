import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * On Windows a console program started from a process without a console (ADE's utility processes, a test worker)
 * opens a console window unless it is started with `windowsHide`. These windows flash on screen.
 */
const root = join(__dirname, '../../..');
/** A call of the child_process function itself, not a method such as `bench.fork(`. */
const CALL = /(?<![.\w])(?:execFile|execFileSync|spawn|spawnSync|fork|execSync)\(/;
/** Calls that start GUI programs or ConPTY, where hiding would be wrong or is done another way. */
const ALLOWED = new Set([
  'apps/desktop/src/main/index.ts', // the user's editor, a GUI program
  'apps/desktop/src/main/supervisor.ts', // Electron utilityProcess.fork: no console
  'apps/desktop/src/pty/index.ts', // node-pty spawn: ConPTY gives the shell a hidden console
]);

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === 'out') continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (/\.(?:ts|tsx|mjs|js)$/.test(name) && !name.endsWith('.d.ts')) out.push(path);
  }
  return out;
}

describe('no flashing console windows on Windows', () => {
  it('every child process ADE or its tests start is hidden', () => {
    const dirs = [
      join(root, 'apps/desktop/src/host'),
      join(root, 'apps/desktop/src/main'),
      join(root, 'apps/desktop/e2e'),
      join(root, 'apps/desktop/test'),
      ...readdirSync(join(root, 'packages')).flatMap((p) => ['src', 'test'].map((d) => join(root, 'packages', p, d))),
    ].filter((d) => {
      try {
        return statSync(d).isDirectory();
      } catch {
        return false;
      }
    });
    const missing: string[] = [];
    for (const file of dirs.flatMap((d) => sources(d))) {
      const rel = relative(root, file).replace(/\\/g, '/');
      if (ALLOWED.has(rel) || rel.endsWith('windows-hide.test.ts')) continue;
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, i) => {
        // Skip comments and method definitions such as `async fork(runId: string): Promise<Session> {`.
        if (!CALL.test(line) || /^\s*(?:\*|\/\/)/.test(line) || /^\s*(?:async\s+)?\w+\([^)]*\)\s*:/.test(line)) return;
        // A call's options may follow on the next lines.
        const call = lines.slice(i, i + 12).join('\n');
        if (!call.includes('windowsHide')) missing.push(`${rel}:${i + 1}`);
      });
    }
    expect(missing).toEqual([]);
  });

  it("node-pty's console list agent is started hidden (patches/node-pty@1.1.0.patch)", () => {
    const require = createRequire(join(root, 'apps/desktop/package.json'));
    const agent = readFileSync(join(dirname(require.resolve('node-pty/package.json')), 'lib/windowsPtyAgent.js'), 'utf8');
    expect(agent).toMatch(/fork\([^\n]*conpty_console_list_agent[^\n]*windowsHide: true/);
  });
});

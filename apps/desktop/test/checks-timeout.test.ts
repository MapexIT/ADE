import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunConfig } from '@ade/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { CHECK_TIMEOUT_MS, ChecksService } from '../src/host/checks.ts';
import type { ResolveCommand } from '../src/host/run-command.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** A check that writes its pid to `pid.txt` and then runs forever. */
const FOREVER = "require('fs').writeFileSync('pid.txt', String(process.pid)); setInterval(() => {}, 1000)";

function setup(timeoutMs: number, afterTurn = false) {
  const worktree = mkdtempSync(join(tmpdir(), 'ade-checks-'));
  dirs.push(worktree);
  const config: RunConfig = { id: 'c1', name: 'Forever', command: ['node', '-e', FOREVER], cwd: '' } as RunConfig;
  const recorded: { exitCode: number | null; output: string }[] = [];
  const notices: string[] = [];
  const session = { id: 's1', workspaceId: 'w1', worktreePath: worktree, containment: 'none' };
  const repos = {
    sessions: { require: () => session, get: () => session },
    workspaces: { get: () => ({ id: 'w1', rootPath: worktree }) },
    settings: { get: () => ({ configIds: ['c1'], afterTurn }) },
    runs: {
      configs: () => [config],
      record: (r: { exitCode: number | null; output: string }) => (recorded.push(r), { id: `r${recorded.length}` }),
    },
  };
  const sessions = { record: (_id: string, e: { type: string; text?: string }) => void (e.type === 'notice' && notices.push(e.text ?? '')) };
  const resolve: ResolveCommand = (argv) => (argv[0] === 'node' ? { command: { command: process.execPath, args: [] }, env: { ELECTRON_RUN_AS_NODE: '1' } } : null);
  const checks = new ChecksService(repos as never, sessions as never, resolve, () => null, timeoutMs);
  return { checks, worktree, recorded, notices };
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function pidOf(worktree: string): Promise<number> {
  for (let i = 0; i < 200; i++) {
    try {
      return Number(readFileSync(join(worktree, 'pid.txt'), 'utf8'));
    } catch {
      await new Promise((r) => setTimeout(r, 25));
    }
  }
  throw new Error('the check never started');
}

async function gone(pid: number) {
  for (let i = 0; i < 200 && alive(pid); i++) await new Promise((r) => setTimeout(r, 25));
  return !alive(pid);
}

describe('RV-10 checks: time limit and session end', () => {
  it('has a 30 minute limit by default', () => {
    expect(CHECK_TIMEOUT_MS).toBe(30 * 60_000);
  });

  it('kills a check that runs past the limit, counts it as failed and can run again', async () => {
    const { checks, worktree, recorded, notices } = setup(1500);
    const results = await checks.run('s1');
    expect(results).toHaveLength(1);
    expect(results[0]?.exitCode).not.toBe(0);
    expect(results[0]?.output).toContain('Stopped after');
    expect(recorded[0]?.output).toContain('the time limit for a check');
    expect(notices).toEqual(['Checks: 1 of 1 failed (Forever).']);
    expect(await gone(await pidOf(worktree))).toBe(true);
    // `running` was cleared.
    rmSync(join(worktree, 'pid.txt'));
    const again = checks.run('s1');
    await expect(checks.run('s1')).rejects.toMatchObject({ code: 'busy' });
    checks.cancel('s1');
    await again;
  });

  it('a turn that ends while the checks run is checked too, once', async () => {
    const { checks, recorded } = setup(400, true);
    const first = checks.run('s1');
    await checks.afterTurn('s1');
    await checks.afterTurn('s1');
    await first;
    for (let i = 0; i < 200 && recorded.length < 2; i++) await new Promise((r) => setTimeout(r, 25));
    await new Promise((r) => setTimeout(r, 700));
    expect(recorded).toHaveLength(2);
  });

  it('stops a running check when the session ends, and starts no other', async () => {
    const { checks, worktree, notices } = setup(60_000);
    const running = checks.run('s1');
    const pid = await pidOf(worktree);
    checks.cancel('s1');
    const results = await running;
    expect(results[0]?.output).toContain('Stopped because the session ended.');
    expect(notices).toEqual([]);
    expect(await gone(pid)).toBe(true);
    // `running` was cleared: the checks can run again.
    rmSync(join(worktree, 'pid.txt'));
    const next = checks.run('s1');
    const nextPid = await pidOf(worktree);
    checks.cancel('s1');
    await next;
    expect(await gone(nextPid)).toBe(true);
  }, 30_000);
});

import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CoverageView, Session } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let userData: string;
let host: Host;
let workspaceId: string;

/**
 * A stand-in coverage tool: every non-blank line of src/*.js is code, and a test file's "covers <file>:<a>-<b>"
 * comments say which lines it runs. It writes coverage/lcov.info with absolute SF paths (backslashes on Windows), or
 * relative backslash paths with --relative. No real coverage tool is needed.
 */
const COV = `const fs = require('fs');
const path = require('path');
const covered = new Set();
if (fs.existsSync('test')) for (const f of fs.readdirSync('test')) {
  for (const m of fs.readFileSync(path.join('test', f), 'utf8').matchAll(/covers (\\S+):(\\d+)-(\\d+)/g)) {
    for (let l = +m[2]; l <= +m[3]; l++) covered.add(m[1] + ':' + l);
  }
}
let out = '';
for (const f of fs.readdirSync('src')) {
  const rel = 'src/' + f;
  const sf = process.argv.includes('--relative') ? 'src\\\\' + f : path.resolve(rel);
  out += 'TN:\\nSF:' + sf + '\\n';
  fs.readFileSync(rel, 'utf8').split(/\\r?\\n/).forEach((t, i) => { if (t.trim()) out += 'DA:' + (i + 1) + ',' + (covered.has(rel + ':' + (i + 1)) ? 1 : 0) + '\\n'; });
  out += 'end_of_record\\n';
}
fs.mkdirSync('coverage', { recursive: true });
fs.writeFileSync('coverage/lcov.info', out);
`;

const BASE = 'function add(a, b) {\n  return a + b;\n}\n';
/** Six new lines, as one fake-agent edit (literal \n between lines). */
const MUL = ['function mul(a, b) {', '  let r = 0;', '  for (let i = 0; i < b; i++) r += a;', '  const out = r;', '  return out;', '}'];
const EDIT_MUL = `edit src/math.js ${[...BASE.trimEnd().split('\n'), ...MUL, ''].join('\\n')}`;

async function makeRepo(workspaceYaml: string | null) {
  root = mkdtempSync(join(tmpdir(), 'ade-cov-'));
  repo = join(root, 'repo');
  userData = join(root, 'userData');
  mkdirSync(join(repo, 'src'), { recursive: true });
  mkdirSync(join(repo, 'test'));
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  writeFileSync(join(repo, 'cov.js'), COV);
  writeFileSync(join(repo, 'src', 'math.js'), BASE);
  writeFileSync(join(repo, 'test', 'math.test.js'), '// covers src/math.js:1-3\n');
  if (workspaceYaml) {
    mkdirSync(join(repo, '.ade'));
    writeFileSync(join(repo, '.ade', 'workspace.yaml'), workspaceYaml);
  }
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo });
  host = createHost({ userData, node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });
  workspaceId = (await host.handlers['workspace.open']({ path: repo })).id;
}

const config = (name: string, command: string[]) => host.repos.runs.saveUser({ workspaceId, name, command, cwd: '.' });

afterEach(async () => {
  await host.dispose();
  removeTemp(root);
});

function waitFor<T>(check: () => T | undefined | null | false | Promise<T | undefined | null | false>, timeoutMs = 60_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = async () => {
      const v = await check();
      if (v) return resolve(v);
      if (Date.now() - started > timeoutMs) return reject(new Error('timed out waiting'));
      setTimeout(() => void tick(), 25);
    };
    void tick();
  });
}

const text = (t: string) => [{ type: 'text' as const, text: t }];
const ended = (sessionId: string, n: number) => host.repos.turns.list(sessionId).filter((t) => t.endedAt).length >= n && host.repos.sessions.require(sessionId).state === 'ready';

async function start(prompt: string): Promise<Session> {
  const s = await host.sessions.create({ workspaceId, agentId: 'fake', prompt: text(prompt), permissionProfile: 'ask', title: 'Coverage' });
  await waitFor(() => ended(s.id, 1));
  return s;
}

/** Runs and waits until the job is done. */
async function measure(sessionId: string, mode: 'coverage' | 'old-tests'): Promise<CoverageView> {
  const before = host.repos.events.listOfTypes(sessionId, ['coverage.measured']).length;
  await host.handlers['coverage.run']({ sessionId, mode });
  await waitFor(() => host.repos.events.listOfTypes(sessionId, ['coverage.measured']).length > before);
  return waitFor(async () => {
    const v = await host.handlers['coverage.get']({ sessionId });
    return v.state === 'idle' ? v : null;
  });
}

describe('RV-25 untested changes', () => {
  it('counts 6 added lines no test ran, by turn; a later test brings it to 0; old tests flag them; landing carries the sentence', async () => {
    await makeRepo('coverage:\n  unit:\n    report: coverage/lcov.info\n    format: lcov\n');
    config('unit', [process.execPath, 'cov.js']);
    const s = await start(`${EDIT_MUL}\nsay Added mul.`);

    const idle = await host.handlers['coverage.get']({ sessionId: s.id });
    expect(idle.plan).toMatchObject({ name: 'unit', report: 'coverage/lcov.info', format: 'lcov', source: 'workspace' });
    expect(idle.coverage).toBeNull();

    const first = await measure(s.id, 'coverage');
    expect(first.coverage).toMatchObject({ status: 'measured', added: 6, tested: 0, outOfDate: false, report: 'coverage/lcov.info', format: 'lcov' });
    expect(first.coverage!.files).toEqual([{ path: 'src/math.js', measured: 6, untested: [[4, 9]], untestedCount: 6 }]);
    expect(first.coverage!.turns).toEqual([{ kind: 'agent', turnIndex: 0, untested: 6 }]);
    expect((await host.handlers['coverage.prompt']({ sessionId: s.id })).text).toContain('- src/math.js: lines 4-9');
    // The agent's worktree is untouched: no report was written there, and the temporary worktree is gone.
    expect(readdirSync(host.repos.sessions.require(s.id).worktreePath!)).not.toContain('coverage');
    expect(readdirSync(join(userData, 'coverage-tmp'))).toEqual([]);

    await host.handlers['sessions.prompt']({ sessionId: s.id, content: text('edit test/mul.test.js // covers src/math.js:4-9\\n\nsay Added a test.') });
    await waitFor(() => ended(s.id, 2));
    const stale = await host.handlers['coverage.get']({ sessionId: s.id });
    expect(stale.coverage!.outOfDate).toBe(true);
    expect(stale.sessionTests).toEqual(['test/mul.test.js']);

    const second = await measure(s.id, 'coverage');
    expect(second.coverage).toMatchObject({ status: 'measured', added: 6, tested: 6, outOfDate: false, turns: [] });

    const old = await measure(s.id, 'old-tests');
    expect(old.oldTests).toMatchObject({ status: 'measured', comparable: true, total: 6, removed: ['test/mul.test.js'], restored: [] });
    expect(old.oldTests!.onlyNew).toEqual([{ path: 'src/math.js', lines: [[4, 9]], count: 6 }]);

    // Landing is never blocked; the audit entry carries the sentence.
    await host.handlers['sessions.land']({ sessionId: s.id, mode: 'apply', files: ['src/math.js', 'test/mul.test.js'] });
    const audit = host.repos.audit.forSession(s.id, 'session.land.apply');
    expect(audit[0]!.detail.untested).toEqual(['6 added lines are run only by tests this session wrote.']);
  }, 180_000);

  it('says "not found" when no report is written, and guesses the test configuration without workspace.yaml', async () => {
    await makeRepo(null);
    config('test', [process.execPath, '-e', 'process.exit(0)']);
    const s = await start(`${EDIT_MUL}\nsay Added mul.`);
    const v = await measure(s.id, 'coverage');
    expect(v.plan).toMatchObject({ name: 'test', report: null, source: 'guessed' });
    expect(v.coverage).toMatchObject({ status: 'not-found', report: 'coverage/lcov.info', added: 0 });
  }, 120_000);

  it('maps relative backslash SF paths, and says Could not run when the setup fails', async () => {
    await makeRepo('coverage:\n  unit: {}\n');
    config('unit', [process.execPath, 'cov.js', '--relative']);
    const s = await start(`${EDIT_MUL}\nsay Added mul.`);
    const v = await measure(s.id, 'coverage');
    expect(v.coverage).toMatchObject({ status: 'measured', added: 6, tested: 0, format: 'lcov' });

    writeFileSync(join(repo, '.ade', 'workspace.yaml'), 'setup:\n  - node -e "process.exit(4)"\ncoverage:\n  unit: {}\n');
    const failed = await measure(s.id, 'coverage');
    expect(failed.coverage).toMatchObject({ status: 'could-not-run' });
    expect(failed.coverage!.reason).toContain('setup failed');
    expect(failed.coverage!.reason).toContain('code 4');
  }, 120_000);

  it('refuses Check against old tests when the session changed no test file', async () => {
    await makeRepo('coverage:\n  unit: {}\n');
    config('unit', [process.execPath, 'cov.js']);
    const s = await start(`${EDIT_MUL}\nsay Added mul.`);
    await expect(host.handlers['coverage.run']({ sessionId: s.id, mode: 'old-tests' })).rejects.toThrow('no test file');
  }, 120_000);
});

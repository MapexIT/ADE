#!/usr/bin/env node
/**
 * Runs ADE's checks on this machine and posts the results on the branch's pull request, so CI does not have to.
 *
 *   pnpm pr-report                         typecheck, lint, unit and integration tests; post on this branch's PR
 *   pnpm pr-report --e2e a.spec.ts,b.spec.ts   also build and run those Playwright specs (or --e2e all)
 *   pnpm pr-report --pr 153                post on a given PR
 *   pnpm pr-report --no-post               print the report only
 *
 * Every step runs even when an earlier one fails, so the report is complete. Exits 1 when anything failed.
 * Processes are started with argument arrays, never a shell (rule 10).
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir, release, arch } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatReport, readPlaywrightJson, readVitestJson } from './format.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const desktop = join(root, 'apps', 'desktop');

function parseArgs(argv) {
  const out = { pr: null, e2e: null, post: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--pr') out.pr = argv[++i];
    else if (a === '--e2e') out.e2e = argv[++i];
    else if (a === '--no-post') out.post = false;
    else throw new Error(`Unknown option ${a}. See the comment at the top of scripts/pr-report/run.mjs.`);
  }
  return out;
}

/** pnpm itself, run through Node so no shell or .cmd shim is involved. */
function pnpm() {
  const exec = process.env.npm_execpath;
  if (!exec || !/pnpm/i.test(exec)) throw new Error('Run this with pnpm: pnpm pr-report');
  return exec.endsWith('.js') || exec.endsWith('.cjs') || exec.endsWith('.mjs') ? [process.execPath, [exec]] : [exec, []];
}

function run(args, { cwd = root, env } = {}) {
  const [cmd, pre] = pnpm();
  const started = Date.now();
  const r = spawnSync(cmd, [...pre, ...args], { cwd, stdio: 'inherit', windowsHide: true, env: { ...process.env, ...env } });
  return { ok: r.status === 0, ms: Date.now() - started };
}

function capture(cmd, args) {
  const r = spawnSync(cmd, args, { cwd: root, encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? r.stdout.trim() : '';
}

function readJson(path) {
  try {
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
  } catch {
    return null;
  }
}

const opts = parseArgs(process.argv.slice(2));
const scratch = mkdtempSync(join(tmpdir(), 'ade-pr-report-'));
const steps = [];

try {
  console.log('\n== Typecheck');
  steps.push({ label: 'Typecheck', ...run(['typecheck']) });

  console.log('\n== Lint');
  steps.push({ label: 'Lint', ...run(['lint']) });

  console.log('\n== Unit and integration tests');
  const vitestOut = join(scratch, 'vitest.json');
  const unit = run(['exec', 'vitest', 'run', '--reporter=default', '--reporter=json', `--outputFile.json=${vitestOut}`]);
  const vitest = readJson(vitestOut);
  steps.push({ label: 'Unit and integration (Vitest)', ...unit, ...(vitest ? readVitestJson(vitest, root) : { note: 'no JSON report' }) });

  if (opts.e2e) {
    console.log('\n== Build for end-to-end tests');
    const build = run(['exec', 'electron-vite', 'build'], { cwd: desktop });
    steps.push({ label: 'Build (electron-vite)', ...build });
    console.log('\n== End-to-end tests');
    const specs = opts.e2e === 'all' ? [] : opts.e2e.split(',').map((s) => s.trim()).filter(Boolean).map((s) => (s.includes('/') ? s : `e2e/${s}`));
    const pwOut = join(scratch, 'playwright.json');
    const e2e = run(['exec', 'playwright', 'test', ...specs, '--reporter=line,json'], { cwd: desktop, env: { PLAYWRIGHT_JSON_OUTPUT_NAME: pwOut } });
    const pw = readJson(pwOut);
    const label = `End to end (Playwright${specs.length ? `: ${specs.map((s) => s.replace(/^e2e\//, '')).join(', ')}` : ', all specs'})`;
    steps.push({ label, ...e2e, ...(pw ? readPlaywrightJson(pw) : { note: 'no JSON report' }) });
  }

  const info = {
    sha: capture('git', ['rev-parse', 'HEAD']),
    branch: capture('git', ['branch', '--show-current']),
    os: `${process.platform === 'win32' ? 'Windows' : process.platform === 'linux' ? 'Linux' : process.platform} ${release()} (${arch()})`,
    node: process.version,
    at: new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC',
  };
  const body = formatReport(steps, info);
  console.log(`\n${body}\n`);

  if (opts.post) {
    const pr = opts.pr ?? capture('gh', ['pr', 'view', '--json', 'number', '-q', '.number']);
    if (!pr) throw new Error('No pull request for this branch. Open one first, or pass --pr <number>, or --no-post.');
    const file = join(scratch, 'report.md');
    writeFileSync(file, body);
    const posted = spawnSync('gh', ['pr', 'comment', String(pr), '--body-file', file], { cwd: root, stdio: 'inherit', windowsHide: true });
    if (posted.status !== 0) throw new Error('Posting the comment with gh failed.');
  }
  process.exitCode = steps.every((s) => s.ok) ? 0 : 1;
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

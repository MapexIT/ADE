import { describe, expect, it } from 'vitest';
import { canonicalInputs, inputsChange, isSetupInput, refillDecision, SETUP_COMMANDS_KEY, setupInputs, spareStateText, warmNotice, type RefillInput } from '../src/warm.ts';

const tree = (entries: [string, string][]) => entries.map(([path, id]) => `100644 blob ${id}\t${path}`).join('\0') + '\0';

describe('CN-14 setup inputs', () => {
  it('counts lockfiles, manifests and the workspace file, and nothing else', () => {
    for (const p of ['pnpm-lock.yaml', 'apps/web/package.json', 'Cargo.lock', '.ade/workspace.yaml', 'requirements-dev.txt', '.nvmrc', 'go.sum']) expect(isSetupInput(p), p).toBe(true);
    for (const p of ['src/index.ts', 'README.md', 'node_modules/x/package.json', 'a/node_modules/b/package.json', 'vendor/x/composer.json', 'docs/package.json.md', 'other/.ade/workspace.yaml']) expect(isSetupInput(p), p).toBe(false);
  });

  it('reads ls-tree output and adds the setup commands', () => {
    const lines = tree([
      ['package.json', 'a1'],
      ['pnpm-lock.yaml', 'b2'],
      ['src/a.ts', 'c3'],
    ]) + '040000 tree d4\tsrc\x00160000 commit e5\tsub/package.json\0';
    expect(setupInputs(lines, ['pnpm install', 'pnpm build'])).toEqual({ 'package.json': 'a1', 'pnpm-lock.yaml': 'b2', [SETUP_COMMANDS_KEY]: 'pnpm install\npnpm build' });
    expect(setupInputs('', [])).toEqual({ [SETUP_COMMANDS_KEY]: '' });
  });

  it('gives the same text for the same inputs in any order', () => {
    expect(canonicalInputs({ b: '2', a: '1' })).toBe(canonicalInputs({ a: '1', b: '2' }));
    expect(canonicalInputs({ a: '1' })).not.toBe(canonicalInputs({ a: '2' }));
  });
});

describe('CN-14 reuse', () => {
  const base = { 'package.json': 'a1', 'pnpm-lock.yaml': 'b2', [SETUP_COMMANDS_KEY]: 'pnpm install' };

  it('reuses when nothing changed', () => {
    expect(inputsChange(base, { ...base })).toBeNull();
  });

  it('names the lockfile first', () => {
    expect(inputsChange(base, { ...base, 'pnpm-lock.yaml': 'zz', 'package.json': 'yy' })).toBe('the lockfile changed (pnpm-lock.yaml)');
    expect(inputsChange(base, { ...base, 'apps/x/yarn.lock': 'n' })).toBe('the lockfile changed (apps/x/yarn.lock)');
  });

  it('names changed setup commands, then other files', () => {
    expect(inputsChange(base, { ...base, [SETUP_COMMANDS_KEY]: 'pnpm i' })).toBe('the setup commands changed');
    expect(inputsChange(base, { ...base, 'package.json': 'x' })).toBe('package.json changed');
    expect(inputsChange(base, { ...base, 'package.json': 'x', 'a/package.json': 'y', 'b/package.json': 'z' })).toBe('3 setup files changed (a/package.json and 2 more)');
    const removed: Record<string, string> = { ...base };
    delete removed['package.json'];
    expect(inputsChange(base, removed)).toBe('package.json changed');
  });

  it('says in the timeline what happened', () => {
    expect(warmNotice(null)).toBe('Started from a warm worktree, setup reused.');
    expect(warmNotice('the lockfile changed (pnpm-lock.yaml)')).toBe('Started from a warm worktree; setup rerun because the lockfile changed (pnpm-lock.yaml).');
  });

  it('words the spare states', () => {
    expect(spareStateText('preparing', null)).toMatch(/^Preparing/);
    expect(spareStateText('ready', null)).toBe('Setup matches the checkout');
    expect(spareStateText('ready', 'the setup commands changed')).toBe('Setup out of date: the setup commands changed');
  });
});

describe('CN-14 refill', () => {
  const ok: RefillInput = { wanted: 2, have: 0, remote: false, busy: false, onBattery: false, failedForCurrent: false };

  it('makes a spare while one is missing and ADE is idle on mains power', () => {
    expect(refillDecision(ok)).toEqual({ make: true });
    expect(refillDecision({ ...ok, have: 1 })).toEqual({ make: true });
    expect(refillDecision({ ...ok, onBattery: null })).toEqual({ make: true });
  });

  it('makes nothing when enough exist or none are wanted', () => {
    expect(refillDecision({ ...ok, have: 2 })).toEqual({ make: false, why: null });
    expect(refillDecision({ ...ok, wanted: 0 })).toEqual({ make: false, why: null });
    expect(refillDecision({ ...ok, wanted: 9, have: 3 })).toEqual({ make: false, why: null });
  });

  it('waits on battery, while agents work, after a failure, and never for remote workspaces', () => {
    expect(refillDecision({ ...ok, onBattery: true })).toMatchObject({ make: false, why: expect.stringMatching(/battery/) });
    expect(refillDecision({ ...ok, busy: true })).toMatchObject({ make: false, why: expect.stringMatching(/agent/) });
    expect(refillDecision({ ...ok, failedForCurrent: true })).toMatchObject({ make: false, why: expect.stringMatching(/failed/) });
    expect(refillDecision({ ...ok, remote: true })).toMatchObject({ make: false, why: expect.stringMatching(/remote/) });
    // Battery outranks busy: the reason that will last longer is the one shown.
    expect(refillDecision({ ...ok, onBattery: true, busy: true })).toMatchObject({ why: expect.stringMatching(/battery/) });
  });
});

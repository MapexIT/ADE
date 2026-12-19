import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;

const base: Record<string, string> = {
  'src/app.ts': 'export const app = 1;\n',
  'src/style.ts': 'export const f = (a: number,b: number) => a+b;\n',
};
const esc = (s: string) => s.replace(/\n/g, '\\n');
const edits = (files: Record<string, string>) =>
  Object.entries(files)
    .map(([p, c]) => `edit ${p} ${esc(c)}`)
    .join('\n');

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-rv27-'));
  repo = join(root, 'repo');
  mkdirSync(join(repo, 'src'), { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  await git(['config', 'core.autocrlf', 'false'], { cwd: repo });
  for (const [p, c] of Object.entries(base)) writeFileSync(join(repo, p), c);
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo });
  host = createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });
});

afterEach(async () => {
  await host.dispose();
  removeTemp(root);
});

function waitFor<T>(check: () => T | undefined | null | false, timeoutMs = 20_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      const v = check();
      if (v) return resolve(v);
      if (Date.now() - started > timeoutMs) return reject(new Error('timed out waiting'));
      setTimeout(tick, 20);
    };
    tick();
  });
}

const text = (t: string) => [{ type: 'text' as const, text: t }];
const ready = (id: string, turns = 1) =>
  waitFor(() => host.repos.sessions.require(id).state === 'ready' && host.repos.turns.list(id).filter((t) => t.endedAt).length >= turns);

describe('RV-27 review tour (host)', () => {
  it('orders the stops, gives their evidence and keeps progress per stop across turns', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    const first = edits({
      'src/app.ts': "import { util } from './util';\nexport const app = util + 1;\n",
      'src/util.ts': 'export const util = 1;\n',
      'src/util.test.ts': "import { util } from './util';\ntest('util', () => expect(util).toBe(1));\n",
      'src/style.ts': 'export const f = (a: number, b: number) => a + b;\n',
      'dist/app.js': 'var app=2;\n',
    });
    const session = await host.sessions.create({ workspaceId: ws.id, agentId: 'fake', prompt: text(first), permissionProfile: 'ask' });
    const id = session.id;
    await ready(id);

    const view = await host.handlers['tour.get']({ sessionId: id });
    expect(view.groups.map((g) => [g.kind, g.turnIndex])).toEqual([
      ['turn', 0],
      ['skim', null],
    ]);
    expect(view.groups[0]!.prompt).toContain('edit src/app.ts');
    expect(view.stops.map((s) => [s.kind, s.items.map((i) => i.path).join(',')])).toEqual([
      ['change', 'src/util.ts'],
      ['change', 'src/util.test.ts'],
      ['change', 'src/app.ts'],
      ['skim', 'dist/app.js,src/style.ts'],
    ]);
    expect(view.stops.at(-1)!.items.map((i) => i.reason)).toEqual(['generated', 'formatting']);
    const util = view.stops[0]!;
    expect(view.stops[1]!.testOf).toBe('src/util.ts');
    expect(view.stops[2]!.imports).toEqual(['src/util.ts']);
    expect(util.evidence).toEqual({
      approval: 'The agent did not ask for approval for this edit.',
      checks: ['No test, build, lint or type check ran after this change.'],
      coverage: 'No coverage data.',
    });
    expect(view.stops.every((s) => s.state === 'unreviewed')).toBe(true);

    // Mark the first stop; the progress is a `tour.reviewed` event.
    const marked = await host.handlers['tour.mark']({ sessionId: id, keys: [util.key], on: true });
    expect(marked.stops[0]!.state).toBe('reviewed');
    expect(marked.reviewed).toBe(1);
    expect(host.repos.events.listOfTypes(id, ['tour.reviewed'])).toHaveLength(1);
    await expect(host.handlers['tour.mark']({ sessionId: id, keys: ['nope@t9'], on: true })).rejects.toMatchObject({ code: 'not_found' });

    // A new turn rewrites util.ts (a file turn 1 added, so every line is now turn 2's): its stop is now turn 2's and
    // reads "Changed since you reviewed".
    await host.sessions.prompt(id, text(edits({ 'src/util.ts': 'export const util = 2;\n' })));
    await ready(id, 2);
    const after = await host.handlers['tour.get']({ sessionId: id });
    const again = after.stops.find((s) => s.items[0]!.path === 'src/util.ts')!;
    expect(again).toMatchObject({ key: 'src/util.ts@t1', state: 'changed', group: 't1', turns: [1] });
    expect(after.changed).toBe(1);
    expect(after.stops.filter((s) => s.state !== 'unreviewed')).toHaveLength(1);

    // Marking it settles the old mark too; unmarking makes it not reviewed.
    const remarked = await host.handlers['tour.mark']({ sessionId: id, keys: [again.key], on: true });
    expect(remarked).toMatchObject({ reviewed: 1, changed: 0 });
    const off = await host.handlers['tour.mark']({ sessionId: id, keys: [again.key], on: false });
    expect(off.stops.find((s) => s.key === again.key)!.state).toBe('unreviewed');
    expect(off).toMatchObject({ reviewed: 0, changed: 0 });
  }, 180_000);
});

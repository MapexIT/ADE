import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionEventOf } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;

const ID = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };

/** A helper of 11 lines (9 significant) whose function name is the only difference between copies. */
const helper = (fn: string) =>
  [
    `export function ${fn}(text: string): number {`,
    `  const match = /^(\\d+)(ms|s|m|h)$/.exec(text.trim());`,
    `  if (!match) throw new Error('Not a duration: ' + text);`,
    `  const amount = Number(match[1]);`,
    `  switch (match[2]) {`,
    `    case 'ms': return amount;`,
    `    case 's': return amount * 1000;`,
    `    case 'm': return amount * 60_000;`,
    `    default: return amount * 3_600_000;`,
    `  }`,
    `}`,
  ].join('\n');

/** The fake agent's `edit` takes the content on one line with `\n` between lines. */
const oneLine = (content: string) => content.replace(/\n/g, '\\n');

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-drift-'));
  repo = join(root, 'repo');
  mkdirSync(join(repo, 'src', 'lib'), { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'core.autocrlf', 'false'], { cwd: repo });
  writeFileSync(join(repo, 'src', 'lib', 'format.ts'), `${helper('formatBytes')}\n`);
  writeFileSync(join(repo, 'src', 'cache.ts'), 'export function cacheFor(key: string) {\n  return key;\n}\n\nexport const keep = 1;\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo, env: ID });
  host = createHost({
    userData: join(root, 'userData'),
    node: { command: process.execPath, args: [] },
    nodeEnv: {},
    fakeAgentEntry: FAKE_AGENT_ENTRY,
  });
  host.drift.minIntervalMs = 0;
  host.drift.debounceMs = 20;
});

afterEach(async () => {
  await host.dispose();
  removeTemp(root);
}, 60_000);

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
const endedTurns = (id: string) => host.repos.turns.list(id).filter((t) => t.endedAt).length;
const found = (id: string) => host.repos.events.list(id).filter((e): e is SessionEventOf<'drift.found'> => e.type === 'drift.found');

async function workspace() {
  return host.handlers['workspace.open']({ path: repo });
}

async function start(prompt: string) {
  const ws = await workspace();
  const s = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text(prompt), permissionProfile: 'ask', bringChanges: false });
  await waitFor(() => endedTurns(s.id) >= 1 && host.repos.sessions.require(s.id).state === 'ready');
  return s;
}

describe('PL-12 drift with the fake agent and real Git', () => {
  it('finds near-identical helpers and code the repository has; Intended holds until the lines change', async () => {
    const a = await start(`edit src/lib/time.ts ${oneLine(helper('parseDuration'))}`);
    const b = await start(`edit src/util/duration.ts ${oneLine(helper('toMillis'))}`);
    const c = await start(`edit src/new/bytes.ts ${oneLine(helper('formatBytes'))}`);
    const ws = await workspace();
    await host.drift.idle(ws.id);
    let view = await host.handlers['drift.get']({ workspaceId: ws.id, refresh: true });
    expect(view.sessions.map((s) => s.id).sort()).toEqual([a.id, b.id, c.id].sort());
    const near = view.findings.find((f) => f.kind === 'near-lines' && [f.a.sessionId, f.b.sessionId].sort().join() === [a.id, b.id].sort().join());
    expect(near).toBeDefined();
    expect(near!.state).toBe('new');
    expect(near!.lineCount).toBe(9);
    const repoFinding = view.findings.find((f) => f.kind === 'in-repository' && f.a.sessionId === c.id);
    expect(repoFinding).toMatchObject({ b: { sessionId: null, path: 'src/lib/format.ts', line: 1 } });

    // One drift.found per finding per session, however often it is worked out again.
    const firstFinds = found(a.id).flatMap((e) => e.findingIds);
    expect(firstFinds).toContain(near!.id);
    await host.handlers['drift.get']({ workspaceId: ws.id, refresh: true });
    expect(found(a.id).flatMap((e) => e.findingIds)).toEqual(firstFinds);

    const pieces = await host.handlers['drift.pieces']({ findingId: near!.id });
    expect([pieces.a.text, pieces.b.text].join('\n')).toContain('export function parseDuration(text: string): number {');
    expect([pieces.a.text, pieces.b.text].join('\n')).toContain('export function toMillis(text: string): number {');
    expect(pieces.cut).toBe(false);

    const draft = await host.handlers['drift.prompt']({ findingId: near!.id, sessionId: b.id });
    expect(draft.text).toContain('ADE compares text, not meaning');
    expect(draft.text).toContain('parseDuration');
    expect(draft.text).toContain(host.repos.sessions.require(a.id).branch!);
    // Drafting sends nothing.
    expect(host.repos.events.list(b.id).filter((e) => e.type === 'user.message')).toHaveLength(1);

    view = await host.handlers['drift.intended']({ findingId: near!.id, sessionId: a.id });
    expect(view.findings.find((f) => f.id === near!.id)?.state).toBe('intended');
    expect(host.repos.events.list(a.id).filter((e) => e.type === 'drift.seen')).toHaveLength(1);
    const forB = await host.handlers['drift.forSession']({ sessionId: b.id });
    expect(forB.findings.every((f) => f.a.sessionId === b.id || f.b.sessionId === b.id)).toBe(true);

    // A later edit inside the run brings the finding back as Changed since (the turn end schedules a pass).
    const changed = helper('parseDuration').replace("throw new Error('Not a duration: ' + text);", "throw new Error('Bad duration: ' + text);");
    await host.handlers['sessions.prompt']({ sessionId: a.id, content: text(`edit src/lib/time.ts ${oneLine(changed)}`) });
    await waitFor(() => endedTurns(a.id) >= 2 && host.repos.sessions.require(a.id).state === 'ready');
    await host.drift.idle(ws.id);
    view = await host.handlers['drift.get']({ workspaceId: ws.id, refresh: false });
    expect(view.findings.find((f) => f.id === near!.id)?.state).toBe('changed-since');
  }, 90_000);

  it('finds a removed declaration that another session uses, runs one pass at a time, and compares a working session at its last checkpoint', async () => {
    const d = await start('edit src/cache.ts export const keep = 1;');
    const e = await start('edit src/user.ts const hit = cacheFor(userKey);\\nexport const other = cacheFor(teamKey) ?? hit;');
    const ws = await workspace();
    await host.drift.idle(ws.id);
    const before = host.drift.passCount;
    const [v1, v2] = await Promise.all([host.handlers['drift.get']({ workspaceId: ws.id, refresh: true }), host.handlers['drift.get']({ workspaceId: ws.id, refresh: true })]);
    expect(host.drift.passCount).toBe(before + 1);
    expect(v1.findings).toEqual(v2.findings);
    const removed = v1.findings.find((f) => f.kind === 'removed-used');
    expect(removed).toMatchObject({ name: 'cacheFor', lineCount: 2, a: { sessionId: d.id, path: 'src/cache.ts', line: 1 }, b: { sessionId: e.id, path: 'src/user.ts' } });
    expect(removed!.places).toEqual([
      { path: 'src/user.ts', line: 1 },
      { path: 'src/user.ts', line: 2 },
    ]);
    const tellD = await host.handlers['drift.prompt']({ findingId: removed!.id, sessionId: d.id });
    expect(tellD.text).toContain('cacheFor(teamKey)');

    // A second turn that hangs: the session is working and is compared at its last checkpoint (the first turn's end).
    await host.handlers['sessions.prompt']({ sessionId: e.id, content: text('edit src/user.ts nothing\nhang') });
    await waitFor(() => host.repos.sessions.require(e.id).state === 'working' && host.repos.turns.list(e.id).length === 2);
    await host.drift.idle(ws.id);
    host.drift.minIntervalMs = 0;
    const v3 = await host.handlers['drift.get']({ workspaceId: ws.id, refresh: true });
    expect(v3.sessions.find((s) => s.id === e.id)?.stillWorking).toBe(true);
    expect(v3.findings.find((f) => f.id === removed!.id)).toBeDefined();
    await Promise.resolve(host.handlers['sessions.cancel']({ sessionId: e.id })).catch(() => undefined);
  }, 90_000);
});

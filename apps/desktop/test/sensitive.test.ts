import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionEvent } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { lookupCommand, parseLookup } from '../src/host/sensitive.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;

const ID = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const KEY = `AKIA${'Q'.repeat(16)}`;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-sensitive-'));
  repo = join(root, 'repo');
  mkdirSync(join(repo, 'src'), { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  writeFileSync(join(repo, 'package.json'), '{"name":"demo","dependencies":{}}\n');
  writeFileSync(join(repo, 'src', 'a.ts'), 'export const a = 1;\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo, env: ID });
  host = createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });
});

afterEach(async () => {
  await host.dispose();
  removeTemp(root);
});

function waitFor<T>(check: () => T | undefined | null | false, timeoutMs = 45_000): Promise<T> {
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
const state = (id: string) => host.repos.sessions.require(id).state;
const ended = (id: string, turns: number) => host.repos.turns.list(id).filter((t) => t.endedAt).length >= turns && state(id) === 'ready';

async function start(script: string) {
  const ws = await host.handlers['workspace.open']({ path: repo });
  const session = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text(script), permissionProfile: 'ask', bringChanges: false });
  return { ws, session };
}

async function prompt(id: string, script: string, turns: number) {
  await host.handlers['sessions.prompt']({ sessionId: id, content: text(script) });
  await waitFor(() => ended(id, turns));
}

describe('RV-18 sensitive changes with Git and the fake agent', () => {
  it('ties a dependency to the install command the user approved, and finds workflows and guards', async () => {
    const events: SessionEvent[] = [];
    host.bus.on('session.event', (e) => events.push(e));
    const { session } = await start(
      [
        'ask npm install left-pad',
        'edit package.json {"name":"demo","dependencies":{"left-pad":"1.3.0"}}\\n',
        'edit .github/workflows/ci.yml on: push\\njobs: {}\\n',
        'edit src/a.ts export const a = 1;\\n// eslint-disable-next-line no-console\\nconsole.log(a);\\n',
        'say Done.',
      ].join('\n'),
    );
    await waitFor(() => state(session.id) === 'waiting-on-user');
    const req = events.find((e) => e.type === 'permission.requested');
    if (req?.type !== 'permission.requested') throw new Error('no permission request');
    await host.handlers['sessions.answerPermission']({ sessionId: session.id, requestId: req.requestId, optionId: req.options.find((o) => o.kind === 'allow_once')!.optionId });
    await waitFor(() => ended(session.id, 1));

    const view = await host.handlers['sensitive.list']({ sessionId: session.id });
    const dep = view.findings.find((f) => f.kind === 'dependency-added')!;
    expect(dep).toMatchObject({
      category: 'dependencies',
      title: 'Adds dependency left-pad 1.3.0, new to this repository',
      weight: 'close',
      path: 'package.json',
      line: 1,
      turnIndex: 0,
      route: { kind: 'approved', command: 'npm install left-pad', turnIndex: 0 },
      seen: 'no',
      lookup: 'left-pad',
    });
    // The fake agent's script is the user's prompt, so it names the package.
    expect(dep.mention).toEqual({ turnIndex: 0 });
    expect(view.findings.find((f) => f.category === 'automation')).toMatchObject({ title: 'Adds .github/workflows/ci.yml', weight: 'close', turnIndex: 0 });
    expect(view.findings.find((f) => f.category === 'guards')).toMatchObject({ path: 'src/a.ts', line: 2, title: 'Switches off an ESLint rule in a.ts', turnIndex: 0 });
    expect(view.counted).toBe(view.findings.length);
  }, 60_000);

  it('masks a secret, never stores it, and brings a seen finding back as changed', async () => {
    const { ws, session } = await start(`edit src/config.ts export const aws = '${KEY}';\\nexport const b = 1;\\n\nsay Added the config.`);
    await waitFor(() => ended(session.id, 1));
    const view = await host.handlers['sensitive.list']({ sessionId: session.id });
    const secret = view.findings.find((f) => f.category === 'secrets')!;
    expect(secret).toMatchObject({ title: 'Adds an AWS access key (AKIA…) in config.ts', line: 1, weight: 'close' });
    expect(JSON.stringify(view)).not.toContain(KEY);

    // Seen lowers the count; the same lines stay seen after a turn that changes something else.
    const seen = await host.handlers['sensitive.seen']({ sessionId: session.id, ids: [secret.id] });
    expect(seen.findings.find((f) => f.id === secret.id)?.seen).toBe('yes');
    expect(seen.counted).toBe(view.counted - 1);
    await prompt(session.id, 'edit src/a.ts export const a = 2;\\n', 2);
    expect((await host.handlers['sensitive.list']({ sessionId: session.id })).findings.find((f) => f.category === 'secrets')?.seen).toBe('yes');

    // A guard marked seen returns as "Changed since seen" when its line changes.
    await prompt(session.id, 'edit src/a.ts export const a = 2; // @ts-ignore\\n', 3);
    const guard = (await host.handlers['sensitive.list']({ sessionId: session.id })).findings.find((f) => f.category === 'guards')!;
    await host.handlers['sensitive.seen']({ sessionId: session.id, ids: [guard.id] });
    await prompt(session.id, 'edit src/a.ts export const a = 3; // @ts-ignore\\n', 4);
    const after = (await host.handlers['sensitive.list']({ sessionId: session.id })).findings.find((f) => f.category === 'guards')!;
    expect(after.id).not.toBe(guard.id);
    expect(after.seen).toBe('changed');
    expect(after.turnIndex).toBe(3);

    // Landing with unseen findings is recorded; no secret reaches the event log's seen events or the audit log.
    await host.handlers['sessions.land']({ sessionId: session.id, mode: 'apply', files: ['src/a.ts', 'src/config.ts'] });
    const audit = await host.handlers['audit.list']({ workspaceId: ws.id });
    const landing = audit.find((a) => a.action === 'session.land.apply')!;
    expect(landing.detail.sensitive).toEqual(['Silences a TypeScript error in a.ts (src/a.ts:1)']);
    const stored = JSON.stringify([host.repos.events.listOfTypes(session.id, ['sensitive.seen']), audit]);
    expect(stored).not.toContain(KEY);
    expect(stored).not.toContain('AKIA…');
  }, 90_000);

  it('honours switched-off categories and expected paths, and keeps the registry look-up off until switched on', async () => {
    const { ws, session } = await start('edit AGENTS.md Always run the tests.\\n\nedit src/b.ts // @ts-nocheck\\n\nsay Done.');
    await waitFor(() => ended(session.id, 1));
    const all = await host.handlers['sensitive.list']({ sessionId: session.id });
    expect(all.findings.map((f) => f.category).sort()).toEqual(['agent-config', 'guards']);
    expect(all.findings.find((f) => f.category === 'agent-config')?.detail).toBe('Later sessions read this file as instructions.');

    const settings = await host.handlers['sensitive.settings.get']({ workspaceId: ws.id });
    expect(settings).toEqual({ off: [], expected: [], registryLookup: false });
    await host.handlers['sensitive.settings.set']({ workspaceId: ws.id, settings: { off: ['guards'], expected: ['AGENTS.md'], registryLookup: false } });
    const next = await host.handlers['sensitive.list']({ sessionId: session.id });
    expect(next.findings.map((f) => [f.category, f.expected])).toEqual([['agent-config', true]]);
    expect(next.counted).toBe(0);

    expect(await host.handlers['sensitive.lookupPreview']({ sessionId: session.id, name: 'left-pad' })).toEqual({ command: ['npm', 'view', 'left-pad', 'time.created', 'versions', '--json'], enabled: false });
    await expect(host.handlers['sensitive.lookup']({ sessionId: session.id, name: 'left-pad' })).rejects.toThrow(/Settings/);
    // The generic settings request cannot switch it on behind the section's back.
    expect(() => host.handlers['settings.set']({ key: `sensitive.${ws.id}`, value: { registryLookup: true } })).toThrow(/own request/);
  }, 60_000);

  it.runIf(process.platform === 'linux')('reports an executable bit Git tracks (Linux)', async () => {
    const { session } = await start('touch run.sh echo hi\\n\nsay Done.');
    await waitFor(() => ended(session.id, 1));
    chmodSync(join(host.repos.sessions.require(session.id).worktreePath!, 'run.sh'), 0o755);
    const view = await host.handlers['sensitive.list']({ sessionId: session.id });
    expect(view.findings.find((f) => f.kind === 'executable')?.title).toBe('Adds run.sh as an executable file');
    expect(view.notes).toEqual([]);
  }, 60_000);

  it.runIf(process.platform === 'win32')('says executable bits are not checked where Git does not track them (Windows)', async () => {
    const { session } = await start('touch run.sh echo hi\\n\nsay Done.');
    await waitFor(() => ended(session.id, 1));
    const view = await host.handlers['sensitive.list']({ sessionId: session.id });
    expect(view.notes.join(' ')).toContain('Executable bits are not checked');
  }, 60_000);
});

describe('RV-18 registry look-up output', () => {
  it('reads the first-published date and the version count, or the error in words', () => {
    expect(lookupCommand('@scope/pkg')).toEqual(['npm', 'view', '@scope/pkg', 'time.created', 'versions', '--json']);
    expect(parseLookup('{\n  "time.created": "2014-03-14T09:09:20.762Z",\n  "versions": ["1.0.0", "1.3.0"]\n}\n', 0)).toEqual({ created: '2014-03-14T09:09:20.762Z', versions: 2, error: null });
    expect(parseLookup('{ "time.created": "2026-11-01T00:00:00.000Z", "versions": "0.0.1" }', 0)).toMatchObject({ versions: 1 });
    expect(parseLookup('{ "error": { "code": "E404", "summary": "Not found - GET https://registry.npmjs.org/nope" } }', 1)).toMatchObject({ error: 'Not found - GET https://registry.npmjs.org/nope' });
    expect(parseLookup('', null).error).toContain('20 seconds');
  });
});

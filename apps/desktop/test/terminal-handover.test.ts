import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { CommandBlock, Session } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { DEFAULT_SCRIPTS_DIR } from '@ade/shell-integration';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { RUN_IN_PLACE_SETTING } from '../src/host/session-service.ts';
import { openInbox } from '../src/pty/inbox.ts';
import { heldCli, terminalOf } from '../src/renderer/src/lib/handover.ts';
import { useStore } from '../src/renderer/src/lib/store.ts';
import { useTerminals } from '../src/renderer/src/lib/terminals.ts';
import { removeTemp } from './cleanup.ts';

vi.mock('../src/renderer/src/lib/bridge.ts', () => ({ host: {}, pty: {}, platform: () => process.platform, onMain: () => undefined, isReplacedConnection: () => false }));

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ade-handover-'));
});

async function until<T>(check: () => T | undefined | null | false): Promise<T> {
  for (const end = Date.now() + 30_000; Date.now() < end; ) {
    const v = check();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('timed out waiting');
}

describe('SM-23 the ade command', () => {
  afterEach(() => removeTemp(root));
  const bin = join(DEFAULT_SCRIPTS_DIR, 'bin');
  const run = (args: string[], env: Record<string, string>) => {
    const full = { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`, ...env };
    return process.platform === 'win32'
      ? execFileSync('cmd.exe', ['/d', '/c', 'ade', ...args], { env: full, encoding: 'utf8', windowsHide: true, stdio: 'pipe' })
      : execFileSync('ade', args, { env: full, encoding: 'utf8', windowsHide: true, stdio: 'pipe' });
  };

  it('asks ADE to continue the conversation of its terminal', async () => {
    const asked: string[] = [];
    const inbox = openInbox((id, request) => asked.push(`${id} ${request}`), join(root, 'in box'));
    expect(run(['continue'], { ADE_TERMINAL: 'term-1', ADE_INBOX: inbox.dir })).toMatch(/continues this conversation/);
    await until(() => asked.length);
    expect(asked).toEqual(['term-1 continue']);
    inbox.stop();
  });

  it('explains itself, and says when it is outside ADE', () => {
    expect(run([], {})).toMatch(/ade continue/);
    expect(() => run(['continue'], { ADE_TERMINAL: '', ADE_INBOX: '' })).toThrow(/works in a terminal inside ADE/);
    expect(() => run(['nonsense'], {})).toThrow();
  });
});

describe('SM-23 the CLI of a terminal', () => {
  afterEach(() => removeTemp(root));
  const block = (command: string, endedAt: number | null = 2): CommandBlock => ({ id: command, command, cwd: '/w', startedAt: 1, endedAt, exitCode: 0, output: '', truncated: false });
  const term = { kind: 'smart' as const, cwd: '/r', agentId: null, exited: false };
  it('is the one that runs, or the last that ran', () => {
    expect(heldCli(term, [block('claude'), block('codex resume abc'), block('ls'), block('ade continue', null)])).toMatchObject({ agentId: 'codex', running: false, cwd: '/w' });
    expect(heldCli(term, [block('codex'), block('claude --resume x', null)])).toMatchObject({ agentId: 'claude-code', running: true });
    expect(heldCli(term, [block('ls')])).toBeNull();
    // Signing in holds no conversation, and `cd` comes before the start.
    expect(heldCli(term, [block('claude'), block('codex login'), block('claude --version')])).toMatchObject({ agentId: 'claude-code', command: 'claude' });
    expect(heldCli(term, [block('cd api && claude')])).toMatchObject({ cwd: '/w/api' });
    expect(heldCli({ ...term, kind: 'agent-ui', agentId: 'gemini' }, [])).toMatchObject({ agentId: 'gemini', running: true });
  });
});

describe('SM-23 the terminal that has a session’s conversation', () => {
  const show = (command: string, endedAt: number | null, patch: object = {}) => {
    useStore.setState({ sessions: { s1: { id: 's1', agentId: 'claude-code', agentSessionId: 'own-1234' } as Session } });
    useTerminals.setState({
      terminals: { t1: { id: 't1', kind: 'smart', cwd: '/r', sessionId: 's1', agentId: null, exited: false, ...patch } as never },
      blocks: { t1: [{ id: 'b', command, cwd: '/r', startedAt: 1, endedAt, exitCode: null, output: '', truncated: false }] },
    });
    return terminalOf('s1');
  };
  it('is one whose CLI opened it and still runs, not any CLI of the session', () => {
    expect(show('claude --resume own-1234', null)).toBe('t1');
    expect(show('claude --resume own-1234', 2)).toBeNull();
    expect(show('claude', null)).toBeNull();
    expect(show('claude --resume other-99', null)).toBeNull();
    expect(show('', 2, { kind: 'agent-ui', agentId: 'claude-code', command: 'claude --resume own-1234' })).toBe('t1');
    expect(show('', 2, { kind: 'agent-ui', agentId: 'claude-code', command: 'claude' })).toBeNull();
  });
});

describe('SM-23 continuing from a terminal', () => {
  let repo: string;
  let host: Host;
  beforeEach(async () => {
    repo = join(root, 'repo');
    mkdirSync(repo);
    await git(['init', '-q', '-b', 'main'], { cwd: repo });
    await git(['config', 'user.name', 'T'], { cwd: repo });
    await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
    writeFileSync(join(repo, 'README.md'), '# Demo\n');
    await git(['add', '-A'], { cwd: repo });
    await git(['commit', '-q', '-m', 'init'], { cwd: repo });
    host = createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });
  });
  afterEach(async () => {
    await host.dispose();
    removeTemp(root);
  });

  const said = (text: string, answer: string) => [
    { sessionUpdate: 'user_message_chunk', content: { type: 'text', text } },
    { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: answer } },
  ];
  const store = (id: string, cwd: string, history: unknown[]) => {
    const dir = join(root, 'userData', 'fake-agent');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${id}.json`), JSON.stringify({ cwd, modeId: 'build', history, title: 'Fix the parser', updatedAt: new Date().toISOString() }));
  };
  const texts = (id: string) =>
    host.repos.events.list(id).flatMap((e) => (e.type === 'user.message' ? [`user: ${e.content.map((c) => (c.type === 'text' ? c.text : '')).join('')}`] : e.type === 'agent.message' ? [`agent: ${e.text}`] : []));
  const notices = (id: string) => host.repos.events.list(id).flatMap((e) => (e.type === 'notice' ? [e.text] : []));

  it('starts a session from a CLI that ran in the checkout, with its talk and its uncommitted files', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    writeFileSync(join(repo, 'by-cli.txt'), 'made in the CLI');
    store('cli-123', ws.rootPath, said('Fix the parser', 'Fixed it'));
    const { session, created } = await host.handlers['sessions.fromTerminal']({ agentId: 'fake', command: 'fake', cwd: repo, startedAt: Date.now() - 60_000, sessionId: null });
    expect(created).toBe(true);
    await until(() => host.repos.sessions.require(session.id).state === 'ready');
    const s = host.repos.sessions.require(session.id);
    expect(s).toMatchObject({ title: 'Fix the parser', agentSessionId: 'cli-123' });
    expect(readFileSync(join(s.worktreePath!, 'by-cli.txt'), 'utf8')).toBe('made in the CLI');
    expect(texts(session.id)).toEqual(['user: Fix the parser', 'agent: Fixed it']);
  });

  it('gives a session its own conversation back, with only what is new', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    const session = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: [{ type: 'text', text: 'say first answer' }], permissionProfile: 'ask', bringChanges: false });
    await until(() => host.repos.sessions.require(session.id).state === 'ready' && host.repos.turns.list(session.id)[0]?.endedAt);
    const s = host.repos.sessions.require(session.id);
    const { agentSessionId, env } = await host.handlers['sessions.detach']({ sessionId: session.id });
    expect(env).toEqual({});
    store(agentSessionId!, s.worktreePath!, [...said('say first answer', 'first answer'), ...said('asked in the terminal', 'answered in the terminal')]);
    const before = texts(session.id);

    const back = await host.handlers['sessions.fromTerminal']({ agentId: 'fake', command: `fake --resume ${agentSessionId}`, cwd: s.worktreePath!, startedAt: Date.now() - 60_000, sessionId: session.id });
    expect(back).toMatchObject({ created: false, session: { id: session.id } });
    expect(texts(session.id)).toEqual([...before, 'user: asked in the terminal', 'agent: answered in the terminal']);
    expect(notices(session.id).at(-1)).toMatch(/with what was said there/);

    // Nothing more was said: nothing is shown twice.
    await host.handlers['sessions.detach']({ sessionId: session.id });
    await host.handlers['sessions.fromTerminal']({ agentId: 'fake', command: `fake --resume ${agentSessionId}`, cwd: s.worktreePath!, startedAt: Date.now() - 60_000, sessionId: session.id });
    expect(texts(session.id)).toHaveLength(before.length + 2);
    expect(notices(session.id).at(-1)).toMatch(/Nothing new/);

    // And the session goes on.
    await host.handlers['sessions.prompt']({ sessionId: session.id, content: [{ type: 'text', text: 'say and on' }] });
    await until(() => texts(session.id).some((t) => t.startsWith('agent: and on')));
  });

  it('gives a session in the checkout its own conversation back, not a second session', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    host.repos.settings.set(RUN_IN_PLACE_SETTING, true);
    const session = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: [{ type: 'text', text: 'say first answer' }], permissionProfile: 'ask', inPlace: true, bringChanges: false });
    await until(() => host.repos.sessions.require(session.id).state === 'ready' && host.repos.turns.list(session.id)[0]?.endedAt);
    const { agentSessionId } = await host.handlers['sessions.detach']({ sessionId: session.id });
    store(agentSessionId!, ws.rootPath, said('say first answer', 'first answer'));
    const back = await host.handlers['sessions.fromTerminal']({ agentId: 'fake', command: `fake --resume ${agentSessionId}`, cwd: repo, startedAt: Date.now() - 60_000, sessionId: session.id });
    expect(back).toMatchObject({ created: false, session: { id: session.id } });
  });

  it('never takes a newer conversation of another folder', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    const other = join(root, 'other');
    mkdirSync(other);
    store('cli-here', ws.rootPath, said('In this folder', 'Yes'));
    store('cli-elsewhere', other, said('In another folder', 'No'));
    const { session } = await host.handlers['sessions.fromTerminal']({ agentId: 'fake', command: 'fake', cwd: repo, startedAt: Date.now() - 60_000, sessionId: null });
    expect(session.agentSessionId ?? host.repos.sessions.require(session.id).agentSessionId).not.toBe('cli-elsewhere');
    await until(() => host.repos.sessions.require(session.id).state === 'ready');
    expect(texts(session.id)).toEqual(['user: In this folder', 'agent: Yes']);
  });

  it('shows what was said in the terminal when a message brings the conversation back, also after a restart', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    const session = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: [{ type: 'text', text: 'say first answer' }], permissionProfile: 'ask', bringChanges: false });
    await until(() => host.repos.sessions.require(session.id).state === 'ready' && host.repos.turns.list(session.id)[0]?.endedAt);
    const s = host.repos.sessions.require(session.id);
    const { agentSessionId } = await host.handlers['sessions.detach']({ sessionId: session.id });
    store(agentSessionId!, s.worktreePath!, [...said('say first answer', 'first answer'), ...said('asked in the terminal', 'answered in the terminal')]);
    const before = texts(session.id);
    await host.dispose();
    host = createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });
    await host.handlers['sessions.prompt']({ sessionId: session.id, content: [{ type: 'text', text: 'say and on' }] });
    await until(() => texts(session.id).some((t) => t.startsWith('agent: and on')));
    expect(texts(session.id).slice(0, before.length + 3)).toEqual([...before, 'user: asked in the terminal', 'agent: answered in the terminal', 'user: say and on']);
  });

  it('says before the CLI is closed whether it can go on', async () => {
    const from = { agentId: 'fake' as const, command: 'fake', startedAt: null, sessionId: null };
    await host.handlers['workspace.open']({ path: repo });
    await expect(host.handlers['sessions.checkFromTerminal']({ ...from, cwd: root })).rejects.toThrow(/no repository open in ADE/);
    await expect(host.handlers['sessions.checkFromTerminal']({ ...from, cwd: repo })).resolves.toEqual({ ok: true });
  });

  it('says why it cannot', async () => {
    const from = { agentId: 'fake' as const, command: 'fake', startedAt: null, sessionId: null };
    await host.handlers['workspace.open']({ path: repo });
    await expect(host.handlers['sessions.fromTerminal']({ ...from, cwd: root })).rejects.toThrow(/no repository open in ADE/);
    await expect(host.handlers['sessions.fromTerminal']({ ...from, cwd: repo })).rejects.toThrow(/keeps no conversation/);
  });
});

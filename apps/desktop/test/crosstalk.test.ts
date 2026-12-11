import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import type { SessionEvent } from '@ade/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;

beforeEach(async () => {
  process.env.ADE_FAKE_MCP_HTTP = '1';
  root = mkdtempSync(join(tmpdir(), 'ade-xt-'));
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
  delete process.env.ADE_FAKE_MCP_HTTP;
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
const ended = (id: string) => host.repos.turns.list(id).filter((t) => t.endedAt).length;
const ready = (id: string, turns = 1) => waitFor(() => host.repos.sessions.require(id).state === 'ready' && ended(id) >= turns);
const events = (id: string) => host.repos.events.list(id);
const messages = (id: string) => events(id).flatMap((e) => (e.type === 'agent.message' ? [e.text] : []));
/** The text answer of the session's newest tool call. */
const lastToolAnswer = (id: string) => {
  const update = events(id).filter((e): e is Extract<SessionEvent, { type: 'tool.update' }> => e.type === 'tool.update').at(-1);
  const block = update?.content?.[0];
  return { status: update?.status, text: block?.type === 'text' ? block.text : '' };
};

async function workspace(on = true) {
  const ws = await host.handlers['workspace.open']({ path: repo });
  await host.handlers['mcp.setEnabled']({ workspaceId: ws.id, source: 'built-in', name: 'ade-crosstalk', enabled: on });
  return ws;
}

async function session(workspaceId: string, title: string, prompt: string) {
  const s = await host.sessions.create({ workspaceId, agentId: 'fake', title, prompt: text(prompt), permissionProfile: 'ask' });
  await ready(s.id);
  return s;
}

async function turn(sessionId: string, prompt: string) {
  const before = ended(sessionId);
  await host.sessions.prompt(sessionId, text(prompt));
  await ready(sessionId, before + 1);
}

async function call(spec: { url: string; headers: Record<string, string> }, tool: string, args: Record<string, unknown> = {}) {
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(spec.url), { requestInit: { headers: spec.headers } }));
  try {
    const res = await client.callTool({ name: tool, arguments: args });
    return { isError: res.isError === true, text: (res.content as { type: string; text: string }[]).map((b) => b.text).join('\n') };
  } finally {
    await client.close();
  }
}

describe('CO-16 crosstalk', () => {
  it('lists peers with name, fence, plan and files and none of their prompts or messages; claims show to peers', async () => {
    const ws = await workspace();
    const b = await session(ws.id, 'Docs work', 'plan Write the guide; Review it\nedit docs/guide.md Line one\\nLine two\nsay MESSAGE-OF-B\nPROMPT-WORDS-OF-B');
    await host.fences.set(b.id, ['docs/**'], false);
    const a = await session(ws.id, 'Auth work', 'mcptool ade-crosstalk list_peers');

    const answer = lastToolAnswer(a.id);
    expect(answer.status).toBe('completed');
    const { peers } = JSON.parse(answer.text) as { peers: { sessionId: string; name: string; fence: string[]; planEntry: string; files: unknown[]; agent: string; mark: unknown }[] };
    expect(peers).toHaveLength(1);
    expect(peers[0]).toMatchObject({ sessionId: b.id, name: 'Docs work', agent: 'fake', fence: ['docs/**'], planEntry: 'Write the guide', files: [{ path: 'docs/guide.md', added: 2, removed: 0 }] });
    expect(peers[0]!.mark).toMatchObject({ shape: expect.any(String), fill: expect.any(String) });
    expect(answer.text).not.toContain('PROMPT-WORDS-OF-B');
    expect(answer.text).not.toContain('MESSAGE-OF-B');
    expect(answer.text).not.toContain('Line one');
    // The tool call is an ordinary tool card in the timeline.
    expect(events(a.id).find((e) => e.type === 'tool.call')).toMatchObject({ title: 'ade-crosstalk: list_peers', kind: 'other' });

    // A claim: a session event and an audit row in the claimant; the peer sees it in list_peers and who_changes.
    await turn(a.id, 'mcptool ade-crosstalk claim {"paths":["src/auth/**"],"reason":"Refactoring sign-in"}');
    expect(lastToolAnswer(a.id).text).toContain('A claim, not a lock.');
    expect(events(a.id).find((e) => e.type === 'crosstalk.claim')).toMatchObject({ paths: ['src/auth/**'], reason: 'Refactoring sign-in' });
    expect(host.repos.audit.list(ws.id).find((r) => r.action === 'crosstalk.claim')).toMatchObject({ sessionId: a.id, actor: 'agent', detail: { paths: ['src/auth/**'] } });
    expect(events(b.id).some((e) => e.type === 'crosstalk.claim')).toBe(false);
    await turn(b.id, 'mcptool ade-crosstalk list_peers');
    const seen = JSON.parse(lastToolAnswer(b.id).text) as { peers: { name: string; claims: { paths: string[]; reason: string }[] }[] };
    expect(seen.peers[0]).toMatchObject({ name: 'Auth work', claims: [{ paths: ['src/auth/**'], reason: 'Refactoring sign-in' }] });
    await turn(b.id, 'mcptool ade-crosstalk who_changes {"path":"src/auth/login.ts"}');
    expect(JSON.parse(lastToolAnswer(b.id).text)).toMatchObject({ path: 'src/auth/login.ts', peers: [{ name: 'Auth work', claimedBy: [{ paths: ['src/auth/**'] }] }] });
  }, 90_000);

  it('turns a note into a Needs-you item and delivers nothing until the user does', async () => {
    const ws = await workspace();
    const b = await session(ws.id, 'Docs work', 'say Ready.');
    const a = await session(ws.id, 'Auth work', 'mcptool ade-crosstalk leave_note {"to":"Docs work","text":"Please leave README.md to me. password=hunter2hunter2"}');
    expect(lastToolAnswer(a.id).text).toContain('Nothing was sent to Docs work');

    const item = await waitFor(() => host.sessions.inbox().find((i) => i.kind === 'note'));
    expect(item).toMatchObject({ sessionId: b.id, title: 'Note from Auth work for Docs work', note: { fromSessionId: a.id, toSessionId: b.id, text: 'Please leave README.md to me. password=[redacted]' } });
    // Dismiss all leaves it: it waits for an answer.
    host.sessions.dismissInbox();
    expect(host.sessions.inbox().some((i) => i.kind === 'note')).toBe(true);
    // The target received nothing.
    const beforeDeliver = events(b.id).filter((e) => e.type === 'user.message').length;
    expect(events(b.id).some((e) => e.type === 'user.message' && JSON.stringify(e.content).includes('README.md to me'))).toBe(false);

    // Deliver, edited: a message with origin crosstalk, labelled with its sender; audited; the item goes.
    const res = await host.handlers['crosstalk.deliver']({ noteId: item.note!.noteId, text: 'Please leave README.md to me.' });
    expect(res.ok).toBe(true);
    await ready(b.id, 2);
    const delivered = events(b.id).filter((e) => e.type === 'user.message').at(-1)!;
    expect(events(b.id).filter((e) => e.type === 'user.message')).toHaveLength(beforeDeliver + 1);
    expect(delivered).toMatchObject({ origin: 'crosstalk', noteFrom: { sessionId: a.id, name: 'Auth work' } });
    expect(JSON.stringify(delivered)).toContain('The user read it and delivered it to you:\\n\\nPlease leave README.md to me.');
    expect(events(a.id).find((e) => e.type === 'crosstalk.note_resolved')).toMatchObject({ outcome: 'delivered', edited: true });
    expect(host.repos.audit.list(ws.id).find((r) => r.action === 'crosstalk.delivered')).toMatchObject({ actor: 'user', sessionId: b.id, detail: { from: a.id, to: b.id } });
    expect(host.sessions.inbox().some((i) => i.kind === 'note')).toBe(false);
    await expect(host.handlers['crosstalk.deliver']({ noteId: item.note!.noteId })).rejects.toMatchObject({ code: 'not_found' });

    // Drop: recorded, nothing delivered.
    await turn(a.id, 'mcptool ade-crosstalk leave_note {"to":"Docs work","text":"Second thought"}');
    const second = await waitFor(() => host.sessions.inbox().find((i) => i.kind === 'note'));
    await host.handlers['crosstalk.drop']({ noteId: second.note!.noteId });
    expect(events(a.id).filter((e) => e.type === 'crosstalk.note_resolved').at(-1)).toMatchObject({ outcome: 'dropped', text: null });
    expect(events(b.id).some((e) => e.type === 'user.message' && JSON.stringify(e.content).includes('Second thought'))).toBe(false);
    expect(host.sessions.inbox().some((i) => i.kind === 'note')).toBe(false);
  }, 90_000);

  it('binds each token to its session, refuses unknown tokens, excludes and refuses ended sessions, on loopback only', async () => {
    const ws = await workspace();
    const b = await session(ws.id, 'Docs work', 'say Ready.');
    const a = await session(ws.id, 'Auth work', 'say Ready.');
    const specA = await host.crosstalk.mcp.specFor(a.id);
    const specB = await host.crosstalk.mcp.specFor(b.id);
    expect(specA.headers.Authorization).not.toBe(specB.headers.Authorization);
    expect(host.crosstalk.mcp.address()?.address).toBe('127.0.0.1');
    expect(new URL(specA.url).hostname).toBe('127.0.0.1');

    // A's token acts as A: it sees B as its peer, and its claim lands in A, never in B.
    const asA = JSON.parse((await call(specA, 'list_peers')).text) as { peers: { sessionId: string }[] };
    expect(asA.peers.map((p) => p.sessionId)).toEqual([b.id]);
    await call(specA, 'claim', { paths: ['lib/**'], reason: 'Mine' });
    expect(events(a.id).some((e) => e.type === 'crosstalk.claim')).toBe(true);
    expect(events(b.id).some((e) => e.type === 'crosstalk.claim')).toBe(false);
    // A cannot leave a note to itself by naming itself.
    expect(await call(specA, 'leave_note', { to: 'Auth work', text: 'x' })).toMatchObject({ isError: true });

    // An invalid token is refused.
    const bad = await fetch(specA.url, { method: 'POST', headers: { Authorization: 'Bearer 0000', 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{}' });
    expect(bad.status).toBe(401);
    const none = await fetch(specA.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(none.status).toBe(401);

    // B ends: it is no longer a peer, and its token is refused.
    await host.handlers['sessions.discard']({ sessionId: b.id });
    await waitFor(() => host.repos.sessions.require(b.id).state === 'discarded');
    expect(JSON.parse((await call(specA, 'list_peers')).text)).toMatchObject({ peers: [] });
    const gone = await fetch(specB.url, { method: 'POST', headers: { ...specB.headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{}' });
    expect([401, 403]).toContain(gone.status);
  }, 90_000);

  it('passes the server only to sessions of a workspace that switched it on', async () => {
    const ws = await workspace(false);
    const listed = await host.handlers['mcp.list']({ workspaceId: ws.id });
    expect(listed.servers.find((s) => s.name === 'ade-crosstalk')).toMatchObject({ source: 'built-in', kind: 'http', enabled: false, perWorkspace: true });
    const off = await session(ws.id, 'Off', 'mcp');
    expect(messages(off.id).join(' ')).toContain('MCP servers: none.');
    await host.handlers['mcp.setEnabled']({ workspaceId: ws.id, source: 'built-in', name: 'ade-crosstalk', enabled: true });
    const on = await session(ws.id, 'On', 'mcp');
    expect(messages(on.id).join(' ')).toContain('MCP servers: ade-crosstalk.');
    await host.handlers['mcp.setEnabled']({ workspaceId: ws.id, source: 'built-in', name: 'ade-crosstalk', enabled: false });
    const offAgain = await session(ws.id, 'Off again', 'mcp');
    expect(messages(offAgain.id).join(' ')).toContain('MCP servers: none.');
    // Per workspace: without a workspace the switch cannot be set.
    await expect(host.handlers['mcp.setEnabled']({ workspaceId: null, source: 'built-in', name: 'ade-crosstalk', enabled: true })).rejects.toMatchObject({ code: 'invalid' });
  }, 90_000);
});

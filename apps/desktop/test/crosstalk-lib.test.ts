import { describe, expect, it } from 'vitest';
import type { SessionEvent } from '@ade/contracts';
import { projectSession } from '@ade/session-core';
import { parseScript } from '@ade/fake-agent';
import {
  claimFrom,
  deliveredMessage,
  landedSinceMyBase,
  listPeers,
  noteText,
  resolvePeer,
  whoChanges,
  type CrosstalkSnapshot,
  type PeerFacts,
} from '../src/host/crosstalk-mcp.ts';
import { parseLog } from '../src/host/crosstalk.ts';

const peer = (over: Partial<PeerFacts> = {}): PeerFacts => ({
  sessionId: 's-b',
  name: 'Docs work',
  mark: { shape: 'square', fill: 'solid' },
  agent: 'fake',
  state: 'working',
  fence: ['docs/**'],
  planEntry: 'Write the guide',
  files: [{ path: 'docs/guide.md', added: 3, removed: 1 }],
  claims: [],
  ...over,
});

const snap = (over: Partial<CrosstalkSnapshot> = {}): CrosstalkSnapshot => ({
  self: { sessionId: 's-a', name: 'Auth work', files: ['src/auth/login.ts', 'README.md'] },
  peers: [peer()],
  landed: [],
  caseInsensitive: false,
  ...over,
});

describe('CO-16 list_peers', () => {
  it('lists metadata only: name, mark, agent, state, fence, plan entry, files and claims', () => {
    const out = listPeers(snap());
    expect(out.peers).toEqual([
      {
        sessionId: 's-b',
        name: 'Docs work',
        mark: { shape: 'square', fill: 'solid' },
        agent: 'fake',
        state: 'working',
        fence: ['docs/**'],
        planEntry: 'Write the guide',
        files: [{ path: 'docs/guide.md', added: 3, removed: 1 }],
        moreFiles: 0,
        claims: [],
      },
    ]);
    expect(out.note).toContain('not a lock');
  });

  it('caps files and claims and says when no peer works', () => {
    const files = Array.from({ length: 130 }, (_, i) => ({ path: `f${i}.ts`, added: 1, removed: 0 }));
    const claims = Array.from({ length: 14 }, (_, i) => ({ paths: [`p${i}`], reason: 'r', at: `2026-01-01T00:00:${String(i).padStart(2, '0')}Z` }));
    const [p] = listPeers(snap({ peers: [peer({ files, claims })] })).peers;
    expect(p!.files).toHaveLength(100);
    expect(p!.moreFiles).toBe(30);
    expect(p!.claims.map((c) => c.paths[0])).toEqual(['p4', 'p5', 'p6', 'p7', 'p8', 'p9', 'p10', 'p11', 'p12', 'p13']);
    expect(listPeers(snap({ peers: [] })).note).toBe('No other live session works in this workspace.');
  });
});

describe('CO-16 who_changes', () => {
  it('names peers that changed, fenced or claimed a path', () => {
    const claim = { paths: ['src/auth/**'], reason: 'Refactoring sign-in', at: 'x' };
    const s = snap({ peers: [peer(), peer({ sessionId: 's-c', name: 'Login', fence: [], files: [], claims: [claim] })] });
    expect(whoChanges(s, './docs/guide.md').peers).toEqual([{ sessionId: 's-b', name: 'Docs work', changed: { path: 'docs/guide.md', added: 3, removed: 1 }, fencedBy: ['docs/**'], claimedBy: [] }]);
    expect(whoChanges(s, 'src\\auth\\login.ts').peers).toEqual([{ sessionId: 's-c', name: 'Login', changed: null, fencedBy: [], claimedBy: [claim] }]);
    expect(whoChanges(s, 'package.json')).toMatchObject({ path: 'package.json', peers: [], note: 'No live peer changed, fenced or claimed this path.' });
  });

  it('ignores case only where the file system does', () => {
    expect(whoChanges(snap(), 'DOCS/Guide.md').peers).toHaveLength(0);
    expect(whoChanges(snap({ caseInsensitive: true }), 'DOCS/Guide.md').peers).toHaveLength(1);
  });
});

describe('CO-16 landed_since_my_base', () => {
  it('keeps landings and commits that touch files this session changed, newest first', () => {
    const s = snap({
      landed: [
        { kind: 'landing', id: 'l1', title: 'Docs work', at: '2026-01-02T00:00:00Z', files: ['docs/a.md'] },
        { kind: 'commit', id: 'abc123', title: 'Fix login', at: '2026-01-03T00:00:00Z', files: ['src/auth/login.ts', 'x.ts'] },
        { kind: 'landing', id: 'l2', title: 'Readme', at: '2026-01-01T00:00:00Z', files: ['README.md'] },
      ],
    });
    const out = landedSinceMyBase(s);
    expect(out.myFiles).toBe(2);
    expect(out.landed.map((l) => [l.id, l.files])).toEqual([
      ['abc123', ['src/auth/login.ts']],
      ['l2', ['README.md']],
    ]);
  });

  it('says so when the session changed nothing', () => {
    expect(landedSinceMyBase(snap({ self: { sessionId: 's-a', name: 'A', files: [] } })).note).toBe('This session has not changed any file yet.');
  });
});

describe('CO-16 claims, notes and peers', () => {
  it('normalises claimed paths and keeps the reason to one redacted line', () => {
    expect(claimFrom(['./src/auth/', 'src/auth', 'src\\b.ts', ' '], 'Refactor\nsign-in token=abcdefghijk')).toEqual({ paths: ['src/auth', 'src/b.ts'], reason: 'Refactor sign-in token=[redacted]' });
  });

  it('finds the peer by id or name and never the session itself', () => {
    expect(resolvePeer(snap(), 's-b')).toMatchObject({ name: 'Docs work' });
    expect(resolvePeer(snap(), 'docs WORK')).toMatchObject({ sessionId: 's-b' });
    expect(resolvePeer(snap(), 'Auth work')).toEqual({ error: 'A note is for another session, not this one.' });
    expect(resolvePeer(snap(), 'Nobody')).toEqual({ error: 'No live peer is called Nobody. Call list_peers for the names.' });
    expect(resolvePeer(snap({ peers: [peer(), peer({ sessionId: 's-c' })] }), 'Docs work')).toMatchObject({ error: expect.stringContaining('Two peers') });
  });

  it('redacts secrets in notes and says who it is from when delivered', () => {
    expect(noteText('  Use ghp_' + 'a'.repeat(36) + ' please  ')).toBe('Use [redacted] please');
    expect(deliveredMessage('Auth work', 'Hi')).toBe('A note from the session "Auth work", which works in the same repository. The user read it and delivered it to you:\n\nHi');
  });

  it('reads git log records into commits with their files', () => {
    const out = '\x1eabcdef1234567890\x1f2026-01-03T10:00:00+01:00\x1fFix login\n\nsrc/auth/login.ts\nREADME.md\n\x1e1234\x1f2026-01-02T10:00:00+01:00\x1fEmpty\n';
    expect(parseLog(out)).toEqual([
      { kind: 'commit', id: 'abcdef123456', title: 'Fix login', at: '2026-01-03T10:00:00+01:00', files: ['src/auth/login.ts', 'README.md'] },
      { kind: 'commit', id: '1234', title: 'Empty', at: '2026-01-02T10:00:00+01:00', files: [] },
    ]);
  });
});

describe('CO-16 timeline', () => {
  const base = { sessionId: 's-a', ts: '2026-01-01T00:00:00Z' };
  it('shows claims, notes with their outcome, and delivered notes with their sender', () => {
    const events: SessionEvent[] = [
      { ...base, seq: 1, type: 'crosstalk.claim', paths: ['src/**'], reason: 'Working in src' },
      { ...base, seq: 2, type: 'crosstalk.note', noteId: 'n1', toSessionId: 's-b', toName: 'Docs work', text: 'Hi' },
      { ...base, seq: 3, type: 'crosstalk.note_resolved', noteId: 'n1', outcome: 'delivered', text: 'Hi there', edited: true },
      { ...base, seq: 4, type: 'user.message', content: [{ type: 'text', text: 'note' }], queued: false, origin: 'crosstalk', noteFrom: { sessionId: 's-b', name: 'Docs work' } },
    ];
    expect(projectSession(events).items).toEqual([
      { kind: 'crosstalk-claim', key: 'claim:1', paths: ['src/**'], reason: 'Working in src' },
      { kind: 'crosstalk-note', key: 'note:n1', noteId: 'n1', toSessionId: 's-b', toName: 'Docs work', text: 'Hi', outcome: 'delivered', deliveredText: 'Hi there', edited: true },
      { kind: 'user', key: 'user:4', content: [{ type: 'text', text: 'note' }], noteFrom: { sessionId: 's-b', name: 'Docs work' } },
    ]);
  });
});

describe('CO-16 fake agent', () => {
  it('parses mcptool steps and the crosstalk scenarios', () => {
    expect(parseScript('mcptool ade-crosstalk claim {"paths":["a b/c"],"reason":"x"}')).toEqual([{ op: 'mcptool', server: 'ade-crosstalk', tool: 'claim', args: { paths: ['a b/c'], reason: 'x' } }]);
    expect(parseScript('mcptool ade-crosstalk list_peers')).toEqual([{ op: 'mcptool', server: 'ade-crosstalk', tool: 'list_peers', args: {} }]);
    expect(parseScript('mcptool ade-crosstalk claim {broken')).toEqual([]);
    expect(parseScript('scenario crosstalk-peers')[0]).toMatchObject({ op: 'mcptool', tool: 'list_peers' });
  });
});

import { APP_VERSION } from '@ade/contracts';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  CLAIM_NOTE,
  CROSSTALK_LIMITS,
  CROSSTALK_SERVER,
  CrosstalkToolInputs,
  redactSecrets,
  type CrosstalkClaim,
  type CrosstalkFile,
  type CrosstalkPeer,
  type MarkFill,
  type MarkShape,
  type SessionState,
} from '@ade/contracts';
import { fencePath, globToRegExp } from '@ade/session-core';
import { LoopbackMcp, type LoopbackSpec } from './loopback-mcp.ts';

// ------------------------------------------------------------------------------------------- snapshot

/** One peer as the host knows it: metadata only. Built by `CrosstalkService.snapshot`. */
export interface PeerFacts {
  sessionId: string;
  name: string;
  mark: { shape: MarkShape; fill: MarkFill };
  agent: string;
  state: SessionState;
  fence: string[];
  planEntry: string | null;
  /** Files changed against the peer's base, as of its newest checkpoint. */
  files: CrosstalkFile[];
  claims: CrosstalkClaim[];
}

/** A landing or a checkout commit since the asking session's base. */
export interface LandedFact {
  kind: 'landing' | 'commit';
  id: string;
  /** The landed session's name, or the commit's subject. */
  title: string;
  at: string;
  files: string[];
}

/** Everything a tool answers from, for one asking session. Pure input: the tools never reach outside it. */
export interface CrosstalkSnapshot {
  self: { sessionId: string; name: string; files: string[] };
  /** The other live sessions of the same workspace (ended ones are never here). */
  peers: PeerFacts[];
  landed: LandedFact[];
  caseInsensitive: boolean;
}

// ------------------------------------------------------------------------------------------- pure tools

const ONE_LINE = /[\r\n\t]+/g;
/** Agent-written metadata (a plan entry, a claim's reason, a subject) as one short, redacted line. */
export const metaLine = (text: string, max: number) => {
  const line = redactSecrets(text).replace(ONE_LINE, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

const samePath = (a: string, b: string, ci: boolean) => (ci ? fencePath(a).toLowerCase() === fencePath(b).toLowerCase() : fencePath(a) === fencePath(b));
const matching = (path: string, globs: readonly string[], ci: boolean) => globs.filter((g) => globToRegExp(g, ci).test(fencePath(path)));

/** `list_peers`: the other live sessions with what they are doing, never what they were told or wrote. */
export function listPeers(snap: CrosstalkSnapshot): { peers: CrosstalkPeer[]; note: string } {
  const peers = snap.peers.slice(0, CROSSTALK_LIMITS.peers).map<CrosstalkPeer>((p) => ({
    sessionId: p.sessionId,
    name: p.name,
    mark: p.mark,
    agent: p.agent,
    state: p.state,
    fence: [...p.fence],
    planEntry: p.planEntry,
    files: p.files.slice(0, CROSSTALK_LIMITS.files),
    moreFiles: Math.max(0, p.files.length - CROSSTALK_LIMITS.files),
    claims: p.claims.slice(-CROSSTALK_LIMITS.claims),
  }));
  const note = peers.length
    ? `Metadata only. A fence and a claim are each a claim, not a lock: nothing stops a peer from changing a path. Leave a note with leave_note; the user decides whether it is delivered.`
    : 'No other live session works in this workspace.';
  return { peers, note };
}

export interface WhoChangesEntry {
  sessionId: string;
  name: string;
  changed: CrosstalkFile | null;
  /** The peer's fence patterns that cover the path. */
  fencedBy: string[];
  /** The peer's claims that cover the path. */
  claimedBy: CrosstalkClaim[];
}

/** `who_changes(path)`: the peers that changed the path, fenced it or claimed it. */
export function whoChanges(snap: CrosstalkSnapshot, rawPath: string): { path: string; peers: WhoChangesEntry[]; note: string } {
  const path = fencePath(rawPath.trim());
  const ci = snap.caseInsensitive;
  const peers: WhoChangesEntry[] = [];
  for (const p of snap.peers) {
    const changed = p.files.find((f) => samePath(f.path, path, ci)) ?? null;
    const fencedBy = matching(path, p.fence, ci);
    const claimedBy = p.claims.filter((c) => matching(path, c.paths, ci).length > 0);
    if (changed || fencedBy.length || claimedBy.length) peers.push({ sessionId: p.sessionId, name: p.name, changed, fencedBy, claimedBy });
  }
  return { path, peers, note: peers.length ? 'Fences and claims are each a claim, not a lock.' : 'No live peer changed, fenced or claimed this path.' };
}

/** `landed_since_my_base`: landings and checkout commits since this session's base that touch files it changed. */
export function landedSinceMyBase(snap: CrosstalkSnapshot): { myFiles: number; landed: LandedFact[]; note: string } {
  const ci = snap.caseInsensitive;
  const key = (p: string) => (ci ? fencePath(p).toLowerCase() : fencePath(p));
  const mine = new Set(snap.self.files.map(key));
  const landed = snap.landed
    .map((l) => ({ ...l, files: l.files.filter((f) => mine.has(key(f))) }))
    .filter((l) => l.files.length > 0)
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, CROSSTALK_LIMITS.landed);
  const note = !mine.size
    ? 'This session has not changed any file yet.'
    : landed.length
      ? 'These touch files you changed. Landing yours may conflict; the user decides.'
      : 'Nothing landed or committed since your base touches the files you changed.';
  return { myFiles: mine.size, landed, note };
}

/** `claim(paths, reason)`: the paths as Git writes them, without repeats, and the reason as one redacted line. */
export function claimFrom(paths: readonly string[], reason: string): { paths: string[]; reason: string } {
  const clean = paths.map((p) => fencePath(p.trim())).filter((p, i, all) => p && all.indexOf(p) === i);
  return { paths: clean.slice(0, CROSSTALK_LIMITS.claimPaths), reason: metaLine(reason, CROSSTALK_LIMITS.reason) };
}

/** The peer a note is for: its session id, else its name (case ignored). Only live peers of the snapshot. */
export function resolvePeer(snap: CrosstalkSnapshot, to: string): PeerFacts | { error: string } {
  const want = to.trim();
  if (want === snap.self.sessionId || want.toLocaleLowerCase() === snap.self.name.toLocaleLowerCase()) return { error: 'A note is for another session, not this one.' };
  const byId = snap.peers.find((p) => p.sessionId === want);
  if (byId) return byId;
  const byName = snap.peers.filter((p) => p.name.toLocaleLowerCase() === want.toLocaleLowerCase());
  if (byName.length === 1) return byName[0]!;
  if (byName.length > 1) return { error: `Two peers are called ${want}. Use the session id from list_peers.` };
  return { error: `No live peer is called ${want}. Call list_peers for the names.` };
}

/** A note's text as the user sees it and as it may be delivered: secrets redacted, trimmed and capped. */
export function noteText(text: string): string {
  const clean = redactSecrets(text).trim();
  return clean.length > CROSSTALK_LIMITS.note ? `${clean.slice(0, CROSSTALK_LIMITS.note - 1)}…` : clean;
}

/** What the target's agent receives when the user delivers a note. */
export function deliveredMessage(fromName: string, text: string): string {
  return `A note from the session "${fromName}", which works in the same repository. The user read it and delivered it to you:\n\n${text}`;
}

// ------------------------------------------------------------------------------------------- server

/** What the server needs from the host. `CrosstalkService` implements it; tests use a fake. */
export interface CrosstalkPort {
  snapshot(sessionId: string): Promise<CrosstalkSnapshot>;
  /** Records the claim (a `crosstalk.claim` event and an audit row). */
  claim(sessionId: string, claim: { paths: string[]; reason: string }): void;
  /** Records the note for the user to deliver or drop. Nothing reaches the peer here. */
  leaveNote(sessionId: string, to: PeerFacts, text: string): void;
  /** False once the session has ended: its token is refused. */
  allowed(sessionId: string): boolean;
}

const json = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] });
const refused = (text: string) => ({ isError: true, content: [{ type: 'text' as const, text }] });

/**
 * CO-16: ADE's crosstalk MCP server. Every tool answers for the session its bearer token names (`LoopbackMcp`);
 * no argument can name the asking session, so one session's token cannot act as another.
 */
export class CrosstalkMcp {
  private readonly http: LoopbackMcp;

  constructor(private readonly port: CrosstalkPort) {
    this.http = new LoopbackMcp(CROSSTALK_SERVER, (sessionId) => this.build(sessionId), (sessionId) => port.allowed(sessionId));
  }

  specFor(sessionId: string): Promise<LoopbackSpec> {
    return this.http.specFor(sessionId);
  }

  revoke(sessionId: string): void {
    this.http.revoke(sessionId);
  }

  address() {
    return this.http.address();
  }

  /** The tools for one session. Exported through the class for tests that call them without HTTP. */
  build(sessionId: string): McpServer {
    const server = new McpServer({ name: CROSSTALK_SERVER, version: APP_VERSION });
    const port = this.port;
    server.registerTool(
      'list_peers',
      {
        description:
          'List the other live sessions in this repository: name, mark, agent, state, fence, the plan entry in progress, changed files with line counts and claims. Metadata only: never their prompts, messages or diffs.',
      },
      async () => json(listPeers(await port.snapshot(sessionId))),
    );
    server.registerTool(
      'who_changes',
      { description: 'Which live peers changed, fenced or claimed a path.', inputSchema: CrosstalkToolInputs.whoChanges },
      async ({ path }) => json(whoChanges(await port.snapshot(sessionId), path)),
    );
    server.registerTool(
      'landed_since_my_base',
      { description: "Landings and commits in the user's checkout since this session's base that touch files this session changed." },
      async () => json(landedSinceMyBase(await port.snapshot(sessionId))),
    );
    server.registerTool(
      'claim',
      {
        description: `Stake a soft claim on paths so peers see it in list_peers. ${CLAIM_NOTE} It stops nobody; it only tells.`,
        inputSchema: CrosstalkToolInputs.claim,
      },
      async ({ paths, reason }) => {
        const claim = claimFrom(paths, reason);
        if (!claim.paths.length) return refused('Name at least one path.');
        port.claim(sessionId, claim);
        return json({ claimed: claim.paths, reason: claim.reason, note: `${CLAIM_NOTE} Peers see it in list_peers.` });
      },
    );
    server.registerTool(
      'leave_note',
      {
        description:
          'Leave a note for a peer (by name or session id from list_peers). The note goes to the user, not to the peer: it reaches the peer only if the user delivers it, perhaps edited.',
        inputSchema: CrosstalkToolInputs.leaveNote,
      },
      async ({ to, text }) => {
        const snap = await port.snapshot(sessionId);
        const peer = resolvePeer(snap, to);
        if ('error' in peer) return refused(peer.error);
        const clean = noteText(text);
        if (!clean) return refused('The note is empty.');
        port.leaveNote(sessionId, peer, clean);
        return json({ to: peer.name, status: 'waiting for the user', note: `Nothing was sent to ${peer.name}. The user reads the note and decides whether to deliver it.` });
      },
    );
    return server;
  }

  dispose(): Promise<void> {
    return this.http.dispose();
  }
}

import { homedir } from 'node:os';
import { redactSecrets, type AuditEntry, type SessionSearchResult } from '@ade/contracts';
import type { Repositories } from './repositories.ts';
import { baseSessionName, givenTitle } from '@ade/session-core';

type Row = { session_id: string; ts: string; type: string; payload_json: string };

const textOf = (type: string, p: Record<string, unknown>): { kind: SessionSearchResult['matches'][number]['kind']; text: string } | null => {
  if (type === 'agent.message') return { kind: 'agent', text: String(p.text ?? '') };
  if (type === 'user.message') return { kind: 'you', text: ((p.content as { text?: string }[] | undefined) ?? []).map((b) => b.text ?? '').join(' ') };
  if (type === 'tool.call') return { kind: 'tool', text: String(p.title ?? '') };
  if (type === 'notice') return { kind: 'notice', text: String(p.text ?? '') };
  return null;
};

/** A window of text around the first match, on one line. Pure. */
export function snippet(text: string, query: string, width = 160): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const at = flat.toLowerCase().indexOf(query.toLowerCase());
  if (at === -1) return flat.slice(0, width);
  const start = Math.max(0, at - Math.floor((width - query.length) / 2));
  return `${start > 0 ? '…' : ''}${flat.slice(start, start + width)}${start + width < flat.length ? '…' : ''}`;
}

/**
 * HI-06: full-text search over what was said and done in sessions (your prompts, agent messages, tool calls and
 * notices). SQLite narrows the rows; the exact match is checked on the decoded text.
 */
export function searchSessions(repos: Repositories, query: string, workspaceId?: string): SessionSearchResult[] {
  const like = searchPattern(query);
  const bySession = new Map<string, SessionSearchResult>();
  const q = query.toLowerCase();
  // PL-11: a session is also found by its name, and by the title it had before it was renamed. Those come first.
  for (const s of workspaceId ? repos.sessions.list(workspaceId) : []) {
    if (bySession.size >= SEARCH_SESSIONS) break;
    if (![baseSessionName(s), givenTitle(s), s.title].some((name) => name.toLowerCase().includes(q))) continue;
    bySession.set(s.id, { sessionId: s.id, title: givenTitle(s), agentId: s.agentId, state: s.state, matches: [] });
  }
  // SQLite only narrows: the pattern also matches JSON keys and values that are not the text ("kind":"read"), so the
  // rows are read page by page, newest first, until 50 sessions matched, never cut at a fixed number of candidate
  // rows. Pages follow the row id (events are appended as they happen), so a long history costs no OFFSET rescans.
  let before: number | null = null;
  while (bySession.size < SEARCH_SESSIONS) {
    const rows: (Row & { rid: number })[] = repos.db.all<Row & { rid: number }>(
      `SELECT e.rowid AS rid, e.session_id, e.ts, e.type, e.payload_json FROM events e JOIN sessions s ON s.id = e.session_id
       WHERE e.type IN ('user.message', 'agent.message', 'tool.call', 'notice') AND e.payload_json LIKE ? ESCAPE '\\'
       ${workspaceId ? 'AND s.workspace_id = ?' : ''} ${before === null ? '' : 'AND e.rowid < ?'} ORDER BY e.rowid DESC LIMIT ?`,
      like,
      ...(workspaceId ? [workspaceId] : []),
      ...(before === null ? [] : [before]),
      SEARCH_PAGE,
    );
    for (const r of rows) {
      const found = textOf(r.type, JSON.parse(r.payload_json) as Record<string, unknown>);
      if (!found || !found.text.toLowerCase().includes(q)) continue;
      let entry = bySession.get(r.session_id);
      if (!entry) {
        const s = repos.sessions.get(r.session_id);
        if (!s) continue;
        if (bySession.size >= SEARCH_SESSIONS) continue;
        entry = { sessionId: s.id, title: givenTitle(s), agentId: s.agentId, state: s.state, matches: [] };
        bySession.set(s.id, entry);
      }
      if (entry.matches.length < 5) entry.matches.push({ kind: found.kind, snippet: snippet(found.text, query), at: r.ts });
    }
    if (rows.length < SEARCH_PAGE) break;
    before = Number(rows[rows.length - 1]!.rid);
  }
  return [...bySession.values()];
}

const SEARCH_SESSIONS = 50;
const SEARCH_PAGE = 500;

/**
 * The LIKE pattern that narrows the rows for `query`. Pure. Rows hold the event as JSON, so the query is narrowed in
 * its JSON form: a quote, a backslash (a Windows path) or a tab is stored escaped and would otherwise never match.
 * SQLite's LIKE ignores case for ASCII letters only, so every other character matches any one character (`_`); the
 * exact, case-insensitive match is checked on the decoded text.
 */
export function searchPattern(query: string): string {
  const escaped = JSON.stringify(query)
    .slice(1, -1)
    .replace(/[\\%_]/g, (c) => `\\${c}`);
  return `%${[...escaped].map((c) => (c.charCodeAt(0) > 0x7f ? '_' : c)).join('')}%`;
}

/**
 * HI-07: the audit log as JSON. Local paths become placeholders (the home folder, ADE's data folder, the
 * repository and each worktree) and anything that looks like a secret becomes [redacted].
 */
export function exportAudit(entries: AuditEntry[], paths: { workspace: string; userData: string; worktrees: string[]; home?: string }): string {
  const pairs: [string, string][] = [
    ...paths.worktrees.map((w) => [w, '<worktree>'] as [string, string]),
    [paths.workspace, '<repository>'],
    [paths.userData, '<ade-data>'],
    [paths.home ?? homedir(), '<home>'],
  ];
  // Longest first, and both slash styles, so nested paths and JSON-escaped Windows paths are caught.
  const variants = pairs
    .flatMap(([p, label]) => [p, p.replace(/\\/g, '/'), p.replace(/\//g, '\\')].map((v) => [v, label] as [string, string]))
    .filter(([p]) => p.length > 2)
    .sort((a, b) => b[0].length - a[0].length);
  // A Windows path (drive letter or UNC) names the same folder in any letter case (`c:\users\me` is `C:\Users\Me`), and
  // agents and tools often write it so; POSIX paths keep their case.
  const patterns = variants.map(([p, label]) => [new RegExp(p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), /^([A-Za-z]:|\\\\|\/\/)/.test(p) ? 'giu' : 'gu'), label] as const);
  const clean = (value: unknown): unknown => {
    if (typeof value === 'string') {
      let out = value;
      for (const [p, label] of patterns) out = out.replace(p, () => label);
      return redactSecrets(out);
    }
    if (Array.isArray(value)) return value.map(clean);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clean(v)]));
    return value;
  };
  return JSON.stringify({ exportedAt: new Date().toISOString(), format: 'ade-audit-1', entries: entries.map((e) => clean(e)) }, null, 2);
}

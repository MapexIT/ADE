import { realpathSync } from 'node:fs';
import {
  RpcError,
  SENSITIVE_LIMITS,
  SensitiveSettings,
  type SensitiveCategory,
  type SensitiveFinding,
  type SensitiveLookupPreview,
  type SensitiveLookupResult,
  type SensitiveView,
  type Session,
  type TraceFile,
} from '@ade/contracts';
import { blobContent, blobSizes, changedEntries, fileAt, looksBinary, presentInCommit, snapshot, tracksFileMode, treePaths, type RawChange } from '@ade/git';
import {
  candidateHosts,
  countedFindings,
  dependencyKey,
  detectSensitive,
  finishFindings,
  inFence,
  lockfileEcosystem,
  manifestEcosystem,
  parseManifest,
  seenIdsFrom,
  sensitiveFacts,
  type DetectorContext,
  type IdentifiedFinding,
  type SensitiveFile,
} from '@ade/session-core';
import type { Repositories } from './repositories.ts';
import { runArgv, type ResolveCommand } from './run-command.ts';

const LOOKUP_TIMEOUT_MS = 20_000;
const CACHE_SIZE = 50;
const AUDIT_LIST = 20;

export interface SensitiveDeps {
  repos: Repositories;
  /** RV-17: line origins of several files from one checkpoint chain. */
  trace(sessionId: string, paths: readonly string[]): Promise<Map<string, TraceFile>>;
  /** `SessionService.record`: stores and publishes an event. */
  record(sessionId: string, event: { type: 'sensitive.seen'; ids: string[] }): unknown;
  resolveCommand: ResolveCommand;
  /** True on Windows: expected-path patterns ignore case there, as fences do. */
  caseInsensitive: boolean;
}

interface Detected {
  found: IdentifiedFinding[];
  notes: string[];
}

type LiveSession = Session & { worktreePath: string; baseCommit: string };

const STATUS: Record<string, SensitiveFile['status']> = { A: 'added', D: 'deleted', R: 'renamed', C: 'added', T: 'typechange' };

/**
 * RV-18: sensitive changes in a session's diff, computed on demand from Git and the event log with no model call.
 * Detection is cached per worktree snapshot (the base commit and the `git diff --raw` of every changed file), the
 * base commit's manifests per commit; mentions, routes and seen state are applied on every request. Nothing is
 * stored but the ids the user marks as seen (`sensitive.seen`); secret values never leave the detectors.
 */
export class SensitiveService {
  private readonly detected = new Map<string, Detected>();
  private readonly baseUse = new Map<string, { used: Map<string, string[]>; cut: boolean; lockfiles: string[] }>();

  constructor(private readonly deps: SensitiveDeps) {}

  settings(workspaceId: string): SensitiveSettings {
    if (!this.deps.repos.workspaces.get(workspaceId)) throw new RpcError('not_found', 'No such workspace.');
    const parsed = SensitiveSettings.safeParse(this.deps.repos.settings.raw(settingsKey(workspaceId)) ?? {});
    return parsed.success ? parsed.data : SensitiveSettings.parse({});
  }

  saveSettings(workspaceId: string, settings: SensitiveSettings): SensitiveSettings {
    this.settings(workspaceId);
    const clean = SensitiveSettings.parse({ ...settings, off: [...new Set(settings.off)], expected: [...new Set(settings.expected.map((g) => g.trim()))] });
    this.deps.repos.settings.set(settingsKey(workspaceId), clean);
    this.deps.repos.audit.append({ workspaceId, sessionId: null, actor: 'user', action: 'sensitive.settings', detail: { ...clean } });
    return clean;
  }

  async list(sessionId: string): Promise<SensitiveView> {
    const session = this.requireWorktree(sessionId);
    const settings = this.settings(session.workspaceId);
    const cwd = session.worktreePath;
    const current = await snapshot(cwd, null, 'ADE sensitive', session.inPlace);
    const entries = await changedEntries(cwd, session.baseCommit, current);
    const off = new Set<SensitiveCategory>(settings.off);
    const key = [session.baseCommit, [...off].sort().join(','), entries.map((e) => `${e.path}:${e.oldPath ?? ''}:${e.oldMode}:${e.newMode}:${e.oldSha}:${e.newSha}`).join('|')].join('\n');
    let det = this.detected.get(key);
    if (!det) {
      det = await this.detect(session, entries, off);
      this.detected.set(key, det);
      if (this.detected.size > CACHE_SIZE) this.detected.delete(this.detected.keys().next().value!);
    }
    const events = this.deps.repos.events.list(sessionId);
    const traced = await this.deps
      .trace(
        sessionId,
        det.found.filter((f) => f.line !== null || f.oldLine != null).map((f) => f.path),
      )
      .catch(() => new Map<string, TraceFile>());
    const ci = this.deps.caseInsensitive;
    const findings = finishFindings(det.found, {
      facts: sensitiveFacts(events, roots(cwd)),
      origin: (f) => {
        const lines = traced.get(f.path)?.lines;
        if (!lines) return null;
        const hit = f.line !== null ? lines.find((l) => l.side === 'new' && l.line === f.line) : f.oldLine != null ? lines.find((l) => l.side === 'old' && l.line === f.oldLine) : undefined;
        return hit ? { turnIndex: hit.turnIndex, kind: hit.kind } : null;
      },
      seen: seenIdsFrom(events.filter((e) => e.type === 'sensitive.seen')),
      expected: (path) => settings.expected.length > 0 && inFence(path, settings.expected, ci),
    });
    return { findings, counted: countedFindings(findings), snapshot: current, notes: det.notes };
  }

  /** Marks findings as seen as they are now. Ids that are not current findings are ignored. */
  async seen(sessionId: string, ids: string[]): Promise<SensitiveView> {
    const before = await this.list(sessionId);
    const current = new Set(before.findings.map((f) => f.id));
    const fresh = [...new Set(ids)].filter((id) => current.has(id) && before.findings.find((f) => f.id === id)?.seen !== 'yes');
    if (!fresh.length) return before;
    this.deps.record(sessionId, { type: 'sensitive.seen', ids: fresh.slice(0, SENSITIVE_LIMITS.seenIds) });
    return this.list(sessionId);
  }

  /** RV-18: unseen, counted findings in the files being landed, one line each, for the land audit entry. */
  async landWarnings(sessionId: string, files: readonly string[]): Promise<string[]> {
    const view = await this.list(sessionId);
    const landing = new Set(files);
    return view.findings
      .filter((f) => f.seen !== 'yes' && !f.expected && landing.has(f.path))
      .slice(0, AUDIT_LIST)
      .map((f) => `${auditTitle(f)} (${f.path}${f.line ? `:${f.line}` : ''})`);
  }

  lookupPreview(sessionId: string, name: string): SensitiveLookupPreview {
    const session = this.deps.repos.sessions.require(sessionId);
    return { command: lookupCommand(name), enabled: this.settings(session.workspaceId).registryLookup };
  }

  /**
   * The one action of RV-18 that reaches the network, and only when the user presses it with the setting on:
   * `npm view <name> time.created versions --json` as an argument array, in the session's worktree.
   */
  async lookup(sessionId: string, name: string): Promise<SensitiveLookupResult> {
    const session = this.requireWorktree(sessionId);
    if (!this.settings(session.workspaceId).registryLookup) throw new RpcError('lookup_off', 'Switch on "Look up in the registry" in Settings first.');
    const command = lookupCommand(name);
    this.deps.repos.audit.append({ workspaceId: session.workspaceId, sessionId, actor: 'user', action: 'sensitive.lookup', detail: { name, command } });
    const res = await runArgv(command, { cwd: session.worktreePath, resolve: this.deps.resolveCommand, signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS) });
    if (!res) return { command, created: null, versions: null, error: 'npm was not found on this computer.' };
    return { command, ...parseLookup(res.output, res.code) };
  }

  private requireWorktree(sessionId: string): LiveSession {
    const s = this.deps.repos.sessions.require(sessionId);
    if (!s.worktreePath || !s.baseCommit) throw new RpcError('no_worktree', 'This session has no worktree.');
    if (s.state === 'landed' || s.state === 'discarded') throw new RpcError('session_ended', 'This session has ended.');
    return s as LiveSession;
  }

  private async detect(session: LiveSession, all: RawChange[], off: ReadonlySet<SensitiveCategory>): Promise<Detected> {
    const cwd = session.worktreePath;
    const entries = all.slice(0, SENSITIVE_LIMITS.files);
    const notes: string[] = [];
    if (all.length > entries.length) notes.push(`Only the first ${SENSITIVE_LIMITS.files.toLocaleString('en-GB')} changed files were checked.`);
    const sizes = await blobSizes(cwd, entries.flatMap((e) => [e.oldSha, e.newSha]));
    const files: SensitiveFile[] = [];
    for (const e of entries) files.push(await this.readFile(cwd, e, sizes));
    const base = await this.baseUsage(cwd, session.baseCommit);
    const hosts = off.has('web') ? [] : candidateHosts(files);
    const fileModeTracked = await tracksFileMode(cwd).catch(() => false);
    if (!fileModeTracked && !off.has('files')) notes.push('Executable bits are not checked: Git does not track them in this repository (core.filemode is false).');
    if (base.cut && !off.has('dependencies')) notes.push(`This repository has more than ${SENSITIVE_LIMITS.manifests} manifests; "already used" looked in the first ${SENSITIVE_LIMITS.manifests} only.`);
    const added = files.filter((f) => f.status !== 'deleted' && lockfileEcosystem(f.path)).map((f) => f.path);
    const ctx: DetectorContext = {
      files,
      usedInBase: base.used,
      usedCut: base.cut,
      hostsInBase: await presentInCommit(cwd, session.baseCommit, hosts).catch(() => new Set(hosts)),
      lockfiles: [...new Set([...base.lockfiles, ...added])],
      fileModeTracked,
    };
    return { found: detectSensitive(ctx, off), notes };
  }

  private async readFile(cwd: string, e: RawChange, sizes: ReadonlyMap<string, number>): Promise<SensitiveFile> {
    const size = sizes.get(e.newSha) ?? null;
    const status = STATUS[e.status] ?? 'modified';
    const lock = !!lockfileEcosystem(e.path);
    const read = async (sha: string, mode: string, bytes: number | null) => {
      // Submodule pointers have no blob; lockfiles and big files are never read.
      if (mode === '160000' || mode === '000000' || lock || (bytes !== null && bytes > SENSITIVE_LIMITS.bigFile)) return { text: null, binary: false };
      const buf = await blobContent(cwd, sha);
      if (!buf) return { text: null, binary: false };
      if (looksBinary(buf)) return { text: null, binary: true };
      return { text: buf.toString('utf8'), binary: false };
    };
    const [before, after] = await Promise.all([read(e.oldSha, e.oldMode, sizes.get(e.oldSha) ?? null), read(e.newSha, e.newMode, size)]);
    return {
      path: e.path,
      oldPath: e.oldPath,
      status,
      oldMode: e.oldMode,
      newMode: e.newMode,
      oldSha: e.oldSha,
      newSha: e.newSha,
      oldText: before.text,
      newText: after.text,
      binary: after.binary || (status === 'deleted' && before.binary),
      size: status === 'deleted' ? null : size,
    };
  }

  /** Which dependencies the base commit's manifests already use (at most 200 manifests), and its lockfiles. */
  private async baseUsage(cwd: string, commit: string) {
    const hit = this.baseUse.get(commit);
    if (hit) return hit;
    const paths = await treePaths(cwd, commit);
    const manifests = paths.filter((p) => manifestEcosystem(p));
    const used = new Map<string, string[]>();
    for (const path of manifests.slice(0, SENSITIVE_LIMITS.manifests)) {
      const buf = await fileAt(cwd, commit, path);
      if (!buf || buf.length > SENSITIVE_LIMITS.bigFile) continue;
      const parsed = parseManifest(path, buf.toString('utf8'));
      if (!parsed.ok) continue;
      const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
      for (const dep of parsed.manifest.deps.values()) {
        const key = dependencyKey(parsed.manifest.ecosystem, dep.name);
        used.set(key, [...(used.get(key) ?? []), dir]);
      }
    }
    const out = { used, cut: manifests.length > SENSITIVE_LIMITS.manifests, lockfiles: paths.filter((p) => lockfileEcosystem(p)) };
    this.baseUse.set(commit, out);
    if (this.baseUse.size > CACHE_SIZE) this.baseUse.delete(this.baseUse.keys().next().value!);
    return out;
  }
}

export const settingsKey = (workspaceId: string) => `sensitive.${workspaceId}`;

export const lookupCommand = (name: string) => ['npm', 'view', name, 'time.created', 'versions', '--json'];

/** The worktree path and its real path, so reported edits under either name map to repository paths. */
function roots(cwd: string): string[] {
  try {
    const real = realpathSync.native(cwd);
    return real === cwd ? [cwd] : [cwd, real];
  } catch {
    return [cwd];
  }
}

/** A finding's title for the audit log: a secret's masked characters are left out there too. */
function auditTitle(f: Pick<SensitiveFinding, 'category' | 'title'>): string {
  return f.category === 'secrets' ? f.title.replace(/\s*\([^)]*…\)/, '') : f.title;
}

/** `npm view --json` output as a first-published date and a version count, or the registry's error in words. */
export function parseLookup(output: string, code: number | null): Omit<SensitiveLookupResult, 'command'> {
  const start = output.indexOf('{');
  const end = output.lastIndexOf('}');
  let json: Record<string, unknown> | null = null;
  if (start !== -1 && end > start) {
    try {
      json = JSON.parse(output.slice(start, end + 1)) as Record<string, unknown>;
    } catch {
      json = null;
    }
  }
  const err = json?.error as { summary?: unknown; code?: unknown } | undefined;
  if (err || !json || code !== 0) {
    const summary = typeof err?.summary === 'string' ? err.summary : code === null ? 'The look-up did not finish within 20 seconds.' : 'npm did not return an answer.';
    return { created: null, versions: null, error: summary.slice(0, 400) };
  }
  const created = typeof json['time.created'] === 'string' ? (json['time.created'] as string) : null;
  const v = json.versions;
  const versions = Array.isArray(v) ? v.length : typeof v === 'string' ? 1 : null;
  return { created, versions, error: null };
}

import { randomUUID } from 'node:crypto';
import { homedir, hostname, userInfo } from 'node:os';
import { isAbsolute, relative } from 'node:path';
import {
  CONTENT_NAMED_KINDS,
  exportItemName,
  LESSON_LIMITS,
  parseExport,
  redactSecrets,
  RpcError,
  serialiseExport,
  ShareKind,
  type AuditEntry,
  ExportItem,
  SHARE_KIND_LABELS,
  type ExportItemOf,
  type ImportDecision,
  type ImportPreview,
  type ImportResult,
  type Lesson,
  type PermissionRule,
  type PromptBox,
  type RunConfig,
  type SavedCommand,
  type Skill,
  type SkillOwner,
  type WorkflowSummary,
  WorkflowFileName,
} from '@ade/contracts';
import { Workflow } from '@ade/workflow-engine';
import { parse } from 'yaml';
import { lessonsKey } from './lessons.ts';
import type { ParsedSkill, SkillFile } from './skills.ts';
import { rulesKey } from './workspace-rules.ts';

/** What the exporters and importers need from the host. Plain functions, so tests can drive them directly. */
export interface SharingDeps {
  settings: { get<T>(key: string, fallback: T): T; set(key: string, value: unknown): void };
  runs: { configs(workspaceId: string): RunConfig[]; saveUser(c: Omit<RunConfig, 'id' | 'source'> & { id?: string }): RunConfig };
  workspaceRoot(workspaceId: string): string;
  listWorkflows(root: string): Promise<WorkflowSummary[]>;
  loadWorkflowSource(root: string, id: string): Promise<string | null>;
  /** Writes `.ade/workflows/<file>`; never starts a run. */
  saveWorkflow(workspaceId: string, file: string, definition: unknown): Promise<unknown>;
  audit(entry: Omit<AuditEntry, 'id' | 'ts'>): void;
  /** The skill library (SK-02); repository skills live under the workspace root. */
  skills: {
    list(repoRoot: string | null): Promise<Skill[]>;
    exportable(skill: Skill): Promise<{ parsed: ParsedSkill; files: SkillFile[] }>;
    writeImported(
      repoRoot: string | null,
      input: { location: 'repository' | 'personal'; name: string; description: string; body: string; owner: SkillOwner; files: SkillFile[]; replace: string | null },
    ): Promise<void>;
  };
  /** Who is exporting: the OS user name and the machine name. Stamped on skills that have no owner yet. */
  owner(): SkillOwner;
  /** Folders replaced by placeholders in exported text (ADE's data folder, the home folder). */
  userData: string;
  home?: string;
  now?: () => Date;
}

interface Ctx {
  deps: SharingDeps;
  workspaceId: string;
  root: string;
}

/** One existing item an imported one can clash with; `ref` is what Replace overwrites (an id or a file). */
interface Existing {
  /** What the preview shows. */
  name: string;
  /** What clashes are compared by; the name unless the strategy says otherwise. */
  key?: string;
  ref: string;
}

interface Change<K extends ShareKind> {
  item: ExportItemOf<K>;
  /** Null for a new item; the clashing item's ref for Replace. */
  replace: string | null;
}

/**
 * Strategy per kind (HI-15). Each knows how to collect its items for an export, list what exists for the conflict
 * check, rename an item for Keep both, and apply a batch of changes. The registry below does the rest once.
 */
interface ShareStrategy<K extends ShareKind> {
  kind: K;
  collect(ctx: Ctx, opts: CollectOpts): Promise<ExportItemOf<K>[]>;
  existing(ctx: Ctx): Promise<Existing[]>;
  rename(item: ExportItemOf<K>, name: string): ExportItemOf<K>;
  /** The name Keep both gives, when the kind's names have rules of their own; `importedName` otherwise. */
  keepBothName?(name: string, taken: string[]): string;
  /** A sentence when an item cannot be imported (checked in the preview, before anything changes). */
  problem?(item: ExportItemOf<K>): string | null;
  apply(ctx: Ctx, changes: Change<K>[]): Promise<void>;
}

interface CollectOpts {
  workflowIds?: string[];
  skillIds?: string[];
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

const workflows: ShareStrategy<'workflow'> = {
  kind: 'workflow',
  async collect(ctx, { workflowIds }) {
    const list = await ctx.deps.listWorkflows(ctx.root);
    const chosen = workflowIds ? list.filter((w) => workflowIds.includes(w.id)) : list.filter((w) => w.source === 'repository');
    const out: ExportItemOf<'workflow'>[] = [];
    for (const w of chosen) {
      const text = await ctx.deps.loadWorkflowSource(ctx.root, w.id);
      if (text === null) continue;
      let definition: unknown;
      try {
        definition = parse(text);
      } catch {
        continue;
      }
      if (!definition || typeof definition !== 'object' || Array.isArray(definition)) continue;
      const own = w.id.startsWith('repo:') ? w.id.slice('repo:'.length) : `${slug(w.id.replace(/^template:/, ''))}.yaml`;
      const file = WorkflowFileName.safeParse(own).success ? own : `${slug(w.name)}.yaml`;
      out.push({ kind: 'workflow', name: w.name, file, definition: definition as Record<string, unknown> });
    }
    return out;
  },
  async existing(ctx) {
    return (await ctx.deps.listWorkflows(ctx.root)).filter((w) => w.source === 'repository').map((w) => ({ name: w.name, ref: w.id.slice('repo:'.length) }));
  },
  rename: (item, name) => ({ ...item, name, file: `${slug(name)}.yaml`, definition: { ...item.definition, name } }),
  problem(item) {
    const parsed = Workflow.safeParse({ ...item.definition, name: item.name });
    if (parsed.success) return null;
    const issue = parsed.error.issues[0]!;
    return `It is not a valid workflow: ${issue.path.join('.') || 'workflow'}: ${issue.message}.`;
  },
  async apply(ctx, changes) {
    const taken = new Set((await ctx.deps.listWorkflows(ctx.root)).filter((w) => w.source === 'repository').map((w) => w.id.slice('repo:'.length).toLowerCase()));
    for (const { item, replace } of changes) {
      let file = replace;
      if (!file) {
        file = freeFile(item.file, taken);
        taken.add(file.toLowerCase());
      }
      await ctx.deps.saveWorkflow(ctx.workspaceId, file, { ...item.definition, name: item.name });
    }
  },
};

const runConfigs: ShareStrategy<'runConfig'> = {
  kind: 'runConfig',
  async collect(ctx) {
    // Detected configurations come back by themselves on the other machine; only the user's own ones travel.
    return ctx.deps.runs
      .configs(ctx.workspaceId)
      .filter((c) => c.source === 'user')
      .map((c) => ({ kind: 'runConfig', name: c.name, command: c.command, cwd: relativeDir(ctx.root, c.cwd) }));
  },
  async existing(ctx) {
    return ctx.deps.runs.configs(ctx.workspaceId).map((c) => ({ name: c.name, ref: c.id }));
  },
  rename: (item, name) => ({ ...item, name }),
  async apply(ctx, changes) {
    for (const { item, replace } of changes)
      ctx.deps.runs.saveUser({ ...(replace ? { id: replace } : {}), workspaceId: ctx.workspaceId, name: item.name, command: item.command, cwd: item.cwd });
  },
};

const commandsKey = (ws: string) => `commands.${ws}`;
const commands: ShareStrategy<'command'> = {
  kind: 'command',
  async collect(ctx) {
    return ctx.deps.settings.get<SavedCommand[]>(commandsKey(ctx.workspaceId), []).map((c) => ({ kind: 'command', name: c.name, command: c.command }));
  },
  async existing(ctx) {
    return ctx.deps.settings.get<SavedCommand[]>(commandsKey(ctx.workspaceId), []).map((c) => ({ name: c.name, ref: c.id }));
  },
  rename: (item, name) => ({ ...item, name: name.slice(0, 100) }),
  async apply(ctx, changes) {
    const list = [...ctx.deps.settings.get<SavedCommand[]>(commandsKey(ctx.workspaceId), [])];
    for (const { item, replace } of changes) {
      const at = replace ? list.findIndex((c) => c.id === replace) : -1;
      if (at >= 0) list[at] = { ...list[at]!, name: item.name, command: item.command };
      else list.push({ id: randomUUID(), name: item.name, command: item.command });
    }
    ctx.deps.settings.set(commandsKey(ctx.workspaceId), list);
  },
};

const lessons: ShareStrategy<'lesson'> = {
  kind: 'lesson',
  // Only the workspace's own: those for all workspaces are personal, and this file is one repository's setup.
  // The occasions (the user's own sentences) and the counters are personal bookkeeping and stay behind.
  async collect(ctx) {
    return ctx.deps.settings.get<Lesson[]>(lessonsKey(ctx.workspaceId), []).map((l) => ({ kind: 'lesson', text: l.text, route: l.route, pattern: l.pattern, enabled: l.enabled }));
  },
  async existing(ctx) {
    return ctx.deps.settings.get<Lesson[]>(lessonsKey(ctx.workspaceId), []).map((l) => ({ name: l.text, ref: l.id }));
  },
  rename: (item) => item,
  async apply(ctx, changes) {
    const list = [...ctx.deps.settings.get<Lesson[]>(lessonsKey(ctx.workspaceId), [])];
    const now = (ctx.deps.now?.() ?? new Date()).toISOString();
    for (const { item, replace } of changes) {
      const text = redactSecrets(item.text.replace(/\s+/g, ' ').trim()).slice(0, LESSON_LIMITS.text);
      const at = replace ? list.findIndex((l) => l.id === replace) : -1;
      if (at >= 0) list[at] = { ...list[at]!, text, route: item.route, pattern: item.pattern || null, enabled: item.enabled };
      else
        list.push({ id: randomUUID(), scope: 'workspace', text, route: item.route, pattern: item.pattern || null, enabled: item.enabled, occasions: [], createdAt: now, lastSentAt: null, sent: 0, notFollowed: 0, lastNotFollowedAt: null });
    }
    ctx.deps.settings.set(lessonsKey(ctx.workspaceId), list);
  },
};

const ruleName = (r: { decision: string; toolKind: string; pattern: string }) => exportItemName({ kind: 'rule', ...r } as ExportItemOf<'rule'>);
const rules: ShareStrategy<'rule'> = {
  kind: 'rule',
  async collect(ctx) {
    return ctx.deps.settings.get<PermissionRule[]>(rulesKey(ctx.workspaceId), []).map((r) => ({ kind: 'rule', decision: r.decision, toolKind: r.kind, pattern: r.pattern }));
  },
  // A rule clashes with one for the same tool and pattern, whatever its decision; Replace changes the decision.
  async existing(ctx) {
    return ctx.deps.settings.get<PermissionRule[]>(rulesKey(ctx.workspaceId), []).map((r) => ({ name: ruleName({ decision: r.decision, toolKind: r.kind, pattern: r.pattern }), key: ruleKey(r.kind, r.pattern), ref: r.id }));
  },
  rename: (item) => item,
  async apply(ctx, changes) {
    const list = [...ctx.deps.settings.get<PermissionRule[]>(rulesKey(ctx.workspaceId), [])];
    for (const { item, replace } of changes) {
      const at = replace ? list.findIndex((r) => r.id === replace) : -1;
      const rule: PermissionRule = { id: at >= 0 ? list[at]!.id : randomUUID(), decision: item.decision, kind: item.toolKind, pattern: item.pattern };
      if (at >= 0) list[at] = rule;
      else list.push(rule);
    }
    ctx.deps.settings.set(rulesKey(ctx.workspaceId), list);
  },
};
const ruleKey = (kind: string, pattern: string) => `${kind} ${pattern}`;

const boardKey = (ws: string) => `promptBoard.${ws}`;
const promptBoxes: ShareStrategy<'promptBox'> = {
  kind: 'promptBox',
  async collect(ctx) {
    return ctx.deps.settings.get<PromptBox[]>(boardKey(ctx.workspaceId), []).map((b) => ({ kind: 'promptBox', title: b.title, text: b.text, w: b.w, h: b.h }));
  },
  async existing(ctx) {
    return ctx.deps.settings.get<PromptBox[]>(boardKey(ctx.workspaceId), []).map((b) => ({ name: exportItemName({ kind: 'promptBox', title: b.title, text: b.text, w: b.w, h: b.h }), ref: b.id }));
  },
  rename: (item, name) => ({ ...item, title: name.slice(0, 200) }),
  async apply(ctx, changes) {
    const list = [...ctx.deps.settings.get<PromptBox[]>(boardKey(ctx.workspaceId), [])];
    for (const { item, replace } of changes) {
      const at = replace ? list.findIndex((b) => b.id === replace) : -1;
      if (at >= 0) list[at] = { ...list[at]!, title: item.title, text: item.text, w: item.w, h: item.h };
      else {
        // New boxes go below what is on the board, unselected, so they never change the next prompt by themselves.
        const y = Math.min(20_000 - item.h, list.reduce((m, b) => Math.max(m, b.y + b.h + 24), 24));
        list.push({ id: randomUUID(), title: item.title, text: item.text, x: 24, y: Math.max(0, y), w: item.w, h: item.h, selected: false });
      }
    }
    ctx.deps.settings.set(boardKey(ctx.workspaceId), list);
  },
};

const librarySkills = async (ctx: Ctx) => (await ctx.deps.skills.list(ctx.root)).filter((s) => s.location !== 'installed');
const skills: ShareStrategy<'skill'> = {
  kind: 'skill',
  // Library skills only: installed ones belong to the agent or tool that put them there.
  async collect(ctx, { skillIds }) {
    const chosen = (await librarySkills(ctx)).filter((s) => !skillIds || skillIds.includes(s.id));
    const out: ExportItemOf<'skill'>[] = [];
    for (const s of chosen) {
      const { parsed, files } = await ctx.deps.skills.exportable(s);
      if (!parsed.description.trim()) continue;
      out.push({
        kind: 'skill',
        name: s.name,
        description: parsed.description,
        body: parsed.body.trim(),
        location: s.location as 'repository' | 'personal',
        // A skill keeps the owner it came with; one made here belongs to whoever exports it.
        owner: s.owner ?? ctx.deps.owner(),
        files,
        ...(Object.keys(parsed.other).length ? { settings: JSON.parse(JSON.stringify(parsed.other)) } : {}),
      });
    }
    return out;
  },
  async existing(ctx) {
    return (await librarySkills(ctx)).map((s) => ({ name: s.name, ref: s.id }));
  },
  rename: (item, name) => ({ ...item, name }),
  keepBothName(name, taken) {
    for (let n = 1; ; n++) {
      const suffix = `-imported${n > 1 ? `-${n}` : ''}`;
      const candidate = `${name.slice(0, 64 - suffix.length).replace(/-+$/, '')}${suffix}`;
      if (!taken.some((t) => sameName(t, candidate))) return candidate;
    }
  },
  async apply(ctx, changes) {
    for (const { item, replace } of changes)
      await ctx.deps.skills.writeImported(ctx.root, { location: item.location, name: item.name, description: item.description, body: item.body, owner: item.owner, files: item.files, replace, ...(item.settings ? { settings: item.settings } : {}) });
  },
};

/** The registry: one strategy per kind, in the order exports list them. */
export const SHARE_STRATEGIES: { [K in ShareKind]: ShareStrategy<K> } = {
  workflow: workflows,
  runConfig: runConfigs,
  command: commands,
  lesson: lessons,
  rule: rules,
  promptBox: promptBoxes,
  skill: skills,
};
/** How many of a kind a workspace holds, checked for the whole file before anything of it is saved. */
const LIMITS: Partial<Record<ShareKind, { max: number; what: string }>> = {
  command: { max: 100, what: 'saved commands' },
  lesson: { max: LESSON_LIMITS.lessons, what: 'lessons' },
  rule: { max: 200, what: 'workspace rules' },
  promptBox: { max: 100, what: 'prompt board boxes' },
};
const strategy = <K extends ShareKind>(kind: K) => SHARE_STRATEGIES[kind] as unknown as ShareStrategy<ShareKind>;

/** The name an item is compared by: rules by tool and pattern, everything else by its display name. */
const conflictName = (item: ExportItem) => (item.kind === 'rule' ? ruleKey(item.toolKind, item.pattern) : exportItemName(item));
const keyOf = (e: Existing) => e.key ?? e.name;

/** `<name> (imported)`, then `(imported 2)` and so on, until no existing or newly added item has it. */
export function importedName(name: string, taken: string[]): string {
  for (let n = 1; ; n++) {
    const candidate = `${name} (imported${n > 1 ? ` ${n}` : ''})`;
    if (!taken.some((t) => sameName(t, candidate))) return candidate;
  }
}

const keepBothName = (kind: ShareKind, name: string, taken: string[]) => strategy(kind).keepBothName?.(name, taken) ?? importedName(name, taken);

export class SharingService {
  constructor(private readonly deps: SharingDeps) {}

  private ctx(workspaceId: string): Ctx {
    return { deps: this.deps, workspaceId, root: this.deps.workspaceRoot(workspaceId) };
  }

  async counts(workspaceId: string): Promise<Record<ShareKind, number>> {
    const ctx = this.ctx(workspaceId);
    const out = {} as Record<ShareKind, number>;
    for (const kind of ShareKind.options) out[kind] = (await strategy(kind).collect(ctx, {})).length;
    return out;
  }

  /** Builds the file. Every string passes the path and secret scrubber, whichever kind it came from. */
  async export(workspaceId: string, kinds: ShareKind[], opts: CollectOpts = {}): Promise<{ fileName: string; content: string; count: number }> {
    const ctx = this.ctx(workspaceId);
    const items: ExportItem[] = [];
    for (const kind of ShareKind.options) {
      if (!kinds.includes(kind)) continue;
      items.push(...(await strategy(kind).collect(ctx, opts)));
    }
    const scrub = scrubber([
      [ctx.root, '.'],
      [this.deps.userData, '<ade-data>'],
      [this.deps.home ?? homedir(), '~'],
    ]);
    const clean = items.map((i) => scrub(i) as ExportItem);
    // Nobody could open a file with an item its own import refuses, so say it now, while it can be put right.
    for (const item of clean) {
      const issue = ExportItem.safeParse(item).error?.issues[0];
      if (issue) throw new RpcError('invalid', `${SHARE_KIND_LABELS[item.kind]}: "${exportItemName(item).slice(0, 80)}" cannot be shared. ${issue.path.join('.')}: ${issue.message}.`);
    }
    const now = this.deps.now?.() ?? new Date();
    const only = kinds.length === 1 ? kinds[0] : null;
    const base = (only === 'workflow' || only === 'skill') && clean.length === 1 ? slug(exportItemName(clean[0]!)) : only ? slug(only) : 'export';
    this.deps.audit({ workspaceId, sessionId: null, actor: 'user', action: 'sharing.exported', detail: { kinds, count: clean.length } });
    return { fileName: `ade-${base}-${now.toISOString().slice(0, 10)}.json`, content: serialiseExport(clean, now), count: clean.length };
  }

  private async read(ctx: Ctx, content: string) {
    const parsed = parseExport(content);
    if (!parsed.ok) throw new RpcError('invalid_export', parsed.error);
    const items = parsed.envelope.items;
    for (const [i, item] of items.entries()) {
      const problem = strategy(item.kind).problem?.(item);
      if (problem) throw new RpcError('invalid_export', `Item ${i + 1} ("${exportItemName(item)}") cannot be imported. ${problem}`);
    }
    const existing = {} as Record<ShareKind, Existing[]>;
    for (const kind of new Set(items.map((i) => i.kind))) existing[kind] = await strategy(kind).existing(ctx);
    return { envelope: parsed.envelope, existing };
  }

  /** Lists what the file adds and what clashes by name. Changes nothing. */
  async preview(workspaceId: string, content: string): Promise<ImportPreview> {
    const { envelope, existing } = await this.read(this.ctx(workspaceId), content);
    return {
      exportedAt: envelope.exportedAt,
      items: envelope.items.map((item, index) => {
        const clash = existing[item.kind].find((e) => sameName(keyOf(e), conflictName(item)));
        const canKeepBoth = !CONTENT_NAMED_KINDS.includes(item.kind);
        const name = exportItemName(item);
        return {
          index,
          kind: item.kind,
          name,
          conflict: clash?.name ?? null,
          canKeepBoth,
          renamed: clash && canKeepBoth ? keepBothName(item.kind, name, existing[item.kind].map((e) => e.name)) : null,
          ...(item.kind === 'skill' ? { owner: item.owner } : {}),
          ...(item.kind === 'skill' && item.settings ? { settings: Object.entries(item.settings).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`.slice(0, 300)) } : {}),
        };
      }),
    };
  }

  /**
   * Applies the file with one decision per item (a missing decision skips the item). The file is checked again,
   * so what the preview showed is what lands. Nothing is run: workflows are saved, commands only stored.
   */
  async import(workspaceId: string, content: string, decisions: ImportDecision[]): Promise<ImportResult> {
    const ctx = this.ctx(workspaceId);
    const { envelope, existing } = await this.read(ctx, content);
    const decided = new Map(decisions.map((d) => [d.index, d.resolution]));
    const byKind = new Map<ShareKind, Change<ShareKind>[]>();
    const result: ImportResult = { added: 0, replaced: 0, skipped: 0 };
    for (const [index, original] of envelope.items.entries()) {
      const s = strategy(original.kind);
      const names = existing[original.kind];
      const clash = names.find((e) => sameName(keyOf(e), conflictName(original)));
      let resolution = decided.get(index) ?? 'skip';
      if (resolution === 'add' && clash) resolution = 'skip';
      if (resolution === 'keep-both' && (!clash || CONTENT_NAMED_KINDS.includes(original.kind))) resolution = clash ? 'skip' : 'add';
      if (resolution === 'replace' && !clash) resolution = 'add';
      if (resolution === 'skip') {
        result.skipped++;
        continue;
      }
      let item = original;
      if (resolution === 'keep-both') item = s.rename(original, keepBothName(original.kind, exportItemName(original), names.map((e) => e.name)));
      const change: Change<ShareKind> = { item, replace: resolution === 'replace' ? clash!.ref : null };
      // Later items in the same file clash with this one too.
      if (!change.replace) names.push({ name: exportItemName(item), key: conflictName(item), ref: '' });
      if (change.replace) result.replaced++;
      else result.added++;
      byKind.set(item.kind, [...(byKind.get(item.kind) ?? []), change]);
    }
    for (const [kind, changes] of byKind) {
      const limit = LIMITS[kind];
      // `existing` has the added ones by now.
      if (limit && existing[kind].length > limit.max && changes.some((c) => !c.replace)) throw new RpcError('invalid', `This would pass the limit of ${limit.max} ${limit.what}. Skip some or remove a few first. Nothing was imported.`);
    }
    for (const kind of ShareKind.options) {
      const changes = byKind.get(kind);
      if (changes?.length) await strategy(kind).apply(ctx, changes);
    }
    this.deps.audit({ workspaceId, sessionId: null, actor: 'user', action: 'sharing.imported', detail: { ...result, kinds: [...byKind.keys()] } });
    return result;
  }
}

/**
 * The OS user name and the machine name, for the owner of an exported skill. Read locally and written only into the
 * export file the user saves; nothing is sent anywhere.
 */
export function localOwner(env: NodeJS.ProcessEnv = process.env): SkillOwner {
  let user = '';
  try {
    user = userInfo().username;
  } catch {
    // No passwd entry (some containers): fall back to the environment.
  }
  user = (user || env.USERNAME || env.USER || 'unknown').trim().slice(0, 200) || 'unknown';
  const machine = (hostname() || env.COMPUTERNAME || 'unknown').trim().slice(0, 200) || 'unknown';
  return { user, machine };
}

/** A run configuration's folder relative to the workspace, with forward slashes; `.` for the root or outside it. */
export function relativeDir(root: string, cwd: string): string {
  if (!cwd || cwd === '.') return '.';
  const rel = isAbsolute(cwd) ? relative(root, cwd) : cwd;
  const posix = rel.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!posix || isAbsolute(posix) || /^[a-zA-Z]:/.test(posix) || posix.split('/').includes('..')) return '.';
  return posix;
}

/**
 * Replaces local folders with placeholders (longest first, both slash styles) and redacts anything that looks
 * like a secret, in every string of a value. Pure.
 */
export function scrubber(pairs: [string, string][]) {
  const variants = pairs
    .flatMap(([p, label]) => [p, p.replace(/\\/g, '/'), p.replace(/\//g, '\\')].map((v) => [v, label] as [string, string]))
    .filter(([p]) => p.length > 2)
    .sort((a, b) => b[0].length - a[0].length);
  const clean = (value: unknown): unknown => {
    if (typeof value === 'string') {
      let out = value;
      for (const [p, label] of variants) out = out.split(p).join(label);
      return redactSecrets(out);
    }
    if (Array.isArray(value)) return value.map(clean);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clean(v)]));
    return value;
  };
  return clean;
}

function slug(text: string): string {
  return (
    text
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'workflow'
  );
}

/** The file name, or `<base>-2.yaml` and so on when it is taken. */
function freeFile(file: string, taken: Set<string>): string {
  if (!taken.has(file.toLowerCase())) return file;
  const ext = /\.ya?ml$/i.exec(file)?.[0] ?? '.yaml';
  const base = file.slice(0, -ext.length);
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}${ext}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

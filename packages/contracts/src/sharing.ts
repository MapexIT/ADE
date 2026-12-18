import { z } from 'zod';
import { ToolKind } from './events.ts';
import { LESSON_LIMITS, LessonRoute } from './lessons.ts';
import { defineApi, method } from './rpc.ts';

/**
 * HI-15: sharing by export and import. An export is a plain `.json` file: an envelope with a format marker, a
 * version and a list of items, each tagged with its kind. It never carries secrets, connector tokens, session
 * transcripts or absolute paths of the machine it came from.
 */
export const EXPORT_FORMAT = 'ade-export';
export const EXPORT_VERSION = 1;
/** Import files larger than this are refused before they are parsed. */
export const EXPORT_MAX_BYTES = 5 * 1024 * 1024;

export const ShareKind = z.enum(['workflow', 'runConfig', 'command', 'lesson', 'rule', 'promptBox', 'skill']);
export type ShareKind = z.infer<typeof ShareKind>;

/** Labels for the UI, plural and sentence case. */
export const SHARE_KIND_LABELS: Record<ShareKind, string> = {
  workflow: 'Workflows',
  runConfig: 'Run configurations',
  command: 'Saved commands',
  lesson: 'Lessons',
  rule: 'Workspace rules',
  promptBox: 'Prompt board boxes',
  skill: 'Skills',
};

/** Kinds whose name is their content (a lesson's text, a rule's pattern): a second copy would be a duplicate. */
export const CONTENT_NAMED_KINDS: readonly ShareKind[] = ['lesson', 'rule'];

const Name = z.string().trim().min(1).max(200);
/** A folder relative to the workspace root, with forward slashes; never absolute and never leaving the root. */
export const RelativeDir = z
  .string()
  .max(1000)
  .refine((p) => !/^([a-zA-Z]:|[\\/])/.test(p), 'must be relative to the workspace')
  .refine((p) => !p.split(/[\\/]/).includes('..'), 'must stay inside the workspace');

/** SK-03: portable Agent Skills names (lower-case kebab case, 1 to 64 characters). */
export const SkillName = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'use lower-case letters, digits and single dashes').max(64);

/** Who a shared skill belongs to: the OS user name and the machine name of whoever first exported it. */
export const SkillOwner = z.strictObject({
  user: z.string().trim().min(1).max(200),
  machine: z.string().trim().min(1).max(200),
});
export type SkillOwner = z.infer<typeof SkillOwner>;
/** "mak on DESKTOP-1". */
export const ownerLabel = (o: SkillOwner) => `${o.user} on ${o.machine}`;

/** Limits for the extra files a shared skill carries next to its SKILL.md. */
export const SKILL_FILE_LIMITS = { files: 50, bytes: 256 * 1024 } as const;

/**
 * A file inside a skill folder: relative, forward slashes, never leaving the folder, never SKILL.md itself. A colon is
 * refused anywhere, not only at the start: on Windows a later segment such as `Q:` is a drive of its own, so
 * `x/Q:/file` would otherwise resolve onto another drive. A colon also names an NTFS alternate data stream.
 */
export const SkillFilePath = z
  .string()
  .min(1)
  .max(300)
  .refine((p) => !p.startsWith('/') && !p.includes('\\') && !p.includes(':'), 'must be relative, with forward slashes')
  .refine((p) => !p.split('/').some((part) => part === '..' || part === '.' || part === ''), 'must stay inside the skill folder')
  .refine((p) => p.toLowerCase() !== 'skill.md' && !p.split('/').includes('.ade-managed'), 'is reserved');

export const WorkflowFileName = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,80}\.ya?ml$/i, 'must be a .yaml file name');

export const WorkflowExport = z.strictObject({
  kind: z.literal('workflow'),
  name: Name,
  /** The file name it had under `.ade/workflows/`; a free one is picked on import when it is taken. */
  file: WorkflowFileName,
  /** The workflow as the YAML file holds it, as JSON. Validated with the workflow schema on import. */
  definition: z.record(z.string(), z.unknown()),
});
export const RunConfigExport = z.strictObject({
  kind: z.literal('runConfig'),
  name: Name,
  command: z.array(z.string().max(2000)).min(1).max(100),
  cwd: RelativeDir,
});
export const CommandExport = z.strictObject({
  kind: z.literal('command'),
  name: z.string().trim().min(1).max(100),
  command: z.string().trim().min(1).max(2000),
});
export const LessonExport = z.strictObject({
  kind: z.literal('lesson'),
  text: z.string().trim().min(1).max(LESSON_LIMITS.text),
  route: LessonRoute,
  pattern: z.string().trim().max(LESSON_LIMITS.pattern).nullable(),
  enabled: z.boolean(),
});
export const RuleExport = z.strictObject({
  kind: z.literal('rule'),
  decision: z.enum(['allow', 'deny']),
  toolKind: z.union([ToolKind, z.literal('any')]),
  pattern: z.string().trim().min(1).max(500),
});
export const PromptBoxExport = z.strictObject({
  kind: z.literal('promptBox'),
  title: z.string().max(200),
  text: z.string().max(100_000),
  w: z.number().min(160).max(4000),
  h: z.number().min(96).max(4000),
});

export const SkillExport = z.strictObject({
  kind: z.literal('skill'),
  name: SkillName,
  description: z.string().trim().min(1).max(4000),
  /** The instructions under the frontmatter. */
  body: z.string().max(200_000),
  /** Where it lived; an imported skill goes to the same kind of library. */
  location: z.enum(['repository', 'personal']),
  owner: SkillOwner,
  /** Other text files in the skill folder (scripts, references). */
  files: z
    .array(z.strictObject({ path: SkillFilePath, content: z.string().max(SKILL_FILE_LIMITS.bytes) }))
    .max(SKILL_FILE_LIMITS.files)
    .refine((fs) => new Set(fs.map((f) => f.path.toLowerCase())).size === fs.length, 'has the same file twice'),
  /** The rest of its frontmatter, such as `allowed-tools`, `model` or `disable-model-invocation`. */
  settings: z
    .record(z.string().min(1).max(64), z.json())
    .refine((s) => JSON.stringify(s).length <= 20_000, 'is too long')
    .optional(),
});

export const ExportItem = z.discriminatedUnion('kind', [WorkflowExport, RunConfigExport, CommandExport, LessonExport, RuleExport, PromptBoxExport, SkillExport]);
export type ExportItem = z.infer<typeof ExportItem>;
export type ExportItemOf<K extends ShareKind> = Extract<ExportItem, { kind: K }>;

export const ExportEnvelope = z.strictObject({
  format: z.literal(EXPORT_FORMAT),
  version: z.literal(EXPORT_VERSION),
  exportedAt: z.iso.datetime(),
  items: z.array(ExportItem).max(2000),
});
export type ExportEnvelope = z.infer<typeof ExportEnvelope>;

/** What the preview and the conflict check call an item. */
export function exportItemName(item: ExportItem): string {
  switch (item.kind) {
    case 'workflow':
    case 'runConfig':
    case 'command':
    case 'skill':
      return item.name;
    case 'lesson':
      return item.text;
    case 'rule':
      return `${item.decision === 'allow' ? 'Allow' : 'Deny'} ${item.toolKind === 'any' ? 'any tool' : item.toolKind}: ${item.pattern}`;
    case 'promptBox':
      return item.title.trim() || item.text.trim().split('\n')[0]!.slice(0, 80) || 'Untitled box';
  }
}

export type ParsedExport = { ok: true; envelope: ExportEnvelope } | { ok: false; error: string };

/** Parses and strictly validates an export file's text. Errors are sentences for the user. Pure. */
export function parseExport(text: string): ParsedExport {
  if (new TextEncoder().encode(text).length > EXPORT_MAX_BYTES) return { ok: false, error: `This file is larger than ${EXPORT_MAX_BYTES / 1024 / 1024} MB.` };
  let raw: unknown;
  try {
    raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return { ok: false, error: 'This file is not valid JSON.' };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || (raw as { format?: unknown }).format !== EXPORT_FORMAT)
    return { ok: false, error: 'This file is not an ADE export.' };
  const version = (raw as { version?: unknown }).version;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) return { ok: false, error: 'This ADE export has no valid version.' };
  if (version > EXPORT_VERSION) return { ok: false, error: `Version ${version} is newer than this ADE supports. Update ADE and try again.` };
  const items = (raw as { items?: unknown }).items;
  if (Array.isArray(items)) {
    for (const [i, item] of items.entries()) {
      const kind = (item as { kind?: unknown } | null)?.kind;
      if (!ShareKind.safeParse(kind).success) return { ok: false, error: `Item ${i + 1} has an unknown kind${typeof kind === 'string' ? ` "${kind.slice(0, 40)}"` : ''}.` };
      const parsed = ExportItem.safeParse(item);
      if (!parsed.success) {
        const issue = parsed.error.issues[0]!;
        const where = issue.path.length ? `${issue.path.join('.')}: ` : '';
        return { ok: false, error: `Item ${i + 1} (${SHARE_KIND_LABELS[kind as ShareKind].toLowerCase()}) is not valid: ${where}${issue.message}.` };
      }
    }
  }
  const parsed = ExportEnvelope.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    return { ok: false, error: `This ADE export is damaged: ${issue.path.join('.') || 'file'}: ${issue.message}.` };
  }
  return { ok: true, envelope: parsed.data };
}

/** The file as written: pretty-printed with two spaces, LF line endings and a final newline. Pure. */
export function serialiseExport(items: ExportItem[], now: Date = new Date()): string {
  const envelope: ExportEnvelope = { format: EXPORT_FORMAT, version: EXPORT_VERSION, exportedAt: now.toISOString(), items };
  return `${JSON.stringify(envelope, null, 2)}\n`;
}

export const ImportResolution = z.enum(['add', 'keep-both', 'replace', 'skip']);
export type ImportResolution = z.infer<typeof ImportResolution>;

export const ImportPreviewItem = z.object({
  index: z.number().int().nonnegative(),
  kind: ShareKind,
  name: z.string(),
  /** The name of the existing item it clashes with, or null when it is new. */
  conflict: z.string().nullable(),
  /** False for content-named kinds: a second copy of a lesson or rule would be a duplicate. */
  canKeepBoth: z.boolean(),
  /** The name it would get with Keep both. */
  renamed: z.string().nullable(),
  /** Skills: who made it. */
  owner: SkillOwner.optional(),
  /** Skills: the settings it brings, as `name: value`, because some let an agent do more. */
  settings: z.array(z.string()).optional(),
});
export type ImportPreviewItem = z.infer<typeof ImportPreviewItem>;

export const ImportPreview = z.object({ exportedAt: z.string(), items: z.array(ImportPreviewItem) });
export type ImportPreview = z.infer<typeof ImportPreview>;

export const ImportDecision = z.object({ index: z.number().int().nonnegative(), resolution: ImportResolution });
export type ImportDecision = z.infer<typeof ImportDecision>;

export const ImportResult = z.object({ added: z.number().int(), replaced: z.number().int(), skipped: z.number().int() });
export type ImportResult = z.infer<typeof ImportResult>;

const WsId = z.string().min(1).max(200);
const Content = z.string().max(EXPORT_MAX_BYTES);

/** Host requests for HI-15; spread into `hostApi`. */
export const sharingApi = defineApi({
  /** How many items of each kind this workspace has to export. */
  'sharing.counts': method(z.object({ workspaceId: WsId }), z.record(ShareKind, z.number().int())),
  /** Builds the export file's text. `workflowIds` and `skillIds` narrow those kinds (ids from `workflows.list`, `skills.list`). */
  'sharing.export': method(
    z.object({
      workspaceId: WsId,
      kinds: z.array(ShareKind).min(1),
      workflowIds: z.array(z.string().min(1).max(300)).max(500).optional(),
      skillIds: z.array(z.string().min(1).max(300)).max(500).optional(),
    }),
    z.object({ fileName: z.string(), content: z.string(), count: z.number().int() }),
  ),
  /** Validates a file and lists what it would add and what clashes by name. Changes nothing. */
  'sharing.preview': method(z.object({ workspaceId: WsId, content: Content }), ImportPreview),
  /** Applies the file with one decision per item. Imported workflows are saved, never run. */
  'sharing.import': method(z.object({ workspaceId: WsId, content: Content, decisions: z.array(ImportDecision).max(2000) }), ImportResult),
});

/** Main request for HI-15; spread into `mainApi`. */
export const sharingMainApi = defineApi({
  /** Asks for a `.json` file and reads it (UTF-8, at most `EXPORT_MAX_BYTES`). */
  'main.openText': method(z.object({ title: z.string().max(200) }), z.object({ path: z.string().nullable(), content: z.string().nullable() })),
});

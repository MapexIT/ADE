import { cp, mkdir, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import path, { dirname, join, relative, resolve, sep } from 'node:path';
import { RpcError, SKILL_FILE_LIMITS, SkillFilePath, type AgentId, type Skill, type SkillOwner } from '@ade/contracts';
import { git } from '@ade/git';
import { parse, stringify } from 'yaml';
import { claudePluginSkillDirs, skillSources, type SkillAgent } from './skill-sources.ts';

/**
 * Where each agent discovers skills (verified in M0/M6, see docs/DECISIONS.md):
 * Claude Code reads `.claude/skills`, Codex reads `.agents/skills`, OpenCode reads `.opencode/skills` (and the
 * other two), Gemini CLI reads `.gemini/skills` and its `.agents/skills` alias (Gemini CLI 0.33+ docs, cli/skills.md).
 * User-level folders are used by the skills manager (SK-05).
 */
export const PROJECT_SKILL_DIRS: Record<AgentId, string> = {
  'claude-code': join('.claude', 'skills'),
  codex: join('.agents', 'skills'),
  opencode: join('.opencode', 'skills'),
  gemini: join('.agents', 'skills'),
  fake: join('.agents', 'skills'),
};

type SyncAgent = 'claude-code' | 'codex' | 'opencode' | 'gemini';
const SYNC_AGENTS: SyncAgent[] = ['claude-code', 'codex', 'opencode', 'gemini'];

/** User-level skill folders. Codex, OpenCode and Gemini CLI all read `~/.agents/skills`. */
export const userSkillDirs = (home: string): Record<SyncAgent, string> => ({
  'claude-code': join(home, '.claude', 'skills'),
  codex: join(home, '.agents', 'skills'),
  opencode: join(home, '.agents', 'skills'),
  gemini: join(home, '.agents', 'skills'),
});

const MARK = 'ade-managed';

/** HI-15: the owner an export stamps into a skill's metadata. Plain strings, so any Agent Skills reader accepts them. */
export const OWNER_KEY = 'owner';
export const OWNER_MACHINE_KEY = 'owner-machine';

/**
 * True when `target` lies strictly inside `dir`. `relative()` gives an absolute path when the two are on different
 * Windows drives, so a `..` check alone is not enough. `p` is the path flavour, so tests can check Windows rules on Linux.
 */
export function isInside(dir: string, target: string, p: path.PlatformPath = path): boolean {
  const rel = p.relative(dir, target);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${p.sep}`) && !p.isAbsolute(rel) && p.resolve(target).startsWith(p.resolve(dir) + p.sep);
}

export function ownerFromMetadata(metadata: Record<string, unknown>): SkillOwner | null {
  const user = metadata[OWNER_KEY];
  const machine = metadata[OWNER_MACHINE_KEY];
  return typeof user === 'string' && user.trim() && typeof machine === 'string' && machine.trim() ? { user: user.trim(), machine: machine.trim() } : null;
}

/** A shared skill's extra file. */
export interface SkillFile {
  path: string;
  content: string;
}

export interface ParsedSkill {
  name: string;
  description: string;
  body: string;
  metadata: Record<string, unknown>;
  /** The rest of the frontmatter (`allowed-tools`, `model`, `licence` and what else an agent reads). */
  other: Record<string, unknown>;
  problems: string[];
}

/** Reads `SKILL.md`: YAML frontmatter between `---` lines, then the instructions. */
export function parseSkillMd(raw: string, folderName: string): ParsedSkill {
  // Windows editors (Notepad among them) may start the file with a byte order mark.
  const text = raw.startsWith('\uFEFF') ? raw.slice(1) : raw;
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  const problems: string[] = [];
  let front: Record<string, unknown> = {};
  if (!m) problems.push('SKILL.md has no frontmatter.');
  else {
    try {
      const v = parse(m[1]!) as unknown;
      if (v && typeof v === 'object') front = v as Record<string, unknown>;
    } catch (err) {
      problems.push(`The frontmatter is invalid YAML: ${(err as Error).message}`);
    }
  }
  const { name: _name, description: _description, metadata: _metadata, ...other } = front;
  const name = typeof front.name === 'string' ? front.name : folderName;
  const description = typeof front.description === 'string' ? front.description : '';
  if (!description) problems.push('The skill has no description, so agents will not offer it.');
  if (name !== folderName) problems.push(`The name ${name} does not match its folder ${folderName}.`);
  return {
    name,
    description,
    body: m ? m[2]! : text,
    metadata: front.metadata && typeof front.metadata === 'object' && !Array.isArray(front.metadata) ? (front.metadata as Record<string, unknown>) : {},
    other,
    problems,
  };
}

/** The frontmatter that is neither the name, the description nor ADE's metadata: what a shared skill may carry along. Pure. */
export const skillSettings = (other: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(other).filter(([key]) => !['name', 'description', 'metadata'].includes(key)));

export function renderSkillMd(
  name: string,
  description: string,
  body: string,
  metadata?: Record<string, unknown>,
  other: Record<string, unknown> = {},
): string {
  const front = stringify(
    { name, description, ...other, ...(metadata && Object.keys(metadata).length ? { metadata } : {}) },
    { lineWidth: 0 },
  ).trimEnd();
  return `---\n${front}\n---\n\n${body.trim()}\n`;
}

/** A name that is one folder: the name in a SKILL.md is free text, and `../..` in it would lead out of the skills folder. */
const isFolderName = (name: string) => !/[\\/:*?"<>|]/.test(name) && !/^\.+$/.test(name) && !!name.trim();
function skillFolder(dir: string, name: string): string {
  if (!isFolderName(name)) throw new RpcError('invalid', `The skill name "${name}" cannot be a folder name. Change the name in its SKILL.md first.`);
  return join(dir, name);
}

const exists = (p: string) =>
  stat(p).then(
    () => true,
    () => false,
  );

/** SK-02 to SK-05: the skill library, builder, per-session skills and sync to the agents' own folders. */
export class SkillService {
  constructor(
    private readonly personalDir: string,
    private readonly home: string,
    /** Codex's `$CODEX_HOME`; null means `~/.codex`. */
    private readonly codexHome: string | null = null,
  ) {}

  /**
   * The skills in `dir`, one `<name>/SKILL.md` folder each. With `nested`, a folder without `SKILL.md` is searched
   * further down (to `nested.depth` levels), and a skill found there is read only by `nested.readBy`.
   */
  private async scan(
    dir: string,
    location: Skill['location'],
    idPrefix: string,
    agentFolder: string | null,
    readBy: SkillAgent[] = [],
    nested?: { depth: number; readBy: SkillAgent[] },
    rel = '',
  ): Promise<Skill[]> {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    const out: Skill[] = [];
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      // Skills are often linked in from a repository of their own (on Windows as a junction, which reads as a link too).
      if (!(entry.isDirectory() || entry.isSymbolicLink()) || entry.name === 'node_modules') continue;
      const folder = entry.name;
      const text = await readFile(join(dir, folder, 'SKILL.md'), 'utf8').catch(() => null);
      if (text === null) {
        if (nested && nested.depth > 0)
          out.push(...(await this.scan(join(dir, folder), location, idPrefix, agentFolder, nested.readBy, { ...nested, depth: nested.depth - 1 }, `${rel}${folder}/`)));
        continue;
      }
      const p = parseSkillMd(text, folder);
      out.push({
        id: `${idPrefix}${rel}${folder}`,
        name: p.name,
        description: p.description,
        location,
        agentFolder,
        path: join(dir, folder),
        syncedTo: [],
        readBy,
        problems: p.problems,
        owner: ownerFromMetadata(p.metadata),
      });
    }
    return out;
  }

  /** SK-02: repository, personal and installed skills. */
  async list(repoRoot: string | null): Promise<Skill[]> {
    const own: Skill[] = [];
    if (repoRoot)
      own.push(...(await this.scan(join(repoRoot, '.ade', 'skills'), 'repository', 'repo:', null)));
    own.push(...(await this.scan(this.personalDir, 'personal', 'personal:', null)));
    for (const s of own) s.syncedTo = await this.syncedTo(s.name, s.path);

    // SK-02: every folder each agent CLI reads, in the repository and for the user, and Claude Code's plugins.
    const installed: Skill[] = [];
    const seen = new Set<string>();
    const sources = [...skillSources(this.home, repoRoot, this.codexHome), ...(await claudePluginSkillDirs(this.home, repoRoot))];
    for (const src of sources) {
      for (const s of await this.scan(src.dir, 'installed', `installed:${src.label}/`, src.label, src.readBy, src.nested)) {
        // Copies ADE synced are shown on the library skill, not again as installed.
        if (await this.isManaged(s.path)) continue;
        if (seen.has(s.id)) continue;
        seen.add(s.id);
        installed.push(s);
      }
    }
    return [...own, ...installed];
  }

  async read(repoRoot: string | null, id: string): Promise<{ skill: Skill; content: string }> {
    const skill = (await this.list(repoRoot)).find((s) => s.id === id);
    if (!skill) throw new RpcError('not_found', 'Unknown skill');
    return { skill, content: await readFile(join(skill.path, 'SKILL.md'), 'utf8') };
  }

  /** SK-03: writes the `SKILL.md` folder. */
  async save(
    repoRoot: string | null,
    input: {
      location: 'repository' | 'personal';
      name: string;
      description: string;
      body: string;
      overwrite: boolean;
      /** The skill being edited. Its folder may have another name than the skill. */
      id?: string;
    },
  ): Promise<Skill> {
    const base =
      input.location === 'repository'
        ? repoRoot
          ? join(repoRoot, '.ade', 'skills')
          : null
        : this.personalDir;
    if (!base) throw new RpcError('no_workspace', 'Open a repository to save a repository skill.');
    const edited = input.id ? (await this.list(repoRoot)).find((s) => s.id === input.id && s.location === input.location) : undefined;
    if (input.id && !edited) throw new RpcError('not_found', 'That skill is no longer there.');
    const dir = edited ? edited.path : join(base, input.name);
    if (!edited && !input.overwrite && (await exists(join(dir, 'SKILL.md'))))
      throw new RpcError('exists', `A skill called ${input.name} already exists there.`);
    // Editing keeps the rest of the frontmatter: the metadata (the owner of an imported skill among it), `allowed-tools`.
    const before = await readFile(join(dir, 'SKILL.md'), 'utf8').catch(() => null);
    const kept = before === null ? null : parseSkillMd(before, input.name);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'SKILL.md'), renderSkillMd(input.name, input.description, input.body, kept?.metadata, kept?.other), 'utf8');
    const id = edited?.id ?? `${input.location === 'repository' ? 'repo' : 'personal'}:${input.name}`;
    const skill = (await this.list(repoRoot)).find((s) => s.id === id);
    if (!skill) throw new RpcError('not_found', 'The skill was not saved.');
    // Keep synced copies current.
    if (skill.syncedTo.length) await this.sync(repoRoot, id, true);
    return skill;
  }

  /** HI-15: the library skill's parsed SKILL.md and its other text files (binary, oversized and extra files are left out). */
  async exportable(skill: Skill): Promise<{ parsed: ParsedSkill; files: SkillFile[] }> {
    const parsed = parseSkillMd(await readFile(join(skill.path, 'SKILL.md'), 'utf8'), skill.name);
    const files: SkillFile[] = [];
    const walk = async (dir: string, prefix: string): Promise<void> => {
      for (const entry of (await readdir(dir, { withFileTypes: true }).catch(() => [])).sort((a, b) => a.name.localeCompare(b.name))) {
        if (files.length >= SKILL_FILE_LIMITS.files) return;
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) await walk(join(dir, entry.name), rel);
        else if (entry.isFile() && SkillFilePath.safeParse(rel).success) {
          const bytes = await readFile(join(dir, entry.name)).catch(() => null);
          if (!bytes || bytes.length > SKILL_FILE_LIMITS.bytes || bytes.includes(0)) continue;
          const content = bytes.toString('utf8');
          if (content.includes('�')) continue;
          files.push({ path: rel, content });
        }
      }
    };
    await walk(skill.path, '');
    return { parsed, files };
  }

  /**
   * HI-15: writes an imported skill into a library. `replace` is the id of the library skill it replaces: that folder
   * is emptied first and stays synced if it was. Paths are checked again, so nothing lands outside the folder.
   */
  async writeImported(
    repoRoot: string | null,
    input: { location: 'repository' | 'personal'; name: string; description: string; body: string; owner: SkillOwner; files: SkillFile[]; replace: string | null; settings?: Record<string, unknown> },
  ): Promise<void> {
    const old = input.replace ? (await this.list(repoRoot)).find((s) => s.id === input.replace && s.location !== 'installed') : undefined;
    const location = old ? (old.location as 'repository' | 'personal') : input.location;
    const base = location === 'repository' ? (repoRoot ? join(repoRoot, '.ade', 'skills') : null) : this.personalDir;
    if (!base) throw new RpcError('no_workspace', 'Open a repository to import a repository skill.');
    const dir = old ? old.path : join(base, input.name);
    if (!old && (await exists(dir))) throw new RpcError('exists', `A skill called ${input.name} already exists there.`);
    if (old) await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    const name = old ? old.name : input.name;
    await writeFile(join(dir, 'SKILL.md'), renderSkillMd(name, input.description, input.body, { [OWNER_KEY]: input.owner.user, [OWNER_MACHINE_KEY]: input.owner.machine }, skillSettings(input.settings ?? {})), 'utf8');
    for (const file of input.files) {
      if (!SkillFilePath.safeParse(file.path).success) continue;
      const target = resolve(dir, ...file.path.split('/'));
      if (!isInside(dir, target)) continue;
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, file.content, 'utf8');
    }
    if (old?.syncedTo.length) await this.sync(repoRoot, old.id, true);
  }

  /**
   * Resolves skill names for a session: repository skills win over personal ones. A skill an agent's folder in the
   * repository holds (`.claude/skills`) comes last: a session on another commit may not have it (AP-14).
   */
  async resolve(repoRoot: string, names: string[]): Promise<{ name: string; path: string }[]> {
    const all = await this.list(repoRoot);
    const lib = all.filter((s) => s.location !== 'installed');
    return names.map((name) => {
      const s =
        lib.find((x) => x.location === 'repository' && x.name === name) ?? lib.find((x) => x.name === name) ?? all.find((x) => x.name === name && isInside(repoRoot, x.path));
      if (!s)
        throw new RpcError(
          'unknown_skill',
          `The skill ${name} is not in .ade/skills or your personal library.`,
        );
      return { name, path: s.path };
    });
  }

  /**
   * SK-01: copies skills into the agent's project skills folder inside the worktree, and keeps them out of the
   * change set with an exclude entry. Existing folders of the same name are left alone (the repository's own
   * skill wins).
   */
  async install(
    worktree: string,
    agentId: AgentId,
    skills: { name: string; path: string }[],
  ): Promise<string[]> {
    const dir = PROJECT_SKILL_DIRS[agentId];
    const copied: string[] = [];
    for (const s of skills) {
      const target = skillFolder(join(worktree, dir), s.name);
      if (await exists(target)) continue;
      await mkdir(join(worktree, dir), { recursive: true });
      await cp(await realpath(s.path), target, { recursive: true });
      copied.push(`${dir.split(sep).join('/')}/${s.name}`);
    }
    if (copied.length) await excludePaths(worktree, copied);
    return copied;
  }

  private async isManaged(path: string): Promise<boolean> {
    return exists(join(path, `.${MARK}`));
  }

  /** The library skill a synced copy was made from, as its mark says; null when it does not say, or that skill is gone. */
  private async sourceOf(target: string): Promise<string | null> {
    const from = /^Synced by ADE from (.+?)\r?$/m.exec(await readFile(join(target, `.${MARK}`), 'utf8').catch(() => ''))?.[1] ?? null;
    return from && (await exists(join(from, 'SKILL.md'))) ? from : null;
  }

  /** Whether the copy at `target` is (or may become) this skill's: a repository and a personal skill can share a name. */
  private async isCopyOf(target: string, path: string): Promise<boolean> {
    if (!(await this.isManaged(target))) return false;
    const from = await this.sourceOf(target);
    return !from || relative(from, path) === '';
  }

  private async syncedTo(name: string, path: string): Promise<SyncAgent[]> {
    const dirs = userSkillDirs(this.home);
    const out: SyncAgent[] = [];
    if (!isFolderName(name)) return out;
    for (const a of SYNC_AGENTS) if (await this.isCopyOf(join(dirs[a], name), path)) out.push(a);
    return out;
  }

  /**
   * SK-05: install once, sync to every agent's user folder. Only folders ADE created (marked with a
   * `.ade-managed` file) are ever replaced or removed; a skill the user installed by hand is never touched.
   */
  async sync(repoRoot: string | null, id: string, enabled: boolean): Promise<Skill> {
    const skill = (await this.list(repoRoot)).find((s) => s.id === id);
    if (!skill || skill.location === 'installed')
      throw new RpcError('not_found', 'Only repository and personal skills can be synced.');
    const dirs = [...new Set(Object.values(userSkillDirs(this.home)))];
    const handInstalled = async (target: string) => (await exists(target)) && !(await this.isManaged(target));
    // Check every folder before copying into any, so a conflict in one never leaves the skill synced to only some.
    if (enabled)
      for (const dir of dirs) {
        const target = skillFolder(dir, skill.name);
        if (await handInstalled(target))
          throw new RpcError('exists', `${target} already holds a skill ADE did not install. Remove it first.`);
        if ((await this.isManaged(target)) && !(await this.isCopyOf(target, skill.path)))
          throw new RpcError('exists', `Another skill called ${skill.name} is synced to the agents already, from ${await this.sourceOf(target)}. Stop syncing that one first.`);
      }
    for (const dir of dirs) {
      const target = skillFolder(dir, skill.name);
      if ((await handInstalled(target)) || ((await exists(target)) && !(await this.isCopyOf(target, skill.path)))) continue;
      await rm(target, { recursive: true, force: true });
      if (enabled) {
        await mkdir(dir, { recursive: true });
        await cp(await realpath(skill.path), target, { recursive: true });
        await writeFile(join(target, `.${MARK}`), `Synced by ADE from ${skill.path}\n`, 'utf8');
      }
    }
    return (await this.list(repoRoot)).find((s) => s.id === id)!;
  }
}

/** Adds paths to the repository's exclude file inside a marked block. Worktrees share it. */
export async function excludePaths(worktree: string, paths: string[]): Promise<void> {
  // `info/` is shared by every worktree, so this resolves to the main repository's exclude file.
  const path = resolve(
    worktree,
    (await git(['rev-parse', '--git-path', 'info/exclude'], { cwd: worktree })).trim(),
  );
  await mkdir(dirname(path), { recursive: true });
  const current = await readFile(path, 'utf8').catch(() => '');
  const begin = '# >>> ADE skills (copied into session worktrees)';
  const end = '# <<< ADE skills';
  const lines = new Set<string>();
  // The markers hold regular expression characters (the brackets), so they are escaped: unescaped, the block was
  // never found again and every session that loaded skills appended another copy. Copies left by that are merged.
  const literal = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const blocks = [...current.matchAll(new RegExp(`${literal(begin)}\\r?\\n([\\s\\S]*?)${literal(end)}(?:\\r?\\n)?`, 'g'))];
  for (const m of blocks) for (const l of m[1]!.split(/\r?\n/)) if (l.trim()) lines.add(l.trim());
  for (const p of paths) lines.add(`/${p}/`);
  const block = `${begin}\n${[...lines].sort().join('\n')}\n${end}\n`;
  // The first block is rewritten where it stands; any later copy is dropped.
  let first = true;
  const next = blocks.length
    ? current.replace(new RegExp(`${literal(begin)}\\r?\\n[\\s\\S]*?${literal(end)}(?:\\r?\\n)?`, 'g'), () => {
        const out = first ? block : '';
        first = false;
        return out;
      })
    : `${current}${current && !current.endsWith('\n') ? '\n' : ''}${block}`;
  await writeFile(path, next, 'utf8');
}

import { readFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

export type SkillAgent = 'claude-code' | 'codex' | 'opencode' | 'gemini';

/**
 * SK-02: one folder an agent CLI loads skills from. `nested` folders hold skills more than one level down (Claude
 * Code's synced skills in `~/.claude/skills/synced/<id>/<name>`, Codex's built-in ones in `~/.codex/skills/.system`);
 * a skill found below the top level is read only by `nested.readBy`.
 */
export interface SkillSource {
  dir: string;
  label: string;
  readBy: SkillAgent[];
  nested?: { depth: number; readBy: SkillAgent[] };
}

const within = (base: string, dir: string): string | null => {
  const rel = relative(base, dir);
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel.split(sep).join('/') : null;
};

const labelFor = (home: string, dir: string, repoRoot: string | null): string => {
  const inRepo = repoRoot ? within(repoRoot, dir) : null;
  if (inRepo) return inRepo;
  const inHome = within(home, dir);
  return inHome ? `~/${inHome}` : dir;
};

/**
 * Every folder the four CLIs read skills from, in the repository and for the user (verified, docs/DECISIONS.md
 * "Skills folders"). Pure: Claude Code plugin folders come from `claudePluginSkillDirs`.
 */
export function skillSources(home: string, repoRoot: string | null, codexHome: string | null): SkillSource[] {
  const out: SkillSource[] = [];
  const add = (dir: string, readBy: SkillAgent[], nested?: SkillSource['nested']) =>
    out.push({ dir, label: labelFor(home, dir, repoRoot), readBy, ...(nested ? { nested } : {}) });
  if (repoRoot) {
    add(join(repoRoot, '.claude', 'skills'), ['claude-code', 'opencode']);
    add(join(repoRoot, '.agents', 'skills'), ['codex', 'opencode', 'gemini']);
    add(join(repoRoot, '.opencode', 'skills'), ['opencode']);
    add(join(repoRoot, '.gemini', 'skills'), ['gemini']);
  }
  add(join(home, '.claude', 'skills'), ['claude-code', 'opencode'], { depth: 2, readBy: ['claude-code'] });
  add(join(home, '.agents', 'skills'), ['codex', 'opencode', 'gemini']);
  add(join(codexHome ?? join(home, '.codex'), 'skills'), ['codex'], { depth: 1, readBy: ['codex'] });
  add(join(home, '.config', 'opencode', 'skills'), ['opencode']);
  add(join(home, '.gemini', 'skills'), ['gemini']);
  return out;
}

/**
 * Claude Code plugins' skill folders, from `~/.claude/plugins/installed_plugins.json` (version 2: plugin key to a list
 * of installs with `installPath`, and `projectPath` for a project-scoped one). A project-scoped install counts only in
 * its own repository. A missing or unreadable file means no plugins.
 */
export async function claudePluginSkillDirs(home: string, repoRoot: string | null): Promise<SkillSource[]> {
  const text = await readFile(join(home, '.claude', 'plugins', 'installed_plugins.json'), 'utf8').catch(() => null);
  if (!text) return [];
  let plugins: unknown;
  try {
    plugins = (JSON.parse(text) as { plugins?: unknown }).plugins;
  } catch {
    return [];
  }
  if (!plugins || typeof plugins !== 'object') return [];
  const out: SkillSource[] = [];
  const seen = new Set<string>();
  for (const [key, installs] of Object.entries(plugins as Record<string, unknown>)) {
    if (!Array.isArray(installs)) continue;
    for (const install of installs as ({ installPath?: unknown; projectPath?: unknown } | null)[]) {
      if (typeof install?.installPath !== 'string' || !isAbsolute(install.installPath)) continue;
      if (typeof install.projectPath === 'string' && (!repoRoot || resolve(install.projectPath) !== resolve(repoRoot))) continue;
      const dir = join(install.installPath, 'skills');
      if (seen.has(dir)) continue;
      seen.add(dir);
      out.push({ dir, label: `Claude Code plugin ${key.split('@')[0]}`, readBy: ['claude-code'] });
    }
  }
  return out;
}

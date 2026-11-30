import { basename } from './model.ts';

/**
 * RV-18: dependency manifests, read with small line scanners (no TOML or XML library) so a malformed file never
 * throws: package.json is JSON and is the one format that can fail to read. Lockfiles are never parsed.
 */

export type Ecosystem = 'npm' | 'python' | 'cargo' | 'go' | 'dotnet';
export type DependencySource = 'registry' | 'git' | 'url' | 'file';

export interface Dependency {
  name: string;
  /** The version or requirement as written, or the source for non-registry dependencies; '' when none. */
  version: string;
  source: DependencySource;
}

export interface Manifest {
  ecosystem: Ecosystem;
  /** Keyed by the name as the ecosystem compares it (Python names are normalised). */
  deps: Map<string, Dependency>;
  /** npm scripts; empty elsewhere. */
  scripts: Map<string, string>;
}

export type ManifestResult = { ok: true; manifest: Manifest } | { ok: false; error: string };

/** Which ecosystem a manifest file belongs to, or null for any other file. */
export function manifestEcosystem(path: string): Ecosystem | null {
  const name = basename(path);
  if (name === 'package.json') return 'npm';
  if (name === 'requirements.txt' || /^requirements[-_.][\w.-]*\.txt$/.test(name) || name === 'pyproject.toml') return 'python';
  if (name === 'Cargo.toml') return 'cargo';
  if (name === 'go.mod') return 'go';
  if (/\.csproj$/i.test(name)) return 'dotnet';
  return null;
}

export function parseManifest(path: string, text: string): ManifestResult {
  const name = basename(path);
  const eco = manifestEcosystem(path);
  if (!eco) return { ok: false, error: `${name} is not a manifest` };
  if (eco === 'npm') return parsePackageJson(name, text);
  const manifest: Manifest = { ecosystem: eco, deps: new Map(), scripts: new Map() };
  if (name === 'pyproject.toml') parsePyproject(text, manifest);
  else if (eco === 'python') parseRequirements(text, manifest);
  else if (eco === 'cargo') parseCargo(text, manifest);
  else if (eco === 'go') parseGoMod(text, manifest);
  else parseCsproj(text, manifest);
  return { ok: true, manifest };
}

// ------------------------------------------------------------------------------------------------ npm

const NPM_SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'] as const;

/** Where an npm version spec points: a registry range, a Git repository, a URL or a local path. */
export function npmSource(spec: string): DependencySource {
  const s = spec.trim();
  if (/^(?:git\+|git:\/\/|github:|gitlab:|bitbucket:|gist:)/i.test(s)) return 'git';
  if (/^https?:\/\//i.test(s)) return /\.git(?:#.*)?$/i.test(s) ? 'git' : 'url';
  if (/^(?:file:|link:|portal:|\.{0,2}\/)/i.test(s)) return 'file';
  // "user/repo" or "user/repo#ref" is GitHub shorthand.
  if (/^[\w.-]+\/[\w.-]+(?:#.*)?$/.test(s) && !s.startsWith('@')) return 'git';
  return 'registry';
}

function parsePackageJson(name: string, text: string): ManifestResult {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, error: `Could not read ${name}` };
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) return { ok: false, error: `Could not read ${name}` };
  const obj = json as Record<string, unknown>;
  const manifest: Manifest = { ecosystem: 'npm', deps: new Map(), scripts: new Map() };
  for (const section of NPM_SECTIONS) {
    const deps = obj[section];
    if (!deps || typeof deps !== 'object') continue;
    for (const [dep, spec] of Object.entries(deps as Record<string, unknown>)) {
      if (typeof spec !== 'string' || manifest.deps.has(dep)) continue;
      manifest.deps.set(dep, { name: dep, version: spec, source: npmSource(spec) });
    }
  }
  const scripts = obj.scripts;
  if (scripts && typeof scripts === 'object') {
    for (const [k, v] of Object.entries(scripts as Record<string, unknown>)) if (typeof v === 'string') manifest.scripts.set(k, v);
  }
  return { ok: true, manifest };
}

// ------------------------------------------------------------------------------------------------ Python

/** PEP 503: names compare case-insensitively with runs of `-`, `_` and `.` as one `-`. */
export const pythonName = (name: string) => name.toLowerCase().replace(/[-_.]+/g, '-');

/** One PEP 508 requirement (`name[extra]>=1; marker` or `name @ url`), or null for anything else. */
export function pep508(line: string): Dependency | null {
  const s = line.split(';')[0]!.trim();
  const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*(.*)$/.exec(s);
  if (!m) return null;
  const rest = m[2]!.trim();
  if (rest.startsWith('@')) {
    const url = rest.slice(1).trim();
    return { name: m[1]!, version: url, source: /^git\+/i.test(url) ? 'git' : /^file:/i.test(url) ? 'file' : 'url' };
  }
  return { name: m[1]!, version: rest.replace(/^\(|\)$/g, '').trim(), source: 'registry' };
}

function parseRequirements(text: string, m: Manifest) {
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\s+#.*$/, '').replace(/^#.*$/, '').trim();
    if (!line) continue;
    if (/^(?:-e|--editable)\s+/.test(line)) {
      const target = line.replace(/^(?:-e|--editable)\s+/, '');
      const egg = /#egg=([A-Za-z0-9._-]+)/.exec(target)?.[1];
      const name = egg ?? target;
      m.deps.set(pythonName(name), { name, version: target, source: /^git\+/i.test(target) ? 'git' : /^https?:/i.test(target) ? 'url' : 'file' });
      continue;
    }
    if (line.startsWith('-')) continue; // -r, -c, --index-url and other options
    if (/^(?:git\+|https?:\/\/)/i.test(line)) {
      const name = /#egg=([A-Za-z0-9._-]+)/.exec(line)?.[1] ?? line;
      m.deps.set(pythonName(name), { name, version: line, source: /^git\+/i.test(line) ? 'git' : 'url' });
      continue;
    }
    const dep = pep508(line);
    if (dep) m.deps.set(pythonName(dep.name), dep);
  }
}

/** The quoted strings of a TOML array that may span lines, starting at `start` (the line with `[`). */
function tomlArray(lines: string[], start: number): { items: string[]; end: number } {
  let body = '';
  let end = lines.length - 1;
  for (let i = start; i < lines.length; i++) {
    // Strings first, so brackets and # inside them (extras, URLs) never count.
    const line = lines[i]!;
    body += `${i === start ? line.slice(line.indexOf('[') + 1) : line}\n`;
    const bare = body.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '').replace(/#.*$/gm, '');
    if ((bare.match(/\[/g) ?? []).length < (bare.match(/\]/g) ?? []).length) {
      end = i;
      break;
    }
  }
  const items = [...body.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)].map((m) => m[1] ?? m[2] ?? '');
  return { items, end };
}

/** `{ version = "1", git = "..." }` as a dependency's version and source. */
function tomlInline(name: string, value: string): Dependency {
  const field = (k: string) => new RegExp(`\\b${k}\\s*=\\s*["']([^"']*)["']`).exec(value)?.[1];
  const git = field('git');
  if (git) return { name, version: git, source: 'git' };
  const path = field('path');
  if (path) return { name, version: path, source: 'file' };
  const url = field('url');
  if (url) return { name, version: url, source: 'url' };
  return { name, version: field('version') ?? '', source: 'registry' };
}

function parsePyproject(text: string, m: Manifest) {
  const lines = text.split('\n');
  let section = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    const header = /^\[([^\]]+)\]\s*(?:#.*)?$/.exec(line);
    if (header) {
      section = header[1]!.trim();
      continue;
    }
    const kv = /^([A-Za-z0-9_.-]+|"[^"]+")\s*=\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1]!.replace(/"/g, '');
    const value = kv[2]!.trim();
    const pep = (section === 'project' && key === 'dependencies') || section === 'project.optional-dependencies' || section === 'dependency-groups';
    if (pep && value.startsWith('[')) {
      const { items, end } = tomlArray(lines, i);
      i = end;
      for (const item of items) {
        const dep = pep508(item);
        if (dep) m.deps.set(pythonName(dep.name), dep);
      }
      continue;
    }
    if (/^tool\.poetry\.(?:dev-)?dependencies$|^tool\.poetry\.group\.[^.]+\.dependencies$/.test(section) && key !== 'python') {
      const dep = value.startsWith('{') ? tomlInline(key, value) : { name: key, version: value.replace(/^["']|["']$/g, ''), source: 'registry' as const };
      m.deps.set(pythonName(key), dep);
    }
  }
}

// ------------------------------------------------------------------------------------------------ Cargo

const CARGO_SECTION = /^(?:workspace\.)?(?:target\..+\.)?(?:dev-|build-)?dependencies$/;

function parseCargo(text: string, m: Manifest) {
  const lines = text.split('\n');
  let section = '';
  /** A `[dependencies.name]` table collects its keys until the next header. */
  let table: { name: string; body: string } | null = null;
  const flush = () => {
    if (table) m.deps.set(table.name, tomlInline(table.name, table.body));
    table = null;
  };
  for (const raw of lines) {
    const line = raw.replace(/\s+#.*$/, '').trim();
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header) {
      flush();
      section = header[1]!.trim();
      const dotted = /^((?:workspace\.)?(?:target\..+\.)?(?:dev-|build-)?dependencies)\.([A-Za-z0-9_-]+)$/.exec(section);
      if (dotted) table = { name: dotted[2]!, body: '' };
      continue;
    }
    if (table) {
      table.body += ` ${line}`;
      continue;
    }
    if (!CARGO_SECTION.test(section)) continue;
    const kv = /^([A-Za-z0-9_-]+)\s*=\s*(.+)$/.exec(line);
    if (!kv) continue;
    const value = kv[2]!.trim();
    m.deps.set(kv[1]!, value.startsWith('{') ? tomlInline(kv[1]!, value) : { name: kv[1]!, version: value.replace(/^["']|["']$/g, ''), source: 'registry' });
  }
  flush();
}

// ------------------------------------------------------------------------------------------------ Go

function parseGoMod(text: string, m: Manifest) {
  let block: 'require' | 'replace' | null = null;
  const replaced = new Map<string, string>();
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\/\/.*$/, '').trim();
    if (!line) continue;
    if (block && line === ')') {
      block = null;
      continue;
    }
    const open = /^(require|replace)\s*\($/.exec(line);
    if (open) {
      block = open[1] as 'require' | 'replace';
      continue;
    }
    const single = /^(require|replace)\s+(.+)$/.exec(line);
    const kind = single ? (single[1] as 'require' | 'replace') : block;
    const body = single ? single[2]! : block ? line : null;
    if (!kind || !body) continue;
    if (kind === 'require') {
      const [mod, version = ''] = body.split(/\s+/);
      if (mod) m.deps.set(mod, { name: mod, version, source: 'registry' });
    } else {
      const [from = '', to = ''] = body.split('=>').map((s) => s.trim());
      const mod = from.split(/\s+/)[0];
      if (mod) replaced.set(mod, to);
    }
  }
  for (const [mod, to] of replaced) {
    const target = to.split(/\s+/)[0] ?? '';
    const local = /^(?:\.{1,2}\/|\/|[A-Za-z]:)/.test(target);
    const dep = m.deps.get(mod) ?? { name: mod, version: '', source: 'registry' as const };
    m.deps.set(mod, local ? { ...dep, version: target, source: 'file' } : { ...dep, version: to.split(/\s+/)[1] ?? dep.version });
  }
}

// ------------------------------------------------------------------------------------------------ .NET

function parseCsproj(text: string, m: Manifest) {
  for (const tag of text.matchAll(/<PackageReference\b([^>]*?)(\/>|>([\s\S]*?)<\/PackageReference>)/g)) {
    const attrs = tag[1]!;
    const name = /\b(?:Include|Update)\s*=\s*"([^"]+)"/.exec(attrs)?.[1];
    if (!name) continue;
    const version = /\bVersion\s*=\s*"([^"]*)"/.exec(attrs)?.[1] ?? /<Version>([^<]*)<\/Version>/.exec(tag[3] ?? '')?.[1] ?? '';
    m.deps.set(name.toLowerCase(), { name, version, source: 'registry' });
  }
}

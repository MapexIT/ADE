import { manifestEcosystem, parseManifest, pythonName, type Dependency, type Ecosystem, type Manifest, type ManifestResult } from '../manifests.ts';
import { basename, dirname, escapeRe, findLine, folderLabel, lockfileEcosystem, type Detector, type DetectorContext, type RawFinding, type SensitiveFile } from '../model.ts';

/**
 * RV-18 Dependencies: packages added, removed or re-versioned in npm, Python, Cargo, Go and .NET manifests, each
 * marked new to the repository or already used in it; sources that are not a registry; install scripts; and a
 * lockfile changed without its manifest or the reverse. Lockfiles are compared by presence only.
 */

const INSTALL_SCRIPTS = ['preinstall', 'install', 'postinstall', 'prepare', 'prepublish'];
const SOURCE_WORDS = { git: 'a Git repository', url: 'a web address', file: 'a local path', registry: 'the registry' } as const;
const MAX_SCRIPT = 120;

const parsed = new WeakMap<SensitiveFile, { old: ManifestResult | null; now: ManifestResult | null }>();

/** Both sides of a changed manifest, parsed once and shared by the dependency and automation detectors. */
export function manifestSides(file: SensitiveFile): { old: ManifestResult | null; now: ManifestResult | null } {
  const hit = parsed.get(file);
  if (hit) return hit;
  const out = {
    old: file.oldText !== null ? parseManifest(file.oldPath ?? file.path, file.oldText) : null,
    now: file.newText !== null ? parseManifest(file.path, file.newText) : null,
  };
  parsed.set(file, out);
  return out;
}

const empty = (ecosystem: Ecosystem): Manifest => ({ ecosystem, deps: new Map(), scripts: new Map() });

/** The key `usedInBase` is built with: ecosystem and the name as that ecosystem compares it. */
export function dependencyKey(ecosystem: Ecosystem, name: string): string {
  const n = ecosystem === 'python' ? pythonName(name) : ecosystem === 'dotnet' ? name.toLowerCase() : name;
  return `${ecosystem}:${n}`;
}

/** The line that names a dependency, in any of the formats. */
function depLine(text: string | null, name: string): number | null {
  const n = escapeRe(name);
  const re = new RegExp(`(?:^|["'\\s<=])${n}(?:["'\\s\\[=<>~!^@;,]|$)`, 'i');
  return findLine(text, (l) => re.test(l) && !/^\s*(?:#|\/\/)/.test(l));
}

const short = (s: string) => (s.length > MAX_SCRIPT ? `${s.slice(0, MAX_SCRIPT - 1)}…` : s);
const versionText = (d: Dependency) => (d.source === 'registry' ? (d.version ? ` ${d.version}` : '') : '');

function usedText(ctx: DetectorContext, key: string, dir: string): { used: boolean; text: string } {
  const dirs = (ctx.usedInBase.get(key) ?? []).filter((d, i, all) => all.indexOf(d) === i);
  if (!dirs.length) return { used: false, text: ctx.usedCut ? 'not found in the manifests ADE read' : 'new to this repository' };
  const others = dirs.filter((d) => d !== dir);
  const first = folderLabel((others[0] ?? dirs[0])!);
  const more = dirs.length > 1 ? ` and ${dirs.length - 1} more` : '';
  return { used: true, text: `already used in ${first}${more}` };
}

function compareManifest(file: SensitiveFile, ctx: DetectorContext, out: RawFinding[]): boolean {
  const ecosystem = manifestEcosystem(file.path)!;
  const name = basename(file.path);
  const dir = dirname(file.path);
  const sides = manifestSides(file);
  if (sides.now && !sides.now.ok) {
    out.push({
      category: 'dependencies',
      kind: 'manifest-unreadable',
      weight: 'look',
      path: file.path,
      line: null,
      title: sides.now.error,
      detail: 'Its dependencies were not compared. Look at the diff yourself.',
      subject: name,
      content: 'unreadable',
      terms: [name],
    });
    return false;
  }
  const before = sides.old?.ok ? sides.old.manifest : empty(ecosystem);
  const after = sides.now?.ok ? sides.now.manifest : empty(ecosystem);
  let changed = false;
  const base = { category: 'dependencies' as const, path: file.path };
  for (const [key, dep] of after.deps) {
    const prev = before.deps.get(key);
    const lookup = ecosystem === 'npm' && dep.source === 'registry' ? dep.name : null;
    const install = { ecosystem, name: dep.name };
    if (!prev) {
      changed = true;
      const used = usedText(ctx, dependencyKey(ecosystem, dep.name), dir);
      const offRegistry = dep.source !== 'registry';
      out.push({
        ...base,
        kind: 'dependency-added',
        weight: offRegistry || !used.used ? 'close' : 'look',
        line: depLine(file.newText, dep.name),
        title: offRegistry
          ? `Adds dependency ${dep.name} from ${SOURCE_WORDS[dep.source]}, not a registry`
          : `Adds dependency ${dep.name}${versionText(dep)}, ${used.text}`,
        detail: offRegistry ? `Source: ${short(dep.version)}. ${capital(used.text)}.` : null,
        subject: dep.name,
        content: `${dep.version}|${dep.source}`,
        terms: [dep.name],
        install,
        lookup: !used.used ? lookup : null,
      });
      continue;
    }
    if (prev.version === dep.version && prev.source === dep.source) continue;
    changed = true;
    const offRegistry = dep.source !== 'registry' && prev.source === 'registry';
    out.push({
      ...base,
      kind: 'dependency-changed',
      weight: offRegistry ? 'close' : 'look',
      line: depLine(file.newText, dep.name),
      title: offRegistry
        ? `Moves dependency ${dep.name} to ${SOURCE_WORDS[dep.source]}, not a registry`
        : `Changes dependency ${dep.name} from ${prev.version || 'no version'} to ${dep.version || 'no version'}`,
      detail: offRegistry ? `Source: ${short(dep.version)}.` : null,
      subject: dep.name,
      content: `${prev.version}|${dep.version}|${dep.source}`,
      terms: [dep.name],
      install,
      lookup: null,
    });
  }
  for (const [key, dep] of before.deps) {
    if (after.deps.has(key)) continue;
    changed = true;
    out.push({
      ...base,
      kind: 'dependency-removed',
      weight: 'look',
      line: null,
      oldLine: depLine(file.oldText, dep.name),
      title: `Removes dependency ${dep.name}`,
      detail: null,
      subject: dep.name,
      content: dep.version,
      terms: [dep.name],
    });
  }
  for (const script of INSTALL_SCRIPTS) {
    const cmd = after.scripts.get(script);
    if (cmd === undefined || before.scripts.get(script) === cmd) continue;
    const isNew = !before.scripts.has(script);
    out.push({
      ...base,
      kind: 'install-script',
      weight: 'close',
      line: findLine(file.newText, (l) => new RegExp(`"${script}"\\s*:`).test(l)),
      title: `${isNew ? 'Adds' : 'Changes'} the ${script} script in ${name}: ${short(cmd)}`,
      detail: 'It runs by itself when someone installs the packages.',
      subject: script,
      content: cmd,
      terms: [script],
    });
  }
  return changed;
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** True when `child` is `dir` or a folder inside it. */
const within = (child: string, dir: string) => !dir || child === dir || child.startsWith(`${dir}/`);

export const dependenciesDetector: Detector = {
  category: 'dependencies',
  detect(ctx) {
    const out: RawFinding[] = [];
    /** Manifests whose dependencies changed, by ecosystem and folder. */
    const manifestsChanged: { ecosystem: string; dir: string; path: string }[] = [];
    /** Any changed manifest at all (a lockfile can follow a version bump of the package itself). */
    const manifestsTouched: { ecosystem: string; dir: string }[] = [];
    for (const file of ctx.files) {
      const ecosystem = manifestEcosystem(file.path) ?? (file.oldPath ? manifestEcosystem(file.oldPath) : null);
      if (!ecosystem || file.binary) continue;
      manifestsTouched.push({ ecosystem, dir: dirname(file.path) });
      if (compareManifest(file, ctx, out) && basename(file.path) !== 'requirements.txt' && !/^requirements/.test(basename(file.path))) {
        manifestsChanged.push({ ecosystem, dir: dirname(file.path), path: file.path });
      }
    }
    const changedLocks = ctx.files.filter((f) => lockfileEcosystem(f.path));
    for (const lock of changedLocks) {
      const eco = lockfileEcosystem(lock.path)!;
      const dir = dirname(lock.path);
      if (manifestsTouched.some((m) => m.ecosystem === eco && within(m.dir, dir))) continue;
      out.push({
        category: 'dependencies',
        kind: 'lockfile-only',
        weight: 'look',
        path: lock.path,
        line: null,
        title: `${basename(lock.path)} ${lock.status === 'added' ? 'was added' : lock.status === 'deleted' ? 'was deleted' : 'changed'}, but no manifest beside it did`,
        detail: 'Locked versions can change what installs without any visible dependency change. ADE does not read lockfiles.',
        subject: basename(lock.path),
        content: `${lock.status}|${lock.newSha}`,
        terms: [basename(lock.path)],
      });
    }
    for (const m of manifestsChanged) {
      const locks = ctx.lockfiles.filter((l) => lockfileEcosystem(l) === m.ecosystem && within(m.dir, dirname(l)));
      if (!locks.length || changedLocks.some((l) => locks.includes(l.path))) continue;
      out.push({
        category: 'dependencies',
        kind: 'manifest-without-lockfile',
        weight: 'look',
        path: m.path,
        line: null,
        title: `Dependencies in ${basename(m.path)} changed, but ${basename(locks[0]!)} did not`,
        detail: 'The next install may resolve different versions from the ones the agent tested with.',
        subject: basename(m.path),
        content: locks.join(','),
        terms: [],
      });
    }
    return out;
  },
};

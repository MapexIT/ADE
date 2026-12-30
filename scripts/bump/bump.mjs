/** Pure parts of `pnpm bump`: the next number and the changelog. Kept apart from run.mjs so they are tested without files. */

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;

/** Semantic versioning: major for a break, minor for a feature, patch for fixes only. */
export function nextVersion(version, part) {
  const m = VERSION.exec(version);
  if (!m) throw new Error(`"${version}" is not a version like 1.2.3.`);
  const [major, minor, patch] = m.slice(1).map(Number);
  if (part === 'major') return `${major + 1}.0.0`;
  if (part === 'minor') return `${major}.${minor + 1}.0`;
  if (part === 'patch') return `${major}.${minor}.${patch + 1}`;
  throw new Error('Say what to raise: major, minor or patch.');
}

/** Gives what is under "Unreleased" the version and date, and opens an empty "Unreleased" above it. */
export function releaseChangelog(text, version, date) {
  const head = '## Unreleased\n';
  const at = text.indexOf(head);
  if (at < 0) throw new Error('CHANGELOG.md has no "## Unreleased" heading.');
  const rest = text.slice(at + head.length);
  const end = rest.indexOf('\n## ');
  const notes = (end < 0 ? rest : rest.slice(0, end)).trim();
  if (!notes) throw new Error('Write what changed under "## Unreleased" in CHANGELOG.md first.');
  return `${text.slice(0, at)}${head}\n## ${version} - ${date}\n\n${notes}\n${end < 0 ? '' : rest.slice(end)}`;
}

/** Replaces exactly one occurrence, or stops: a file that changed shape must not be bumped halfway. */
export function replaceOnce(text, from, to) {
  if (text.split(from).length !== 2) throw new Error(`Expected "${from}" exactly once.`);
  return text.replace(from, () => to);
}

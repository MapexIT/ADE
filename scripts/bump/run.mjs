/** `pnpm bump major|minor|patch`: raises ADE's version everywhere it is written. Commits nothing. */
import { readFileSync, writeFileSync } from 'node:fs';
import { nextVersion, releaseChangelog, replaceOnce } from './bump.mjs';

const root = new URL('../../', import.meta.url);
const read = (file) => readFileSync(new URL(file, root), 'utf8');

try {
  const { version } = JSON.parse(read('apps/desktop/package.json'));
  const next = nextVersion(version, process.argv[2]);
  const inPackage = (t) => replaceOnce(t, `"version": "${version}"`, `"version": "${next}"`);
  // Every new text is made before the first file is written.
  const files = [
    ['package.json', inPackage],
    ['apps/desktop/package.json', inPackage],
    ['packages/contracts/src/version.ts', (t) => replaceOnce(t, `'${version}'`, `'${next}'`)],
    ['CHANGELOG.md', (t) => releaseChangelog(t, next, new Date().toISOString().slice(0, 10))],
  ].map(([file, change]) => [file, change(read(file))]);
  for (const [file, text] of files) writeFileSync(new URL(file, root), text);
  console.log(`${version} -> ${next}`);
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_VERSION } from '../../packages/contracts/src/version.ts';
// @ts-expect-error -- plain JavaScript, no types
import { nextVersion, releaseChangelog, replaceOnce } from '../bump/bump.mjs';

const read = (file: string) => readFileSync(join(__dirname, '../..', file), 'utf8');

describe('PK-05 the version', () => {
  it('is the same everywhere, looks like X.Y.Z and heads the changelog', () => {
    expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    for (const file of ['package.json', 'apps/desktop/package.json']) expect((JSON.parse(read(file)) as { version: string }).version).toBe(APP_VERSION);
    expect([...read('CHANGELOG.md').matchAll(/^## (\d\S*)/gm)][0]?.[1]).toBe(APP_VERSION);
  });

  it('raises one part and starts the lower ones again', () => {
    expect(nextVersion('1.2.3', 'patch')).toBe('1.2.4');
    expect(nextVersion('1.2.9', 'minor')).toBe('1.3.0');
    expect(nextVersion('0.9.9', 'major')).toBe('1.0.0');
    expect(() => nextVersion('1.2', 'patch')).toThrow('not a version');
    expect(() => nextVersion('1.2.3', undefined)).toThrow('major, minor or patch');
  });

  it('dates what is unreleased and refuses an empty entry', () => {
    const before = '# Changelog\n\n## Unreleased\n\n- New thing.\n\n## 0.1.0 - 2026-01-01\n\n- First.\n';
    const after = '# Changelog\n\n## Unreleased\n\n## 0.2.0 - 2026-02-02\n\n- New thing.\n\n## 0.1.0 - 2026-01-01\n\n- First.\n';
    expect(releaseChangelog(before, '0.2.0', '2026-02-02')).toBe(after);
    expect(() => releaseChangelog(after, '0.3.0', '2026-03-03')).toThrow('Write what changed');
  });

  it('stops when a file does not hold the version exactly once', () => {
    expect(replaceOnce('a 1 b', '1', '2')).toBe('a 2 b');
    expect(() => replaceOnce('1 1', '1', '2')).toThrow('exactly once');
    expect(() => replaceOnce('', '1', '2')).toThrow('exactly once');
  });
});

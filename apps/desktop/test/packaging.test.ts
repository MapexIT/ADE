import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const config = parse(readFileSync(new URL('../electron-builder.yml', import.meta.url), 'utf8')) as { deb?: { depends?: string[] } };

describe('PK-01 installers', () => {
  it('the .deb still depends on the libraries Electron needs when it adds git', () => {
    // app-builder-lib 26 (FpmTarget.getDefaultDepends) uses this list for deb only when `depends` is not set.
    const electronDefaults = ['libgtk-3-0', 'libnotify4', 'libnss3', 'libxss1', 'libxtst6', 'xdg-utils', 'libatspi2.0-0', 'libuuid1', 'libsecret-1-0'];
    expect(config.deb?.depends).toEqual(expect.arrayContaining([...electronDefaults, 'git']));
  });
});

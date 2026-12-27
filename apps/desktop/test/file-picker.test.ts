import { describe, expect, it } from 'vitest';
import { pickFiles } from '../src/renderer/src/lib/file-picker.ts';

describe('ED-01 Go to file', () => {
  it('searches every file of a large repository, not only the first 5,000', () => {
    const paths = Array.from({ length: 20_000 }, (_, i) => `src/module-${String(i).padStart(5, '0')}/index.ts`);
    paths.push('zz/deep/ÜberPanel.tsx');
    const started = Date.now();
    expect(pickFiles(paths, 'ÜberPanel')).toEqual(['zz/deep/ÜberPanel.tsx']);
    expect(pickFiles(paths, 'module-19999/index')[0]).toBe('src/module-19999/index.ts');
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('shows the first rows with no search and the best match first', () => {
    expect(pickFiles(['a.ts', 'b.ts', 'c.ts'], '', 2)).toEqual(['a.ts', 'b.ts']);
    expect(pickFiles(['src/other/app.test.ts', 'app.ts'], 'app.ts')[0]).toBe('app.ts');
    expect(pickFiles(['node_modules/a/index.ts', 'src/index.ts'], 'index')[0]).toBe('src/index.ts');
    expect(pickFiles(['node_modules/a/node_modules/zod/package.json', 'node_modules/zod/package.json'], 'Zod/package')[0]).toBe('node_modules/zod/package.json');
    expect(pickFiles(['a.ts'], 'nothing-like-it')).toEqual([]);
  });
});

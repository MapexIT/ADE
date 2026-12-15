import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { fileUri } from '../src/renderer/src/lib/format.ts';

describe('ST-03 an attached file names where it is', () => {
  it('gives the absolute file URI of a worktree file on Linux and Windows', () => {
    expect(fileUri('/home/me/.ade/wt/src/a.ts')).toBe('file:///home/me/.ade/wt/src/a.ts');
    expect(fileUri('C:\\Users\\Máté\\wt\\src\\a b.ts')).toBe('file:///C:/Users/M%C3%A1t%C3%A9/wt/src/a%20b.ts');
    expect(fileUri('\\\\server\\share\\wt\\a.ts')).toBe('file://server/share/wt/a.ts');
  });

  it('encodes characters a URI cannot hold as they are', () => {
    expect(fileUri('/w/100% [draft] #1?.md')).toBe('file:///w/100%25%20%5Bdraft%5D%20%231%3F.md');
  });

  it('matches what Node makes of the same path on this platform', () => {
    const path = process.platform === 'win32' ? 'C:\\w\\src\\a b.ts' : '/w/src/a b.ts';
    expect(fileUri(path)).toBe(pathToFileURL(path).href);
  });
});

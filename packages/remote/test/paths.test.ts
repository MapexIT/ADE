import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeHostSegment, encodeHostSegment, fromVirtual, hostRoot, parseVirtual, toVirtual } from '../src/paths.ts';

describe('stand-in paths (HI-17)', () => {
  it('encodes hosts reversibly with only file-name-safe characters', () => {
    for (const h of ['devbox', 'me@devbox:2222', 'me@[::1]:22', 'build-01.example.com', 'ü@x']) {
      const seg = encodeHostSegment(h);
      expect(seg).toMatch(/^[A-Za-z0-9._~-]+$/);
      expect(decodeHostSegment(seg)).toBe(h);
    }
    expect(encodeHostSegment('me@devbox:2222')).toBe('me~40devbox~3a2222');
  });

  for (const [name, p, base] of [
    ['posix', path.posix, '/home/u/.config/ADE/remote-hosts'],
    ['win32', path.win32, 'C:\\Users\\u\\AppData\\Roaming\\ADE\\remote-hosts'],
  ] as const) {
    it(`maps remote paths both ways on ${name}`, () => {
      const v = toVirtual(base, 'me@devbox', '/home/me/my project/../app', p);
      expect(v).toBe(p.join(base, 'me~40devbox', 'home', 'me', 'app'));
      expect(parseVirtual(base, v, p)).toEqual({ destination: 'me@devbox', remotePath: '/home/me/app' });
      expect(parseVirtual(base, p.join(v, 'src', 'a.ts'), p)?.remotePath).toBe('/home/me/app/src/a.ts');
      expect(fromVirtual(hostRoot(base, 'me@devbox', p), hostRoot(base, 'me@devbox', p), p)).toBe('/');
      expect(parseVirtual(base, p.join(base, '..', 'other'), p)).toBeNull();
      expect(parseVirtual(base, 'relative/path', p)).toBeNull();
      expect(fromVirtual(hostRoot(base, 'devbox', p), p.join(base, 'other', 'x'), p)).toBeNull();
      // A Windows machine standing in for the remote side (tests): the drive is its own segment.
      const w = toVirtual(base, 'local', 'C:\\Temp\\repo', p);
      expect(parseVirtual(base, w, p)).toEqual({ destination: 'local', remotePath: 'C:/Temp/repo' });
    });
  }

  it('refuses a relative remote path', () => {
    expect(() => toVirtual('/b', 'h', 'home/me')).toThrow(/absolute/);
  });
});

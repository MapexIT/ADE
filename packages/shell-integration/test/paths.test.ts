import { describe, expect, it } from 'vitest';
import { isSameOrInside, normaliseShellPath } from '../src/paths.ts';
import { fileUrlToPath } from '../src/parser.ts';

describe('normaliseShellPath (SM-13)', () => {
  it.each([
    ['C:/Users/dev/repo', 'C:\\Users\\dev\\repo'],
    ['c:/Users/dev/repo/', 'C:\\Users\\dev\\repo'],
    ['/c/Users/dev/repo', 'C:\\Users\\dev\\repo'],
    ['/d', 'D:\\'],
    ['/c/', 'C:\\'],
    ['C:', 'C:\\'],
    ['/cygdrive/e/work', 'E:\\work'],
    ['//server/share/x', '\\\\server\\share\\x'],
    ['C:\\Users\\dev', 'C:\\Users\\dev'],
  ])('turns %j into %j on Windows', (input, expected) => {
    expect(normaliseShellPath(input, 'win32')).toBe(expected);
  });

  it('leaves MSYS paths it cannot map alone on Windows', () => {
    expect(normaliseShellPath('/home/dev', 'win32')).toBe('/home/dev');
    expect(normaliseShellPath('/tmp', 'win32')).toBe('/tmp');
  });

  it('leaves paths alone on Linux', () => {
    expect(normaliseShellPath('/c/Users/dev', 'linux')).toBe('/c/Users/dev');
    expect(normaliseShellPath('/home/dev/repo/', 'linux')).toBe('/home/dev/repo/');
  });
});

describe('isSameOrInside', () => {
  it('compares Windows paths case-insensitively and in any form', () => {
    expect(isSameOrInside('/c/users/Dev/Repo/src', 'C:\\Users\\dev\\repo', 'win32')).toBe(true);
    expect(isSameOrInside('C:/Users/dev/repo', 'C:\\Users\\dev\\repo\\', 'win32')).toBe(true);
    expect(isSameOrInside('C:\\Users\\dev\\repo2', 'C:\\Users\\dev\\repo', 'win32')).toBe(false);
    expect(isSameOrInside('D:\\Users\\dev\\repo', 'C:\\Users\\dev\\repo', 'win32')).toBe(false);
  });

  it('is case-sensitive on Linux and needs a whole folder name', () => {
    expect(isSameOrInside('/home/dev/repo/src', '/home/dev/repo', 'linux')).toBe(true);
    expect(isSameOrInside('/home/dev/Repo', '/home/dev/repo', 'linux')).toBe(false);
    expect(isSameOrInside('/home/dev/repo-2', '/home/dev/repo', 'linux')).toBe(false);
  });

  it('never matches an empty folder or the Linux root', () => {
    expect(isSameOrInside('/home', '', 'linux')).toBe(false);
    expect(isSameOrInside('/home', '/', 'linux')).toBe(false);
  });
});

describe('UNC folders from PowerShell', () => {
  it('turns the folder PowerShell reports for a UNC path into the UNC path', () => {
    // ade.ps1 sends `file://localhost///server/share/x%20y` for \\server\share\x y (checked in Windows PowerShell 5.1).
    const reported = fileUrlToPath('file://localhost///server/share/x%20y');
    expect(normaliseShellPath(reported!, 'win32')).toBe('\\\\server\\share\\x y');
    expect(isSameOrInside(normaliseShellPath(reported!, 'win32'), '\\\\server\\share', 'win32')).toBe(true);
  });
});

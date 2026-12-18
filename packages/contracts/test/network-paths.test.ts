import { describe, expect, it } from 'vitest';
import { isDevicePath, isNetworkPath } from '../src/index.ts';

describe('UNC and device paths (hunt 7)', () => {
  it.each([
    ['\\\\server\\share\\x', true, false],
    ['//server/share/x', true, false],
    ['\\\\?\\C:\\x', true, true],
    ['\\\\.\\pipe\\x', true, true],
    ['//?/C:/x', true, true],
    ['C:\\repo\\x', false, false],
    ['C:/repo', false, false],
    ['\\repo', false, false],
    ['relative\\x', false, false],
  ])('%s on Windows: network %s, device %s', (p, network, device) => {
    expect(isNetworkPath(p, 'win32')).toBe(network);
    expect(isDevicePath(p, 'win32')).toBe(device);
  });

  it('means nothing on Linux, where // is the root folder', () => {
    expect(isNetworkPath('//server/share', 'linux')).toBe(false);
    expect(isDevicePath('//./x', 'linux')).toBe(false);
  });
});

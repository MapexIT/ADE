import { describe, expect, it } from 'vitest';
import { encodeMessage, LineDecoder } from '../src/rpc.ts';

describe('LineDecoder (HI-17)', () => {
  it('splits messages on newlines, across chunks, and keeps multi-byte characters whole', () => {
    const got: unknown[] = [];
    const noise: string[] = [];
    const d = new LineDecoder((m) => got.push(m), (l) => noise.push(l));
    const bytes = Buffer.from(encodeMessage({ id: 1, r: 'naïve 日本\nline' }) + encodeMessage({ ev: 'out', h: 'p1', d: 'AA==' }));
    for (let i = 0; i < bytes.length; i += 3) d.push(bytes.subarray(i, i + 3));
    expect(got).toEqual([{ id: 1, r: 'naïve 日本\nline' }, { ev: 'out', h: 'p1', d: 'AA==' }]);
    expect(noise).toEqual([]);
  });

  it('hands lines that are not JSON objects to the noise callback', () => {
    const got: unknown[] = [];
    const noise: string[] = [];
    const d = new LineDecoder((m) => got.push(m), (l) => noise.push(l));
    d.push(Buffer.from('Welcome to devbox\r\n[1,2]\n{"id":2,"r":null}\r\n{broken\n\n'));
    expect(got).toEqual([{ id: 2, r: null }]);
    expect(noise).toEqual(['Welcome to devbox', '[1,2]', '{broken']);
  });

  it('drops a line over the limit instead of growing without end', () => {
    const noise: string[] = [];
    const d = new LineDecoder(() => undefined, (l) => noise.push(l), 10);
    d.push(Buffer.from('x'.repeat(11)));
    expect(noise).toHaveLength(1);
    d.push(Buffer.from('{"ok":1}\n'));
  });
});

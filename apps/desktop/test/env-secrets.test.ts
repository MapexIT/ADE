import { describe, expect, it } from 'vitest';
import { planSecretChanges, secretKey } from '../src/renderer/src/lib/env-secrets.ts';

const row = (uid: string, name: string, secret = true, setId = 's1') => ({ uid, setId, name, secret });

describe('CR-11 secret values when Environment sets are saved', () => {
  it('moves a stored secret to the new name when its variable is renamed, instead of losing it', () => {
    // Before: the run looked up env:s1:API_TOKEN, found nothing and started without the variable.
    expect(planSecretChanges([row('a', 'API_KEY')], [row('a', 'API_TOKEN')], {})).toEqual([
      { op: 'copy', from: secretKey('s1', 'API_KEY'), to: secretKey('s1', 'API_TOKEN') },
      { op: 'delete', key: secretKey('s1', 'API_KEY') },
    ]);
  });

  it('stores a value typed before the name was finished under the final name', () => {
    expect(planSecretChanges([], [row('n', 'TOKEN')], { n: 'abc123' })).toEqual([{ op: 'set', key: secretKey('s1', 'TOKEN'), value: 'abc123' }]);
  });

  it('deletes the value of a removed variable, a removed set and a variable that is no longer secret, only on Save', () => {
    const before = [row('a', 'A'), row('b', 'B'), row('c', 'C', true, 's2')];
    expect(planSecretChanges(before, [row('a', 'A', false)], {})).toEqual([
      { op: 'delete', key: secretKey('s1', 'A') },
      { op: 'delete', key: secretKey('s1', 'B') },
      { op: 'delete', key: secretKey('s2', 'C') },
    ]);
  });

  it('leaves an untouched secret alone', () => {
    expect(planSecretChanges([row('a', 'A')], [row('a', 'A')], {})).toEqual([]);
  });
});

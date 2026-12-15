/** CR-11: where an environment set's secret value is kept in the OS credential store. */
export const secretKey = (setId: string, name: string) => `env:${setId}:${name}`;

/** One variable row of the Environment sets dialog; `uid` stays the same while its name is edited. */
export interface SecretRow {
  uid: string;
  setId: string;
  name: string;
  secret: boolean;
}

export type SecretOp = { op: 'set'; key: string; value: string } | { op: 'copy'; from: string; to: string } | { op: 'delete'; key: string };

/**
 * CR-11: what Save does in the credential store. A stored value follows its variable when the variable (or its set)
 * is renamed, a value typed before the name was finished is stored under the final name, and the value of a variable
 * that was removed or is no longer secret is deleted. Nothing happens before Save, so Cancel keeps everything. Pure.
 */
export function planSecretChanges(before: readonly SecretRow[], after: readonly SecretRow[], typed: Readonly<Record<string, string>>): SecretOp[] {
  const stored = new Map(before.filter((r) => r.secret && r.name).map((r) => [r.uid, secretKey(r.setId, r.name)]));
  const ops: SecretOp[] = [];
  const written = new Set<string>();
  const kept = new Set<string>();
  for (const row of after) {
    if (!row.secret || !row.name) continue;
    const key = secretKey(row.setId, row.name);
    const from = stored.get(row.uid);
    const value = typed[row.uid];
    if (value) {
      ops.push({ op: 'set', key, value });
      written.add(key);
    } else if (from && from !== key) {
      ops.push({ op: 'copy', from, to: key });
      written.add(key);
    } else if (from) kept.add(from);
  }
  // Last, so a value is copied before its old key goes, and never delete a key that is still (or now) in use.
  for (const key of new Set(stored.values())) if (!written.has(key) && !kept.has(key)) ops.push({ op: 'delete', key });
  return ops;
}

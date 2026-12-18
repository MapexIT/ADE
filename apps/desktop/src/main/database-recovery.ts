import { existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';

/**
 * PL-05: moves a broken database out of the way, so ADE starts with an empty one. Nothing is deleted: the file and the
 * changes SQLite had not yet merged into it (`-wal`, `-shm`) keep one name together, for repair or a backup tool.
 * Returns the new name. The host must not be running.
 */
export function setDatabaseAside(userData: string, now = new Date()): string {
  const stamp = now.toISOString().slice(0, 19).replace(/[:T]/g, '-');
  let name = `ade-damaged-${stamp}.db`;
  const taken = (n: string) => ['', '-wal', '-shm'].some((end) => existsSync(join(userData, `${n}${end}`)));
  for (let n = 2; taken(name); n++) name = `ade-damaged-${stamp}-${n}.db`;
  // The database last: an old -wal left next to a new, empty database would be read into it. If one cannot be moved
  // (another program holds it), those already moved go back and nothing changes.
  const moved: [string, string][] = [];
  try {
    for (const end of ['-wal', '-shm', '']) {
      const from = join(userData, `ade.db${end}`);
      if (end && !existsSync(from)) continue;
      const to = join(userData, `${name}${end}`);
      renameSync(from, to);
      moved.push([from, to]);
    }
  } catch (err) {
    for (const [from, to] of moved.reverse()) {
      try {
        renameSync(to, from);
      } catch {
        // left under the new name: nothing is lost, and the database itself was not moved
      }
    }
    throw err;
  }
  return name;
}

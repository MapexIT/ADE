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
  for (let n = 2; existsSync(join(userData, name)); n++) name = `ade-damaged-${stamp}-${n}.db`;
  renameSync(join(userData, 'ade.db'), join(userData, name));
  for (const end of ['-wal', '-shm']) if (existsSync(join(userData, `ade.db${end}`))) renameSync(join(userData, `ade.db${end}`), join(userData, `${name}${end}`));
  return name;
}

import { SENSITIVE_LIMITS } from '@ade/contracts';
import { basename, dirname, isLockfile, type Detector, type RawFinding } from '../model.ts';

/**
 * RV-18 Files and modes: executable bits added (only where Git tracks them), symbolic links and whether they point
 * outside the repository, submodule pointers, binary files and files over 1 MB.
 */

const EXEC = '100755';
const LINK = '120000';
const SUBMODULE = '160000';
const NONE = '000000';

/** True when a link target, read from the link's folder, leaves the repository. */
export function linkLeavesRepo(linkPath: string, target: string): boolean {
  const t = target.trim().replace(/\\/g, '/');
  if (!t || t.startsWith('/') || /^[A-Za-z]:/.test(t) || t.startsWith('~')) return true;
  const parts = dirname(linkPath).split('/').filter(Boolean);
  for (const seg of t.split('/')) {
    if (seg === '..') {
      if (!parts.length) return true;
      parts.pop();
    } else if (seg && seg !== '.') parts.push(seg);
  }
  return false;
}

const megabytes = (n: number) => `${(n / 1_048_576).toFixed(1)} MB`;

export const filesDetector: Detector = {
  category: 'files',
  detect(ctx) {
    const out: RawFinding[] = [];
    for (const file of ctx.files) {
      if (file.status === 'deleted') continue;
      const name = basename(file.path);
      const base = { category: 'files' as const, path: file.path, line: null, terms: [name] };
      if (file.newMode === LINK && (file.oldMode !== LINK || file.oldSha !== file.newSha)) {
        const target = (file.newText ?? '').trim();
        const leaves = linkLeavesRepo(file.path, target);
        out.push({
          ...base,
          kind: 'symlink',
          weight: leaves ? 'close' : 'look',
          title: `${file.oldMode === LINK ? 'Points' : 'Adds'} a link ${name} to ${target || 'an unknown target'}${leaves ? ', outside the repository' : ''}`,
          detail: leaves ? 'Tools that follow it read or write files outside the repository.' : null,
          subject: 'symlink',
          content: target,
        });
        continue;
      }
      if (file.newMode === SUBMODULE) {
        const added = file.oldMode !== SUBMODULE;
        out.push({
          ...base,
          kind: 'submodule',
          weight: added ? 'close' : 'look',
          title: added ? `Adds a submodule at ${file.path}` : `Moves the submodule at ${file.path} to another commit`,
          detail: `Commit ${file.newSha.slice(0, 12)}. Its code is not shown in this diff.`,
          subject: 'submodule',
          content: file.newSha,
        });
        continue;
      }
      if (ctx.fileModeTracked && file.newMode === EXEC && file.oldMode !== EXEC) {
        out.push({
          ...base,
          kind: 'executable',
          weight: 'look',
          title: file.oldMode === NONE ? `Adds ${name} as an executable file` : `Makes ${name} executable`,
          detail: 'It can now be run directly as a program.',
          subject: 'executable',
          content: EXEC,
        });
      }
      if (isLockfile(file.path)) continue;
      const big = file.size !== null && file.size > SENSITIVE_LIMITS.bigFile;
      if (big || file.binary) {
        const verb = file.status === 'added' ? 'Adds' : 'Changes';
        out.push({
          ...base,
          kind: big ? 'large-file' : 'binary',
          weight: 'look',
          title: big ? `${verb} ${file.binary ? 'a binary' : 'a'} file of ${megabytes(file.size!)}: ${name}` : `${verb} the binary file ${name}`,
          detail: big ? 'ADE does not read files over 1 MB, so nothing inside it was checked.' : 'Binary content is not shown or checked.',
          subject: big ? 'large' : 'binary',
          content: file.newSha,
        });
      }
    }
    return out;
  },
};

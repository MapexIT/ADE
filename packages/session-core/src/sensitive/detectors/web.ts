import { SENSITIVE_LIMITS } from '@ade/contracts';
import { isLockfile, lineChanges, type Detector, type RawFinding, type SensitiveFile } from '../model.ts';

/**
 * RV-18 New web addresses: host names in added lines that appear nowhere in the base commit. The host collects the
 * candidates with `candidateHosts`, asks Git which already appear in the base, and passes those in `hostsInBase`.
 */

const URL_RE = /\b(?:https?|wss?|ftp):\/\/([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+|localhost)\b/g;

/** Hosts that are never anyone's server: loopback, documentation and reserved names. */
export function isPlaceholderHost(host: string): boolean {
  return (
    host === 'localhost' ||
    /^(?:127\.\d+\.\d+\.\d+|0\.0\.0\.0|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+)$/.test(host) ||
    /(?:^|\.)example\.(?:com|org|net)$/.test(host) ||
    /\.(?:example|invalid|test|localhost|local)$/.test(host)
  );
}

/** Every host in a line, lower case, without placeholders. */
export function hostsIn(text: string): string[] {
  return [...text.matchAll(URL_RE)].map((m) => m[1]!.toLowerCase()).filter((h) => !isPlaceholderHost(h));
}

/** The distinct hosts in added lines, in order of first appearance, at most `SENSITIVE_LIMITS.hosts`. */
export function candidateHosts(files: readonly SensitiveFile[]): string[] {
  const out: string[] = [];
  for (const f of files) {
    if (f.newText === null || isLockfile(f.path)) continue;
    for (const { text } of lineChanges(f).added) {
      for (const h of hostsIn(text)) if (!out.includes(h)) out.push(h);
      if (out.length >= SENSITIVE_LIMITS.hosts) return out;
    }
  }
  return out;
}

export const webDetector: Detector = {
  category: 'web',
  detect(ctx) {
    const out: RawFinding[] = [];
    const wanted = new Set(candidateHosts(ctx.files).filter((h) => !ctx.hostsInBase.has(h)));
    for (const file of ctx.files) {
      if (file.newText === null || isLockfile(file.path) || !wanted.size) continue;
      for (const { line, text } of lineChanges(file).added) {
        for (const host of hostsIn(text)) {
          if (!wanted.delete(host)) continue;
          out.push({
            category: 'web',
            kind: 'new-host',
            weight: 'look',
            path: file.path,
            line,
            title: `Adds a web address on ${host}, new to this repository`,
            detail: 'The host appears nowhere in the base commit.',
            subject: host,
            content: host,
            terms: [host],
          });
        }
      }
    }
    return out;
  },
};

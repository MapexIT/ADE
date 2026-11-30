import type { SensitiveWeight } from '@ade/contracts';
import { basename, isLockfile, isProse, lineChanges, normalise, type Detector, type RawFinding } from '../model.ts';

/**
 * RV-18 Guards switched off: lint, type and warning suppressions added in this diff. Only added lines count, prose
 * files are skipped (they quote markers as examples), and test skips stay with the turn receipt (RV-16).
 */

const MARKERS: { marker: string; re: RegExp; weight: SensitiveWeight; title: string }[] = [
  { marker: '@ts-nocheck', re: /@ts-nocheck\b/, weight: 'close', title: 'Turns off type checking for the whole file' },
  { marker: '"strict": false', re: /["']?strict["']?\s*:\s*false\b/, weight: 'close', title: 'Turns off strict type checking' },
  { marker: '--no-verify', re: /(?:^|\s)--no-verify\b/, weight: 'close', title: 'Skips Git hooks with --no-verify' },
  { marker: 'eslint-disable', re: /eslint-disable(?:-next-line|-line)?\b/, weight: 'look', title: 'Switches off an ESLint rule' },
  { marker: '@ts-ignore', re: /@ts-ignore\b/, weight: 'look', title: 'Silences a TypeScript error' },
  { marker: '# noqa', re: /#\s*noqa\b/, weight: 'look', title: 'Silences a Python lint warning' },
  { marker: '# type: ignore', re: /#\s*type:\s*ignore\b/, weight: 'look', title: 'Silences a Python type error' },
  { marker: '#pragma warning disable', re: /#\s*pragma\s+warning\s+disable\b/, weight: 'look', title: 'Switches off a compiler warning' },
  { marker: '//nolint', re: /\/\/\s*nolint\b/, weight: 'look', title: 'Silences a Go lint warning' },
];

export const guardsDetector: Detector = {
  category: 'guards',
  detect(ctx) {
    const out: RawFinding[] = [];
    for (const file of ctx.files) {
      if (file.newText === null || isProse(file.path) || isLockfile(file.path)) continue;
      for (const { line, text } of lineChanges(file).added) {
        const m = MARKERS.find((k) => k.re.test(text));
        if (!m) continue;
        out.push({
          category: 'guards',
          kind: 'guard-off',
          weight: m.weight,
          path: file.path,
          line,
          title: `${m.title} in ${basename(file.path)}`,
          detail: `Adds ${m.marker}: ${clip(normalise(text))}`,
          subject: m.marker,
          content: normalise(text),
          terms: [m.marker.replace(/^["#/@\s-]+|["\s]+$/g, '')],
        });
      }
    }
    return out;
  },
};

const clip = (s: string) => (s.length > 200 ? `${s.slice(0, 199)}…` : s);

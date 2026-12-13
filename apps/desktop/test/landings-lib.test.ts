import type { Landing, LandingFile } from '@ade/contracts';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { git } from '@ade/git';
import { describe, expect, it, vi } from 'vitest';
import { parseRawLog } from '../src/host/landings.ts';
import { removeTemp } from './cleanup.ts';
import { pageForShiftKey, pageShortcut } from '../src/renderer/src/lib/pages.ts';

vi.mock('../src/renderer/src/lib/bridge.ts', () => ({ host: { call: vi.fn(), on: vi.fn(() => () => undefined) }, pty: { call: vi.fn(), on: vi.fn(() => () => undefined) } }));

const { carriedLines, culpritBlocked, dueForRefresh, elapsedText, fileStateText, landedLine, ledgerItems, statLine, summaryMarkdown } = await import('../src/renderer/src/lib/landings.ts');

const file = (path: string, over: Partial<LandingFile> = {}): LandingFile => ({ path, added: 2, removed: 1, state: 'as-landed', laterLandingId: null, commit: null, alsoIn: [], ...over });
const landing = (id: string, over: Partial<Landing> = {}): Landing => ({
  id,
  kind: 'apply',
  sessionId: `s-${id}`,
  sessionExists: true,
  title: `Title ${id}`,
  identity: { shape: 'star', fill: 'solid', name: `Name ${id}` },
  agentId: 'codex',
  ts: '2026-12-02T14:02:00.000Z',
  how: 'clean',
  checkoutBranch: 'main',
  state: 'in-checkout',
  sentence: 'In your checkout, not committed',
  files: [file('a.txt')],
  carried: { unreviewed: 0, receipts: 0, sensitive: 0, staleReads: 0 },
  canTakeBack: true,
  canLandAgain: false,
  readOnlyReason: null,
  branch: null,
  commit: null,
  commitSubject: null,
  pullRequest: null,
  patchKept: true,
  ...over,
});

describe('RV-22 Landings page wording', () => {
  it('groups the ledger: not committed, one group per commit, taken back, own branches, read only', () => {
    const items = ledgerItems([
      landing('1'),
      landing('2', { state: 'committed', commit: 'a1b2c3d4e5', commitSubject: 'Fix the import cycle' }),
      landing('3', { state: 'taken-back' }),
      landing('4', { kind: 'commit', state: 'own-branch' }),
      landing('5', { kind: 'legacy', state: 'legacy' }),
      landing('6', { state: 'changed-since' }),
    ]);
    expect(items.filter((i) => i.type === 'heading').map((i) => (i.type === 'heading' ? i.label : ''))).toEqual([
      'Not committed (2)',
      'Committed in a1b2c3d · Fix the import cycle (1)',
      'Taken back (1)',
      'On their own branches (1)',
      'Read only (1)',
    ]);
  });

  it('says each file state, the landing line, the stats and what it carried', () => {
    expect(fileStateText(file('a', { state: 'changed-since', laterLandingId: 'L2' }), () => 'Heron')).toBe('Changed since, by a later landing (Heron)');
    expect(fileStateText(file('a', { state: 'committed', commit: 'abcdef123' }), () => null)).toBe('Committed in abcdef1');
    expect(fileStateText(file('a', { state: 'gone' }), () => null)).toBe('Gone');
    expect(landedLine(landing('1'), '14:02')).toBe('Landed 14:02 from Name 1 (Codex) · Applied cleanly');
    expect(landedLine(landing('1', { how: 'three-way' }), '14:02')).toContain('Applied with a three-way merge');
    expect(statLine([file('a', { added: 100, removed: 4 }), file('b', { added: 20, removed: 10 })])).toBe('2 files · +120 −14');
    expect(carriedLines({ unreviewed: 2, receipts: 1, sensitive: 1, staleReads: 1 })).toEqual(['2 files not reviewed', '1 claim without proof', '1 sensitive change not seen', '1 stale read']);
    expect(summaryMarkdown(landing('1', { carried: { unreviewed: 1, receipts: 0, sensitive: 0, staleReads: 0 } }))).toContain('### Carried');
    expect(elapsedText('2026-12-02T14:00:00Z', Date.parse('2026-12-02T14:00:42Z'))).toBe('0:42');
  });

  it('says why "Which landing broke it?" is off, and refreshes on focus at most once in 10 s', () => {
    expect(culpritBlocked({ landings: [landing('1', { state: 'committed' })], checks: [{ id: 'c', name: 'test' }] })).toBe('No uncommitted landings');
    expect(culpritBlocked({ landings: [landing('1')], checks: [] })).toBe('No checks are set up; add one on the Run page');
    expect(culpritBlocked({ landings: [landing('1')], checks: [{ id: 'c', name: 'test' }] })).toBeNull();
    expect(dueForRefresh(undefined, 1000)).toBe(true);
    expect(dueForRefresh(1000, 5000)).toBe(false);
    expect(dueForRefresh(1000, 11_000)).toBe(true);
  });

  it('opens with Ctrl Shift H', () => {
    expect(pageShortcut('landings')).toBe('Ctrl Shift H');
    expect(pageForShiftKey({ ctrlKey: true, metaKey: false, shiftKey: true, altKey: false, key: 'H' })?.tab).toBe('landings');
  });
});

describe('RV-22 parseRawLog', () => {
  it('reads paths Git would quote (a quote, a backslash, a tab) exactly as stored', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'ade-rawlog-'));
    try {
      await git(['init', '-q', '-b', 'main'], { cwd: repo });
      const id = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };
      const blob = (await git(['hash-object', '-w', '--stdin'], { cwd: repo, input: 'odd\n' })).trim();
      const odd = 'dir/a"b\\c\td.txt';
      // Only in the index and the commit: Windows cannot hold such a name on disk, Linux can.
      await git(['-c', 'core.protectNTFS=false', 'update-index', '--add', '--cacheinfo', `100644,${blob},${odd}`], { cwd: repo });
      await git(['-c', 'core.protectNTFS=false', 'commit', '-q', '-m', 'Odd name'], { cwd: repo, env: id });
      const out = await git(['log', '-z', '--format=%x01%H%x1f%s', '--raw', '--no-abbrev', '--no-renames', 'HEAD', '--'], { cwd: repo });
      const head = (await git(['rev-parse', 'HEAD'], { cwd: repo })).trim();
      expect(parseRawLog(out)).toEqual([{ sha: head, subject: 'Odd name', files: [{ path: odd, newSha: blob }] }]);
    } finally {
      removeTemp(repo);
    }
  });

  it('reads several commits, a deletion as no blob', () => {
    const z = '0'.repeat(40);
    const a = 'a'.repeat(40);
    const out = `\x01${'1'.repeat(40)}\x1fsecond\0\n:100644 000000 ${a} ${z} D\0x.txt\0\x01${'2'.repeat(40)}\x1ffirst\0\n:000000 100644 ${z} ${a} A\0x.txt\0`;
    expect(parseRawLog(out)).toEqual([
      { sha: '1'.repeat(40), subject: 'second', files: [{ path: 'x.txt', newSha: null }] },
      { sha: '2'.repeat(40), subject: 'first', files: [{ path: 'x.txt', newSha: a }] },
    ]);
  });
});

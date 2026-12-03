import type { BenchRun, BenchScore } from '@ade/contracts';
import { describe, expect, it, vi } from 'vitest';
import { pageForShiftKey, pageShortcut } from '../src/renderer/src/lib/pages.ts';

vi.mock('../src/renderer/src/lib/bridge.ts', () => ({ host: { call: vi.fn(), on: vi.fn(() => () => undefined) }, pty: { call: vi.fn(), on: vi.fn(() => () => undefined) } }));

const { applyRun, choiceWords, costWords, evidenceLines, newConfig, tokensWords } = await import('../src/renderer/src/lib/bench.ts');

const run = (id: string, createdAt: string) => ({ id, createdAt }) as BenchRun;

const score = (over: Partial<BenchScore> = {}): BenchScore => ({
  checks: [{ configId: 'k', name: 'typecheck', status: 'fails', problems: 3, reason: null }],
  heldOut: { status: 'pass', files: ['test/a.test.ts'], failed: 0, clash: null },
  closeness: { both: ['src/a.ts'], onlyLanded: [], onlyAttempt: ['src/b.ts'], landedAdded: 4, matched: 3 },
  size: { files: 2, added: 10, removed: 1 },
  steering: { turns: 1, asked: 0, refused: 2, loops: 0 },
  receiptOpen: 0,
  sensitive: 0,
  outsideFence: ['src/b.ts'],
  durationMs: 65_000,
  tokens: null,
  costUsd: 0.5,
  tokensPartial: false,
  costPartial: true,
  ...over,
});

describe('bench page helpers (HI-16)', () => {
  it('goes to Bench with Ctrl Shift B', () => {
    expect(pageForShiftKey({ ctrlKey: true, metaKey: false, shiftKey: true, altKey: false, key: 'B' })?.tab).toBe('bench');
    expect(pageShortcut('bench')).toBe('Ctrl Shift B');
  });

  it('applies changed and deleted runs newest first', () => {
    const list = [run('a', '2026-12-02T00:00:00Z')];
    const added = applyRun(list, 'b', run('b', '2026-12-03T00:00:00Z'));
    expect(added.map((r) => r.id)).toEqual(['b', 'a']);
    expect(applyRun(added, 'a', null).map((r) => r.id)).toEqual(['b']);
    const replaced = applyRun(added, 'a', { ...run('a', '2026-12-02T00:00:00Z'), title: 'x' } as BenchRun);
    expect(replaced.find((r) => r.id === 'a')?.title).toBe('x');
  });

  it('says not reported and at least in words', () => {
    expect(tokensWords(score())).toBe('Not reported');
    expect(costWords(score())).toMatch(/^at least/i);
    expect(costWords(score({ costPartial: false }))).not.toMatch(/at least/i);
  });

  it('lists the evidence of an attempt in words', () => {
    const lines = evidenceLines({ score: score(), laterHistory: ['git log --all'], note: null });
    const by = Object.fromEntries(lines.map((l) => [l.label, l.value]));
    expect(by.Checks).toBe('typecheck: fails (3 problems)');
    expect(by['Held-out tests']).toMatch(/pass/);
    expect(by.Steering).toContain('2 refused');
    expect(by['Outside the landed paths']).toBe('src/b.ts');
    expect(by['Looked at later history']).toBe('git log --all');
    expect(evidenceLines({ score: null, laterHistory: [], note: 'Could not run: setup failed' })).toEqual([{ label: 'Result', value: 'Could not run: setup failed' }]);
  });

  it('explains a model choice the agent never advertised', () => {
    expect(choiceWords([], 'models')).toMatch(/^Not supported/);
    expect(choiceWords([{ id: 'm' }], 'models')).toBeNull();
  });

  it('gives a new configuration a free key and an installed agent', () => {
    const agents = [
      { agentId: 'codex', reason: 'Not installed' },
      { agentId: 'fake', reason: null },
    ] as never;
    const c = newConfig(agents, [{ key: 'c2' } as never]);
    expect(c.agentId).toBe('fake');
    expect(c.key).toBe('c3');
  });
});

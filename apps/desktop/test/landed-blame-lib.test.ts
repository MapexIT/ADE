import type { LandedBlame, LandedBlameLine, LandedOrigin } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import { agentName, blameSummary, gutterWords, MATCH_SHORT, MATCH_WORDS, startsGroup, turnWords } from '../src/renderer/src/lib/landed-blame.ts';

const origin = (over: Partial<LandedOrigin>): LandedOrigin => ({ turnIndex: 0, kind: 'agent', toolCallId: null, prompt: null, approval: null, at: null, focusKey: null, ...over });
const line = (over: Partial<LandedBlameLine>): LandedBlameLine => ({ line: 1, text: 'x', hash: 'a'.repeat(40), summary: '', author: '', time: 0, match: 'none', landing: null, origin: null, ...over });

const blame: LandedBlame = {
  path: 'a.ts',
  truncated: false,
  landings: [{ landingId: 'l', sessionId: 's', sessionTitle: 'Fix the parser', agentId: 'claude-code', mode: 'commit', landedAt: '2026-12-01T10:00:00Z', sessionKept: true, origins: [origin({ turnIndex: 2 }), origin({ turnIndex: null, kind: 'unknown' })] }],
  lines: [line({ line: 1, match: 'commit', landing: 0, origin: 0 }), line({ line: 2, match: 'commit', landing: 0, origin: 1 }), line({ line: 3, match: 'several' }), line({ line: 4, hash: 'b'.repeat(40) })],
};

describe('RV-28 blame wording', () => {
  it('says every kind of match in words, and "Not from an ADE session" for none', () => {
    expect(Object.keys(MATCH_WORDS).sort()).toEqual(['commit', 'line-content', 'none', 'patch-id', 'several']);
    expect(MATCH_WORDS.none).toBe('Not from an ADE session');
    expect(MATCH_SHORT.none).toBe('Not from an ADE session');
    expect(MATCH_WORDS['patch-id']).toMatch(/squash, rebase or cherry-pick/);
  });

  it('names the turn, the user and unknown turns', () => {
    expect(turnWords(origin({ turnIndex: 2 }))).toBe('Turn 3');
    expect(turnWords(origin({ turnIndex: 0, kind: 'unreported' }))).toBe('Turn 1, not reported as an edit');
    expect(turnWords(origin({ turnIndex: null, kind: 'user' }))).toBe('You');
    expect(turnWords(origin({ turnIndex: 4, kind: 'user' }))).toBe('You');
    expect(turnWords(origin({ turnIndex: null, kind: 'unknown' }))).toBe('Turn unknown');
    expect(turnWords(null)).toBe('Turn unknown');
  });

  it('writes the gutter and the summary', () => {
    expect(gutterWords(blame, blame.lines[0]!)).toBe('Fix the parser · Claude Code · Turn 3');
    expect(gutterWords(blame, blame.lines[1]!)).toBe('Fix the parser · Claude Code · Turn unknown');
    expect(gutterWords(blame, blame.lines[2]!)).toBe('several landings');
    expect(gutterWords(blame, blame.lines[3]!)).toBe('Not from an ADE session');
    expect(blameSummary(blame)).toBe('2 of 4 lines from ADE sessions · 1 landing · 1 added by more than one landing');
    expect(blameSummary({ ...blame, lines: [], landings: [] })).toBe('The file is empty.');
    expect(blameSummary({ ...blame, lines: [line({})], landings: [], truncated: true })).toBe('0 of 1 line from ADE sessions · first 1 lines only');
    expect(agentName('codex')).toBe('Codex');
    expect(agentName('someone-else')).toBe('someone-else');
  });

  it('starts a gutter block where the commit, landing, turn or match changes', () => {
    expect(blame.lines.map((_, i) => startsGroup(blame.lines, i))).toEqual([true, true, true, true]);
    const same = [line({ line: 1 }), line({ line: 2 }), line({ line: 3, hash: 'c'.repeat(40) })];
    expect(same.map((_, i) => startsGroup(same, i))).toEqual([true, false, true]);
  });
});

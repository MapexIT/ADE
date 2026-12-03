import { ASIDE_LIMITS, type NewSessionEvent, type SessionEvent } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import {
  ASIDE_BRIEF_INTRO,
  asideAsOf,
  asideBriefInput,
  asideContextLabel,
  asideFold,
  asidePrompt,
  asideSandboxText,
  asOfText,
  buildAsideBrief,
  byteLength,
  followUpChain,
  isAsideEvent,
  runningAsides,
  sendToAgentText,
} from '../src/aside.ts';
import { projectSession } from '../src/projection.ts';
import { stepsFrom } from '../src/steps.ts';
import { receiptsFrom } from '../src/receipt.ts';
import { applyLoop, emptyLoopState } from '../src/loops.ts';
import { catchUpDigest, isNews } from '../src/catch-up.ts';
import { streamFrom } from '../src/stream.ts';
import { usageTotals, usageTurns } from '../src/usage.ts';
import { activityFrom } from '../src/observe.ts';

let seq = 0;
type DistributiveNew = NewSessionEvent extends infer T ? (T extends unknown ? Omit<T, 'sessionId'> : never) : never;
const ev = (e: DistributiveNew): SessionEvent => ({ ...e, sessionId: 's1', seq: seq++, ts: new Date(Date.parse('2026-12-03T10:00:00Z') + seq * 1000).toISOString() }) as SessionEvent;
const text = (t: string) => ev({ type: 'user.message', content: [{ type: 'text', text: t }], queued: false });

/** A session in its second turn: a plan, a read, an edit, a failing command, and a read still running. */
function working(): SessionEvent[] {
  seq = 0;
  return [
    text('Fix the login bug\nIt fails on empty passwords.'),
    ev({ type: 'turn.started', turnId: 't1', index: 0 }),
    ev({ type: 'agent.message', messageId: 'm1', text: 'I will look at the login handler.' }),
    ev({ type: 'turn.ended', turnId: 't1', stopReason: 'end_turn', usage: null }),
    text('Also add a test'),
    ev({ type: 'turn.started', turnId: 't2', index: 1 }),
    ev({ type: 'plan.updated', entries: [{ content: 'Find the bug', status: 'completed', priority: 'medium' }, { content: 'Add a test', status: 'in_progress', priority: 'medium' }] }),
    ev({ type: 'tool.call', toolCallId: 'r1', title: 'Read src/login.ts', kind: 'read', status: 'completed', content: [], locations: ['src/login.ts'] }),
    ev({ type: 'tool.call', toolCallId: 'e1', title: 'Edit src/login.ts', kind: 'edit', status: 'in_progress', content: [], locations: ['src/login.ts'] }),
    ev({ type: 'tool.update', toolCallId: 'e1', title: null, status: 'completed', content: null }),
    ev({ type: 'tool.call', toolCallId: 'r2', title: 'Read test/login.test.ts', kind: 'read', status: 'in_progress', content: [], locations: ['test/login.test.ts'] }),
  ];
}

const asked = (asideId: string, extra: Partial<{ question: string; followUpOf: string | null }> = {}) =>
  ev({
    type: 'aside.asked',
    asideId,
    question: extra.question ?? 'What is it doing?',
    followUpOf: extra.followUpOf ?? null,
    mode: 'brief',
    context: 'brief text',
    contextBytes: 10,
    asOf: { turn: 2, step: 3 },
    sandbox: 'not-sandboxed',
  });
const answered = (asideId: string, t = 'It is adding a test.') =>
  ev({ type: 'aside.answered', asideId, text: t, durationMs: 4200, tokens: { input: 900, output: 100, cachedRead: null, cachedWrite: null, thought: null, total: 1000 }, costUsd: 0.02, refused: 1 });

describe('SR-12 where the session stood', () => {
  it('names the open turn and the step it is on', () => {
    const asOf = asideAsOf(stepsFrom(working()));
    expect(asOf).toEqual({ turn: 2, step: 3 });
    expect(asOfText(asOf, '2026-12-03T14:02:00Z', () => '14:02')).toBe('as of step 3 of turn 2, 14:02');
  });

  it('says so before the first turn and at the start of one', () => {
    expect(asideAsOf(stepsFrom([]))).toEqual({ turn: null, step: null });
    expect(asOfText({ turn: null, step: null }, 'x', () => '09:00')).toBe('before the first turn, 09:00');
    expect(asOfText({ turn: 4, step: 0 }, 'x', () => '09:00')).toBe('at the start of turn 4, 09:00');
  });
});

describe('SR-12 the brief from stored events', () => {
  it('holds the first prompt, later prompts, the plan, the last steps in words, the files, the current step and the last message', () => {
    const input = asideBriefInput(working(), [{ path: 'src/login.ts', additions: 4, deletions: 1, status: 'modified' }]);
    expect(input.steps).toEqual([
      'Turn 1, step 1: Writing a reply (Done)',
      'Turn 2, step 1: Reading login.ts (Done)',
      'Turn 2, step 2: Editing login.ts (Done)',
      'Turn 2, step 3: Reading login.test.ts (Running)',
    ]);
    expect(input.current).toBe('Step 3 of turn 2: Reading login.test.ts (Running)');
    const { text: brief, cut } = buildAsideBrief(input);
    expect(cut).toBe(false);
    expect(brief.startsWith(ASIDE_BRIEF_INTRO)).toBe(true);
    expect(brief).toContain("The task, in the user's words:\n> Fix the login bug\n> It fails on empty passwords.");
    expect(brief).toContain('Later messages from the user (first line each, oldest first):\n- Also add a test');
    expect(brief).toContain('The plan so far:\n- Done: Find the bug\n- In progress: Add a test');
    expect(brief).toContain('The last 4 steps, oldest first:\n- Turn 1, step 1: Writing a reply (Done)');
    expect(brief).toContain('- src/login.ts (+4 -1)');
    expect(brief).toContain('What it is doing now: Step 3 of turn 2: Reading login.test.ts (Running)');
    expect(brief).toContain("The agent's last message:\n> I will look at the login handler.");
  });

  it('keeps only the last 30 steps', () => {
    seq = 0;
    const events = [ev({ type: 'turn.started', turnId: 't', index: 0 })];
    for (let i = 0; i < 45; i++) events.push(ev({ type: 'tool.call', toolCallId: `c${i}`, title: `Read f${i}.ts`, kind: 'read', status: 'completed', content: [], locations: [`f${i}.ts`] }));
    const input = asideBriefInput(events, []);
    expect(input.steps).toHaveLength(ASIDE_LIMITS.steps);
    expect(input.steps[0]).toBe('Turn 1, step 16: Reading f15.ts (Done)');
  });

  it('leaves earlier asides out of the brief', () => {
    const events = [...working(), asked('a1', { question: 'secret aside question' }), answered('a1', 'secret aside answer')];
    const { text: brief } = buildAsideBrief(asideBriefInput(events, []));
    expect(brief).not.toContain('secret aside');
  });

  it('is never more than 24 KB: lists shrink first, then the text is cut and says so', () => {
    const files = Array.from({ length: 600 }, (_, i) => ({ path: `src/very/long/folder/name/for/file-${i}-with-a-long-name.ts`, additions: i, deletions: 1, status: 'modified' }));
    const big = { firstPrompt: 'é'.repeat(30_000), laterPrompts: Array.from({ length: 80 }, (_, i) => `prompt ${i} ${'x'.repeat(280)}`), plan: [], steps: Array.from({ length: 30 }, (_, i) => `Turn 1, step ${i}: ${'y'.repeat(250)}`), changedFiles: files, current: null, lastMessage: 'z'.repeat(5000) };
    const shrunk = buildAsideBrief(big);
    expect(shrunk.bytes).toBeLessThanOrEqual(ASIDE_LIMITS.briefBytes);
    expect(byteLength(shrunk.text)).toBe(shrunk.bytes);
    expect(shrunk.cut).toBe(true);
    const huge = buildAsideBrief({ ...big, plan: Array.from({ length: 2000 }, (_, i) => ({ status: 'pending', content: `step ${i} ${'p'.repeat(200)}` })) });
    expect(huge.bytes).toBeLessThanOrEqual(ASIDE_LIMITS.briefBytes);
    expect(huge.text.endsWith('[ADE cut the brief to 24 KB]')).toBe(true);
  });

  it('labels the context', () => {
    expect(asideContextLabel('fork', 0)).toBe("Using the agent's conversation");
    expect(asideContextLabel('brief', 24_000)).toBe('Using a brief from ADE · about 6,000 tokens');
    expect(asideSandboxText('not-sandboxed')).toBe('Read-only · Not sandboxed');
  });
});

describe('SR-12 the prompt', () => {
  it('quotes the brief and earlier answers, and gives the question as written', () => {
    const p = asidePrompt({ mode: 'brief', brief: 'BRIEF', question: 'say hi', earlier: [{ question: 'say first', answer: 'first answer' }] });
    expect(p).toContain('The context, from ADE:\n\nBRIEF');
    expect(p).toContain('Earlier in this aside the user asked:\n> say first\nThe answer was:\n> first answer');
    expect(p.endsWith('The question:\nsay hi')).toBe(true);
    // No line but the question's starts with a word a scripted agent would run.
    expect(p.split('\n').filter((l) => /^(say|hang|edit|ask|run|read|fail|plan|mode|touch|delete)\b/.test(l))).toEqual(['say hi']);
    expect(asidePrompt({ mode: 'fork', brief: null, question: 'q', earlier: [] })).toContain('Your conversation so far is the context.');
  });

  it('Send to the agent drafts the question and the answer', () => {
    expect(sendToAgentText({ question: ' Why? ', answer: 'Because.\n' })).toBe('I asked aside: Why?\n\nThe answer was:\nBecause.');
  });
});

describe('SR-12 the asides fold', () => {
  it('folds asked, answered, failed, pinned and deleted, pinned first then newest first', () => {
    seq = 0;
    const events = [
      asked('a1'),
      answered('a1'),
      asked('a2', { question: 'Second?' }),
      ev({ type: 'aside.failed', asideId: 'a2', failure: 'cancelled', reason: 'Cancelled.', partial: 'Half', durationMs: 900, refused: 0 }),
      asked('a3', { question: 'Third?', followUpOf: 'a1' }),
      asked('a4'),
      ev({ type: 'aside.pinned', asideId: 'a1', on: true }),
      ev({ type: 'aside.deleted', asideId: 'a4' }),
    ];
    const asides = asideFold(events, { a3: 'streaming' });
    expect(asides.map((a) => [a.id, a.status, a.pinned])).toEqual([
      ['a1', 'answered', true],
      ['a3', 'running', false],
      ['a2', 'cancelled', false],
    ]);
    expect(asides[0]).toMatchObject({ answer: 'It is adding a test.', tokens: 1000, costUsd: 0.02, refused: 1, durationMs: 4200 });
    expect(asides[1]!.answer).toBe('streaming');
    expect(asides[2]).toMatchObject({ answer: 'Half', failure: 'cancelled' });
    expect(runningAsides(events)).toEqual(['a3']);
    expect(followUpChain(asides, 'a3')).toEqual([
      { question: 'What is it doing?', answer: 'It is adding a test.' },
      { question: 'Third?', answer: 'streaming' },
    ]);
  });
});

describe('SR-12 the rest of ADE ignores asides', () => {
  const base = working();
  const withAsides = [...base, asked('a1'), answered('a1'), ev({ type: 'aside.pinned', asideId: 'a1', on: true }), asked('a2'), ev({ type: 'aside.failed', asideId: 'a2', failure: 'error', reason: 'x', partial: '', durationMs: 1, refused: 0 }), ev({ type: 'aside.deleted', asideId: 'a2' })];
  const strip = <T>(x: T) => JSON.parse(JSON.stringify(x)) as T;

  it('is marked as aside', () => {
    expect(withAsides.filter(isAsideEvent)).toHaveLength(6);
  });

  it('leaves the timeline, steps, receipts and activity unchanged', () => {
    expect(strip(projectSession(withAsides).items)).toEqual(strip(projectSession(base).items));
    expect(strip(stepsFrom(withAsides).steps)).toEqual(strip(stepsFrom(base).steps));
    expect(receiptsFrom(withAsides)).toEqual(receiptsFrom(base));
    expect(activityFrom(withAsides).phase).toBe(activityFrom(base).phase);
  });

  it('gives loop watch, Catch up and lessons nothing', () => {
    let loop = emptyLoopState();
    for (const e of withAsides.filter(isAsideEvent)) {
      const r = applyLoop(loop, e);
      expect(r.findings).toEqual([]);
      loop = r.state;
    }
    expect(withAsides.filter(isAsideEvent).some(isNews)).toBe(false);
    expect(catchUpDigest(withAsides.filter(isAsideEvent), -1).news).toBe(0);
  });

  it('shows only "Asked aside" in the Activity stream, under Messages', () => {
    const lines = streamFrom(withAsides.filter(isAsideEvent));
    expect(lines.map((l) => [l.kind, l.text, l.itemKey])).toEqual([
      ['message', 'Asked aside: What is it doing?', null],
      ['message', 'Asked aside: What is it doing?', null],
    ]);
  });

  it('counts an aside in Usage per CLI as aside use, apart from turns', () => {
    seq = 0;
    const events = [
      ev({ type: 'agent.features', subagents: false }),
      ev({ type: 'turn.ended', turnId: 't', stopReason: 'end_turn', usage: { inputTokens: null, outputTokens: null, costUsd: 0.1, contextUsed: null, contextSize: null }, tokens: { input: 100, output: 10, cachedRead: null, cachedWrite: null, thought: null, total: 110 } }),
      answered('a1'),
      ev({ type: 'turn.ended', turnId: 't2', stopReason: 'end_turn', usage: { inputTokens: null, outputTokens: null, costUsd: 0.15, contextUsed: null, contextSize: null }, tokens: null }),
    ];
    const turns = usageTurns({ id: 's1', agentId: 'claude-code', events });
    expect(turns.map((t) => [t.aside ?? false, Number(t.cost?.toFixed(2))])).toEqual([
      [false, 0.1],
      [true, 0.02],
      [false, 0.05],
    ]);
    expect(usageTotals(turns)).toMatchObject({ turns: 2, asides: 1, input: 1000, output: 110 });
  });
});

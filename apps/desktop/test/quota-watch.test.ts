import { QuotaSettings, type DistributiveOmit, type NewSessionEvent, type PromptBlock, type Session, type SessionEvent } from '@ade/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventBus } from '../src/host/bus.ts';
import { QuotaWatch, switchBrief } from '../src/host/quota-watch.ts';

/**
 * SR-11 scheduler with Vitest's fake timers and the watch's real (system) clock: no agent, no database. The log is an
 * in-memory list, published on the bus as the session service does.
 */
type Input = DistributiveOmit<NewSessionEvent, 'sessionId'>;

const SESSION: Session = {
  id: 's1',
  workspaceId: 'w1',
  title: 'Fix the login',
  agentId: 'claude-code',
  state: 'ready',
} as unknown as Session;

let bus: EventBus;
let log: SessionEvent[];
let prompts: { text: string; origin: string }[];
let session: Session;

function record(sessionId: string, e: Input, turnId?: string | null) {
  void turnId;
  const full = { ...e, sessionId, seq: log.length, ts: new Date().toISOString() } as SessionEvent;
  log.push(full);
  bus.emit('session.event', full);
  return full;
}

function makeWatch() {
  return new QuotaWatch({
    bus,
    record,
    prompt: async (_id, content: PromptBlock[], origin) => void prompts.push({ text: content.map((b) => ('text' in b ? b.text : '')).join(''), origin }),
    settings: () => QuotaSettings.parse({}),
    session: (id) => (id === session.id ? session : null),
    events: (_id, types) => (types ? log.filter((e) => types.includes(e.type)) : log.slice()),
    sessionsWithType: (type) => (log.some((e) => e.type === type) ? [session.id] : []),
    turnFiles: async () => [],
    changedFiles: async () => [],
    agents: async () => [],
    refreshInbox: () => undefined,
    audit: () => undefined,
  });
}

/** A turn that failed with the given error, then lets the watch read it. */
async function failedTurn(turnId: string, error: string) {
  record(session.id, { type: 'turn.started', turnId, index: 0 });
  record(session.id, { type: 'notice', level: 'error', text: error });
  record(session.id, { type: 'turn.ended', turnId, stopReason: 'error', usage: null });
  await Promise.resolve();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-30T12:47:00Z'));
  bus = new EventBus();
  log = [];
  prompts = [];
  session = { ...SESSION };
});

afterEach(() => {
  vi.useRealTimers();
});

describe('QuotaWatch scheduler (fake timers)', () => {
  it('fires at the armed time, not before', async () => {
    const watch = makeWatch();
    await failedTurn('t1', 'Usage limit reached. Try again in 2 hours.');
    watch.arm(session.id, new Date(Date.now() + 2 * 3_600_000).toISOString(), 'Continue where you stopped.', 0);
    await vi.advanceTimersByTimeAsync(2 * 3_600_000 - 1000);
    expect(prompts).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(prompts).toEqual([{ text: 'Continue where you stopped.', origin: 'quota-resume' }]);
    expect(log.filter((e) => e.type === 'quota.resumed')).toHaveLength(1);
    watch.dispose();
  });

  it('a wait of several days is re-checked in chunks and still fires once', async () => {
    const watch = makeWatch();
    await failedTurn('t1', 'You have hit your weekly limit. Resets in 3 days.');
    watch.arm(session.id, new Date(Date.now() + 3 * 86_400_000).toISOString(), 'Go on.', 0);
    await vi.advanceTimersByTimeAsync(3 * 86_400_000);
    expect(prompts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(86_400_000);
    expect(prompts).toHaveLength(1);
    watch.dispose();
  });

  it('a wall clock that jumps more than an hour past the time (sleep) marks it missed', async () => {
    const watch = makeWatch();
    await failedTurn('t1', 'Usage limit reached. Try again in 10 minutes.');
    watch.arm(session.id, new Date(Date.now() + 10 * 60_000).toISOString(), 'Go on.', 0);
    // The machine sleeps: the wall clock moves on while the timer has not fired yet.
    vi.setSystemTime(new Date(Date.now() + 3 * 3_600_000));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(prompts).toEqual([]);
    expect(log.filter((e) => e.type === 'quota.resume_cancelled')).toEqual([expect.objectContaining({ reason: 'missed' })]);
    expect(watch.get(session.id)).toMatchObject({ missed: true, armed: null });
    watch.dispose();
  });

  it('a timer up to an hour late still sends', async () => {
    const watch = makeWatch();
    await failedTurn('t1', 'Usage limit reached. Try again in 10 minutes.');
    watch.arm(session.id, new Date(Date.now() + 10 * 60_000).toISOString(), 'Go on.', 0);
    vi.setSystemTime(new Date(Date.now() + 50 * 60_000));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(prompts).toHaveLength(1);
    watch.dispose();
  });

  it('is not in Needs you while the session works again', async () => {
    const watch = makeWatch();
    await failedTurn('t1', 'Usage limit reached. Try again in 2 hours.');
    expect(watch.inbox()).toHaveLength(1);
    session = { ...session, state: 'working' };
    expect(watch.inbox()).toEqual([]);
    session = { ...session, state: 'ready' };
    expect(watch.inbox()).toHaveLength(1);
    watch.dispose();
  });

  it('cancel clears the timer', async () => {
    const watch = makeWatch();
    await failedTurn('t1', 'Usage limit reached. Try again in 10 minutes.');
    watch.arm(session.id, new Date(Date.now() + 10 * 60_000).toISOString(), 'Go on.', 0);
    watch.cancel(session.id);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(prompts).toEqual([]);
    expect(log.filter((e) => e.type === 'quota.resume_cancelled')).toEqual([expect.objectContaining({ reason: 'user' })]);
    watch.dispose();
  });

  it('survives a double start (StrictMode-like): a second watch on the same log arms one timer each, one send', async () => {
    const first = makeWatch();
    await failedTurn('t1', 'Usage limit reached. Try again in 10 minutes.');
    first.arm(session.id, new Date(Date.now() + 10 * 60_000).toISOString(), 'Go on.', 0);
    first.dispose();
    const second = makeWatch();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(prompts).toHaveLength(1);
    second.dispose();
  });

  it('a session that ends while armed is cancelled and never resumed', async () => {
    const watch = makeWatch();
    await failedTurn('t1', 'Usage limit reached. Try again in 10 minutes.');
    watch.arm(session.id, new Date(Date.now() + 10 * 60_000).toISOString(), 'Go on.', 0);
    session = { ...session, state: 'discarded' } as Session;
    record(session.id, { type: 'session.state_changed', from: 'ready', to: 'discarded', reason: null } as Input);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(prompts).toEqual([]);
    expect(log.filter((e) => e.type === 'quota.resume_cancelled')).toEqual([expect.objectContaining({ reason: 'ended' })]);
    watch.dispose();
  });
});

describe('switchBrief', () => {
  const input = { firstPrompt: 'Fix the login', laterPrompts: [], corrections: [], plan: [], failingCommand: null, receiptItems: [], fence: [], lastMessage: 'done half' };
  it('starts with who stopped, then the cut-off files, and leaves out the last message', () => {
    const text = switchBrief(input, [{ path: 'a.ts', additions: 1, deletions: 0, status: 'modified' }], ['a.ts'], 'usage', 'Claude Code');
    expect(text.split('\n\n')[0]).toBe('Claude Code stopped before finishing. Carry on with the task in the same worktree.');
    expect(text).toContain('These files changed in it:\n- a.ts');
    expect(text).toContain('> Fix the login');
    expect(text).not.toContain('done half');
  });
  it('stays under the hand-off limit by trimming the file lists first', () => {
    const many = Array.from({ length: 2000 }, (_, i) => `src/very/long/path/to/some/module/file-number-${i}.ts`);
    const text = switchBrief(
      input,
      many.map((path) => ({ path, additions: 1, deletions: 1, status: 'modified' })),
      many,
      'usage',
      'Codex',
    );
    expect(text.length).toBeLessThanOrEqual(10_000);
    expect(text).toContain('> Fix the login');
    expect(text).toContain('more');
  });
});

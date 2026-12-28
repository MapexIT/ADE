import { describe, expect, it } from 'vitest';
import { heldConversation, resumedConversation, sinceLastKnown } from '../src/handover.ts';

describe('SM-23 which conversation a CLI held', () => {
  it('reads the id a CLI was told to open', () => {
    expect(resumedConversation('claude --resume 1b2c-3d4e', 'claude-code')).toBe('1b2c-3d4e');
    expect(resumedConversation('codex resume th_123456', 'codex')).toBe('th_123456');
    expect(resumedConversation('opencode --session=ses_abcdef -m x', 'opencode')).toBe('ses_abcdef');
    expect(resumedConversation('claude', 'claude-code')).toBeNull();
    expect(resumedConversation('claude --resume', 'claude-code')).toBeNull();
    // `-s` is a sandbox for these, not a session.
    expect(resumedConversation('gemini -s --resume 1b2c-3d4e', 'gemini')).toBe('1b2c-3d4e');
    expect(resumedConversation('codex -s workspace-write resume th_123456', 'codex')).toBe('th_123456');
    expect(resumedConversation('codex resume --last', 'codex')).toBeNull();
  });

  const list = [
    { sessionId: 'asked-1', title: 'A', updatedAt: '2026-12-17T10:00:00Z' },
    { sessionId: 'other-1', title: 'B', updatedAt: '2026-12-17T12:00:00Z' },
    { sessionId: 'newest', title: 'C', updatedAt: '2026-12-17T13:00:00Z' },
  ];
  const at = (iso: string) => Date.parse(iso);
  it('takes the one that moved on while the CLI ran, and prefers the one it was told to open', () => {
    expect(heldConversation(list, 'claude', 'claude-code', at('2026-12-17T11:00:00Z'))?.sessionId).toBe('newest');
    expect(heldConversation(list, 'claude --resume other-1', 'claude-code', at('2026-12-17T11:00:00Z'))?.sessionId).toBe('other-1');
    // Nothing was said in it: still the one it was told to open, not the newest of the folder.
    expect(heldConversation(list, 'claude --resume asked-1', 'claude-code', at('2026-12-17T14:00:00Z'))?.sessionId).toBe('asked-1');
    expect(heldConversation(list, 'claude', 'claude-code', at('2026-12-17T14:00:00Z'))?.sessionId).toBe('newest');
    expect(heldConversation([], 'claude', 'claude-code', null)).toBeNull();
  });
});

describe('SM-23 what was said in the terminal', () => {
  const user = (text: string) => ({ type: 'user.message' as const, content: [{ type: 'text' as const, text }] });
  const agent = (text: string) => ({ type: 'agent.message.chunk' as const, text });
  it('keeps what follows the last message the session knows', () => {
    const replay = [user('one'), agent('1'), user('two'), agent('2'), user('three'), agent('3')];
    expect(sinceLastKnown(replay, [user('one'), user('two')])).toEqual(replay.slice(4));
    expect(sinceLastKnown(replay, [user('one'), user('two'), user('three')])).toEqual([]);
  });
  it('tells a repeated message apart by how often it was sent', () => {
    const replay = [user('go on'), agent('1'), user('go on'), agent('2'), user('go on'), agent('3')];
    expect(sinceLastKnown(replay, [user('go on'), user('go on')])).toEqual(replay.slice(4));
  });
  it('says so when the last known message is not there any more', () => {
    expect(sinceLastKnown([user('summary of before'), agent('x')], [user('something else entirely')])).toBeNull();
  });
});

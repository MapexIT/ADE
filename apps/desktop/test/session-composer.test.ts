import type { AgentOption } from '@ade/contracts';
import type { TimelineItem } from '@ade/session-core';
import { describe, expect, it } from 'vitest';
import { optionSummary } from '../src/renderer/src/lib/agent-options.ts';
import { fileAttachment, mentionAt, withMention } from '../src/renderer/src/lib/file-mention.ts';
import { recall, sentPrompts } from '../src/renderer/src/lib/prompt-history.ts';
import { lastAnswer, transcriptMarkdown } from '../src/renderer/src/lib/transcript.ts';

const user = (text: string, over: object = {}): TimelineItem => ({ kind: 'user', key: text, content: [{ type: 'text', text }], ...over }) as TimelineItem;
const agent = (text: string): TimelineItem => ({ kind: 'agent-message', key: text, messageId: text, text, streaming: false }) as unknown as TimelineItem;

describe('WA-19 file mentions', () => {
  it('finds the mention at the caret only when the @ starts a word', () => {
    expect(mentionAt('@', 1)).toEqual({ start: 0, end: 1, query: '', all: false });
    expect(mentionAt('look at @src/a and go', 14)).toEqual({ start: 8, end: 14, query: 'src/a', all: false });
    expect(mentionAt('see @!.env', 10)).toEqual({ start: 4, end: 10, query: '.env', all: true });
    expect(mentionAt('@node_modules/@types', 20)?.query).toBe('node_modules/@types');
    expect(mentionAt('look at @src/a and go', 21)).toBeNull();
    expect(mentionAt('mail me@example', 15)).toBeNull();
    expect(mentionAt('no mention', 10)).toBeNull();
  });

  it('replaces what was typed, keeps the rest and puts the caret after it', () => {
    const text = 'look at @sr and go';
    expect(withMention(text, mentionAt(text, 11)!, 'src/a.ts')).toEqual({ text: 'look at @src/a.ts and go', caret: 18 });
    expect(withMention('see @!.en', mentionAt('see @!.en', 9)!, '.env')).toEqual({ text: 'see @.env ', caret: 10 });
  });

  it('attaches pictures and text, and says why it refuses the rest', async () => {
    const png = new File([new Uint8Array([137, 80, 78, 71])], 'shot.png', { type: 'image/png' });
    await expect(fileAttachment(png, true)).resolves.toEqual({ type: 'image', data: 'iVBORw==', mimeType: 'image/png' });
    await expect(fileAttachment(png, false)).rejects.toThrow('does not take pictures');
    await expect(fileAttachment(new File(['hello'], 'a.txt'), null)).resolves.toMatchObject({ type: 'resource', name: 'a.txt', text: 'hello' });
    await expect(fileAttachment(new File(['a\0b'], 'a.bin'), null)).rejects.toThrow('not a text file');
    await expect(fileAttachment(new File(['x'.repeat(600_000)], 'big.txt'), null)).rejects.toThrow('larger than 512 KB');
  });
});

describe('WA-19 earlier prompts', () => {
  const prompts = sentPrompts([user('first'), agent('ok'), user('second'), user('a note', { noteFrom: {} }), user('first')]);

  it('lists what the user sent, newest first and once each', () => {
    expect(prompts).toEqual(['first', 'second']);
  });

  it('walks back and forth, and never replaces a draft', () => {
    expect(recall(prompts, -1, '', 'ArrowUp')).toEqual({ at: 0, text: 'first' });
    expect(recall(prompts, 0, 'first', 'ArrowUp')).toEqual({ at: 1, text: 'second' });
    expect(recall(prompts, 1, 'second', 'ArrowUp')).toBeNull();
    expect(recall(prompts, 1, 'second', 'ArrowDown')).toEqual({ at: 0, text: 'first' });
    expect(recall(prompts, 0, 'first', 'ArrowDown')).toEqual({ at: -1, text: '' });
    expect(recall(prompts, -1, '', 'ArrowDown')).toBeNull();
    expect(recall(prompts, 0, 'first, edited', 'ArrowUp')).toBeNull();
    expect(recall(prompts, -1, 'a draft', 'ArrowUp')).toBeNull();
    // Cleared after recalling: it starts again from the newest.
    expect(recall(prompts, 1, '', 'ArrowUp')).toEqual({ at: 0, text: 'first' });
  });
});

describe('WA-19 the conversation as Markdown', () => {
  it('keeps the words and one line per tool call', () => {
    const items = [
      { kind: 'turn', key: 't', turnId: 't', index: 0, stopReason: 'end_turn' },
      user('Fix it'),
      { kind: 'tool-call', key: 'c', title: 'Edit a.ts', status: 'completed' },
      { kind: 'command', key: 'd', command: 'echo "```"' },
      agent('Done.'),
    ] as unknown as TimelineItem[];
    expect(transcriptMarkdown('Task', 'Fake agent', items)).toBe('# Task\n\n## Turn 1\n\n**You**\n\nFix it\n\n- Edit a.ts (completed)\n\n````\n$ echo "```"\n````\n\n**Fake agent**\n\nDone.\n');
    expect(lastAnswer(items)).toBe('Done.');
    expect(lastAnswer([agent('  ')])).toBeNull();
  });
});

describe('WA-19 the settings button', () => {
  it('says the model, the effort and what is switched on', () => {
    const option = (over: Partial<AgentOption>): AgentOption => ({ id: 'x', name: 'X', description: null, category: null, value: 'a', choices: [{ value: 'a', name: 'A', description: null, group: null }], ...over });
    expect(optionSummary([option({ id: 'fast', name: 'Fast mode', value: true, choices: [] }), option({ category: 'thought_level' }), option({ category: 'model', value: 'unlisted' }), option({ category: 'other' })])).toEqual(['unlisted', 'A', 'Fast mode']);
    expect(optionSummary([])).toEqual([]);
  });
});

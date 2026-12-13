import { hostApi } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import { editedQueuedContent } from '../src/renderer/src/lib/queued-edit.ts';

const image = { type: 'image' as const, data: 'AAAA', mimeType: 'image/png' };
const file = { type: 'resource' as const, uri: 'file:///a.ts', name: 'a.ts', text: 'x', mimeType: null };

describe('SR-03 editing a queued message', () => {
  it('replaces the text and keeps the attachments in place', () => {
    expect(editedQueuedContent([{ type: 'text', text: 'old' }, image, file], '  new  ')).toEqual([{ type: 'text', text: 'new' }, image, file]);
    expect(editedQueuedContent([file, { type: 'text', text: 'old' }, { type: 'text', text: 'more' }], 'new')).toEqual([file, { type: 'text', text: 'new' }, { type: 'text', text: 'more' }]);
  });

  it('puts the text in front of a message that had none', () => {
    expect(editedQueuedContent([image], 'look')).toEqual([{ type: 'text', text: 'look' }, image]);
  });

  it('refuses blank text', () => {
    expect(editedQueuedContent([{ type: 'text', text: 'old' }, image], '   \n')).toBeNull();
  });

  it('the IPC schema refuses an empty message', () => {
    const schema = hostApi['sessions.editQueued'].input;
    const base = { sessionId: 's1', id: 'q1' };
    expect(schema.safeParse({ ...base, content: [{ type: 'text', text: ' ' }] }).success).toBe(false);
    expect(schema.safeParse({ ...base, content: [] }).success).toBe(false);
    expect(schema.safeParse({ ...base, content: [{ type: 'text', text: 'hi' }] }).success).toBe(true);
    expect(schema.safeParse({ ...base, content: [{ type: 'text', text: '' }, image] }).success).toBe(true);
  });
});

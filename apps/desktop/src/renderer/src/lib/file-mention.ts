import type { PromptBlock } from '@ade/contracts';

/** The `@path` being typed at the caret: where it starts and what follows the @. */
export interface Mention {
  start: number;
  end: number;
  query: string;
}

/** WA-19: the mention the caret is in, when an @ starts a word. An email address or `foo@bar` is not one. Pure. */
export function mentionAt(text: string, caret: number): Mention | null {
  const before = text.slice(0, caret);
  const m = /(?:^|\s)@([^\s@]*)$/.exec(before);
  if (!m) return null;
  const query = m[1] ?? '';
  return { start: caret - query.length - 1, end: caret, query };
}

/** The text with the mention replaced by the picked path, and where the caret goes. Pure. */
export function withMention(text: string, mention: Mention, path: string): { text: string; caret: number } {
  const inserted = `@${path} `;
  const rest = text.slice(mention.end).replace(/^ /, '');
  return { text: `${text.slice(0, mention.start)}${inserted}${rest}`, caret: mention.start + inserted.length };
}

/** Pictures larger than this are refused: they are stored with the session and sent whole. */
export const MAX_PICTURE_BYTES = 5 * 1024 * 1024;
/** Text files dropped from outside the worktree. */
export const MAX_TEXT_BYTES = 512 * 1024;

/** Reads a pasted or dropped file as an attachment. Throws, with words for the user, when it cannot be attached. */
export async function fileAttachment(file: File, pictures: boolean | null): Promise<PromptBlock> {
  const name = file.name || 'Pasted picture';
  if (file.type.startsWith('image/')) {
    if (pictures === false) throw new Error('This agent does not take pictures.');
    if (file.size > MAX_PICTURE_BYTES) throw new Error(`${name} is larger than 5 MB.`);
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { type: 'image', data: btoa(binary), mimeType: file.type };
  }
  if (file.size > MAX_TEXT_BYTES) throw new Error(`${name} is larger than 512 KB.`);
  const text = await file.text();
  if (text.includes('\0')) throw new Error(`${name} is not a text file or a picture.`);
  return { type: 'resource', uri: `ade://${encodeURIComponent(name)}`, name, text, mimeType: 'text/plain' };
}

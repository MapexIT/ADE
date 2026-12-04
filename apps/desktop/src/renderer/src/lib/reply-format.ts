import { create } from 'zustand';

/** WA-18: whether agent replies show as formatted Markdown (the default) or as the plain text the agent sent. */
export type ReplyFormat = 'markdown' | 'plain';

export const REPLY_FORMAT_KEY = 'ade.replies.format';

export const parseReplyFormat = (raw: string | null): ReplyFormat => (raw === 'plain' ? 'plain' : 'markdown');

const read = (): ReplyFormat => {
  try {
    return parseReplyFormat(localStorage.getItem(REPLY_FORMAT_KEY));
  } catch {
    return 'markdown';
  }
};

interface ReplyFormatState {
  format: ReplyFormat;
  setFormat(format: ReplyFormat): void;
}

export const useReplyFormat = create<ReplyFormatState>((set) => ({
  format: read(),
  setFormat(format) {
    try {
      localStorage.setItem(REPLY_FORMAT_KEY, format);
    } catch {
      // not kept; the choice lasts until the app closes
    }
    set({ format });
  },
}));

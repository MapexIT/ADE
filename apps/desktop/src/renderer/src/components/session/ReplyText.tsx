import { useReplyFormat } from '../../lib/reply-format.ts';
import { Markdown } from '../Markdown.tsx';

/** WA-18: an agent reply, as Markdown (the default) or as the plain text the agent sent, per the user's choice. */
export function ReplyText({ text, className = '' }: { text: string; className?: string }) {
  const format = useReplyFormat((s) => s.format);
  if (format === 'plain') return <div className={`whitespace-pre-wrap select-text ${className}`}>{text}</div>;
  return <Markdown source={text} className={className} />;
}

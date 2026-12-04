import { Pilcrow } from 'lucide-react';
import { Button } from '@ade/ui';
import { useReplyFormat } from '../../lib/reply-format.ts';
import { Markdown } from '../Markdown.tsx';

/** WA-18: an agent reply, as Markdown (the default) or as the plain text the agent sent, per the user's choice. */
export function ReplyText({ text, className = '' }: { text: string; className?: string }) {
  const format = useReplyFormat((s) => s.format);
  if (format === 'plain') return <div className={`whitespace-pre-wrap select-text ${className}`}>{text}</div>;
  return <Markdown source={text} className={className} />;
}

/** WA-18: the session header's switch between formatted and plain replies. Kept across sessions and restarts. */
export function ReplyFormatToggle() {
  const format = useReplyFormat((s) => s.format);
  const setFormat = useReplyFormat((s) => s.setFormat);
  const markdown = format === 'markdown';
  return (
    <Button
      size="dense"
      variant="ghost"
      aria-pressed={markdown}
      data-testid="reply-format"
      title={markdown ? 'Replies show formatted. Select to show the plain text the agent sent.' : 'Replies show as plain text. Select to format them as Markdown.'}
      onClick={() => setFormat(markdown ? 'plain' : 'markdown')}
      icon={<Pilcrow className="size-4" aria-hidden="true" />}
    >
      {markdown ? 'Markdown' : 'Plain text'}
    </Button>
  );
}

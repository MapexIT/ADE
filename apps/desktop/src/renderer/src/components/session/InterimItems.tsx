import { Brain, MessageSquareDashed } from 'lucide-react';
import { ReplyText } from './ReplyText.tsx';

/**
 * WA-01 readability: what the agent says on its way to an answer. Quieter than the final answer on every cue the eye
 * reads before it reads words: grey, not white or violet; smaller type; no card, only a thin grey rule; a small label.
 */
export function InterimReply({ text }: { text: string }) {
  return (
    <div className="flex max-w-[min(85%,75ch)] flex-col gap-1 border-l-2 border-line pl-3" data-testid="interim-reply">
      <span className="flex items-center gap-1.5 text-[11px] font-medium tracking-wide text-ink-muted uppercase">
        <MessageSquareDashed className="size-3" aria-hidden="true" />
        Update
      </span>
      <ReplyText text={text} className="text-[13px] text-ink-muted" />
    </div>
  );
}

/** The agent's thinking: folded, italic, behind a dashed rule, so it never reads as an answer. */
export function ThoughtItem({ text, streaming, elided }: { text: string; streaming: boolean; elided: boolean }) {
  return (
    <details className="group max-w-[85%] border-l-2 border-dashed border-line pl-3 text-[12px] text-ink-muted">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 font-medium tracking-wide uppercase hover:text-ink [&::-webkit-details-marker]:hidden">
        <Brain className="size-3" aria-hidden="true" />
        Thinking{streaming ? '…' : ''}
      </summary>
      <div className="mt-1 whitespace-pre-wrap italic leading-relaxed">{elided ? 'Loading…' : text}</div>
    </details>
  );
}

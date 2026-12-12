import { Check, Copy } from 'lucide-react';
import { Button } from '@ade/ui';
import { useEffect, useState } from 'react';
import { copyText } from '../../lib/clipboard.ts';
import type { FinalAnswerMark } from '../../lib/final-answer.ts';
import { ReplyText } from './ReplyText.tsx';
import { Tooltip } from '../Tooltip.tsx';

/**
 * WA-17: a turn's final answer, set apart from the agent's working messages: a violet edge, a labelled header and a
 * copy icon button. The label says in words why it is the last one, so the colour is never the only signal.
 */
export function FinalAnswer({ mark }: { mark: FinalAnswerMark }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <section aria-label={mark.label} className="flex max-w-[85%] flex-col gap-1.5 rounded-[var(--radius)] border border-line border-l-[3px] border-l-accent bg-surface px-3 py-2.5">
      <div className="flex items-center gap-2">
        <span className="text-[12px] font-semibold text-accent-soft">{mark.label}</span>
        <span className="ml-auto text-[12px] text-ink-muted" aria-live="polite">
          {copied ? 'Copied' : ''}
        </span>
        <Tooltip label="Copy">
          <Button
            size="icon"
            variant="ghost"
            aria-label={`Copy ${mark.label === 'Final answer' ? 'final answer' : 'last answer'}`}
            onClick={() => void copyText(mark.text, 'Answer copied.').then((ok) => ok && setCopied(true))}
          >
            {copied ? <Check className="size-4" aria-hidden="true" /> : <Copy className="size-4" aria-hidden="true" />}
          </Button>
        </Tooltip>
      </div>
      <ReplyText text={mark.text} />
    </section>
  );
}

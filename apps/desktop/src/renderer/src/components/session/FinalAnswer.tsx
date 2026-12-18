import './final-answer.css';
import { Check, CircleSlash, Copy, Sparkles } from 'lucide-react';
import { Button, cx } from '@ade/ui';
import { useEffect, useState } from 'react';
import { copyText } from '../../lib/clipboard.ts';
import type { FinalAnswerMark } from '../../lib/final-answer.ts';
import { ReplyText } from './ReplyText.tsx';
import { Tooltip } from '../Tooltip.tsx';

/**
 * WA-17: a turn's final answer, set apart from the agent's working messages: a lit frame over the full width, a larger
 * labelled header and a copy button. The label says in words why it is the last one, so the light is never the only
 * signal. Only the newest answer glows.
 */
export function FinalAnswer({ mark }: { mark: FinalAnswerMark }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const finished = mark.label === 'Final answer';
  const Icon = finished ? Sparkles : CircleSlash;
  return (
    <section aria-label={mark.label} data-latest={mark.latest || undefined} className={cx('ade-answer flex flex-col gap-3 rounded-[var(--radius-card)] pb-4 pl-5 pr-4 pt-2.5', mark.latest && 'ade-answer-latest')}>
      <div className="relative flex items-center gap-2.5">
        <span className={cx('flex size-6 items-center justify-center rounded-[var(--radius-small)]', mark.latest ? 'bg-accent text-accent-ink' : 'bg-accent-tint text-accent-soft')}>
          <Icon className="size-3.5" aria-hidden="true" />
        </span>
        <span className="text-[12px] font-semibold tracking-wide text-accent-soft uppercase">{mark.label}</span>
        <span className="ml-auto text-[12px] text-ink-muted" aria-live="polite">
          {copied ? 'Copied' : ''}
        </span>
        <Tooltip label="Copy">
          <Button
            size="icon"
            variant="ghost"
            aria-label={`Copy ${finished ? 'final answer' : 'last answer'}`}
            onClick={() => void copyText(mark.text, 'Answer copied.').then((ok) => ok && setCopied(true))}
          >
            {copied ? <Check className="size-4" aria-hidden="true" /> : <Copy className="size-4" aria-hidden="true" />}
          </Button>
        </Tooltip>
      </div>
      {/* Lines of about 75 characters read best; paragraphs get room. */}
      <ReplyText text={mark.text} className={cx('relative max-w-[75ch] text-[14px] leading-6 text-ink [&[data-markdown]]:gap-3', mark.latest && 'text-[15px] leading-7')} />
    </section>
  );
}

import { CircleCheckBig, Circle } from 'lucide-react';
import { Badge, cx } from '@ade/ui';
import { host } from '../../lib/bridge.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { Tooltip } from '../Tooltip.tsx';

/**
 * AP-11: Auto Answers for this session. A real checkbox, drawn as one button: lit violet with a filled check while on,
 * plain with an empty circle while off, and the state also said in words.
 */
export function AutoAnswersToggle({ sessionId, disabled }: { sessionId: string; disabled?: boolean }) {
  const on = useStore((s) => s.views[sessionId]?.autoAnswers ?? false);
  const Icon = on ? CircleCheckBig : Circle;
  return (
    <Tooltip label={on ? 'Auto answers is on: the agent’s questions are answered with the recommended option and it keeps working.' : 'Auto answers is off: the agent’s questions wait for you.'}><label
      className={cx(
        'relative inline-flex h-9 shrink-0 cursor-pointer select-none items-center gap-1.5 rounded-[var(--radius-small)] border px-2 text-[12px] transition-[background-color,border-color,color,box-shadow] duration-150 ease-out motion-reduce:transition-none',
        'has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent',
        on
          ? 'border-accent bg-accent-strong font-semibold text-accent-ink shadow-[0_0_0_1px_var(--accent),0_6px_18px_-6px_var(--accent-glow)]'
          : 'border-line bg-transparent text-ink-muted hover:border-line-strong hover:text-ink',
        disabled && 'cursor-not-allowed opacity-45',
      )}
      data-testid="auto-answers"
      data-state={on ? 'on' : 'off'}
    >
      <input
        type="checkbox"
        className="sr-only"
        checked={on}
        disabled={disabled}
        onChange={(e) => void attempt(() => host.call('sessions.setAutoAnswers', { sessionId, enabled: e.target.checked }))}
      />
      <Icon className="size-3.5" aria-hidden="true" />
      Auto answers
      <Badge tone={on ? 'accent' : 'neutral'} className="px-1.5 py-0 text-[11px] leading-4 font-semibold">
        {on ? 'On' : 'Off'}
      </Badge>
    </label></Tooltip>
  );
}

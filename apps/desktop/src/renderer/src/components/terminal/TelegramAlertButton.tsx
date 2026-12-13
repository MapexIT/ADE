import { BellOff, BellRing } from 'lucide-react';
import { Button, cx } from '@ade/ui';
import type { TerminalInfo } from '@ade/contracts';
import { useTelegram } from '../../lib/telegram.ts';
import { setTerminalTelegram, telegramButtonState } from '../../lib/telegram-alerts.ts';
import { Tooltip } from '../Tooltip.tsx';

/**
 * SM-22: Telegram alerts for one smart PowerShell or bash terminal. Lit violet with a ringing bell while on; a plain,
 * crossed-out bell while off. While Telegram is not set up or not switched on it stays focusable but disabled
 * (`aria-disabled`), so its tooltip can say why.
 */
export function TelegramAlertButton({ terminal }: { terminal: TerminalInfo & { exited: boolean } }) {
  const status = useTelegram((t) => t.status);
  const state = telegramButtonState(terminal, status);
  if (!state) return null;
  const on = state.pressed;
  return (
    <Tooltip label={state.disabled ? 'Telegram alerts unavailable' : on ? 'Telegram alerts on for this terminal' : 'Telegram alerts off for this terminal'} description={state.description}>
      <Button
        size="icon"
        variant="ghost"
        aria-label={state.label}
        aria-pressed={state.disabled ? undefined : on}
        aria-disabled={state.disabled || undefined}
        data-state={state.disabled ? 'unavailable' : on ? 'on' : 'off'}
        className={cx(state.disabled ? 'cursor-not-allowed opacity-45' : on ? '!border-accent !bg-accent-tint !text-accent-soft shadow-[0_0_14px_-4px_var(--accent-glow)]' : '!text-ink-muted')}
        onClick={() => {
          if (!state.disabled) void setTerminalTelegram(terminal.id, !on);
        }}
      >
        {on ? <BellRing className="size-4" aria-hidden="true" /> : <BellOff className="size-4" aria-hidden="true" />}
      </Button>
    </Tooltip>
  );
}

import * as RadixTooltip from '@radix-ui/react-tooltip';
import { Kbd } from '@ade/ui';
import type { ReactNode } from 'react';

export const TooltipProvider = RadixTooltip.Provider;

/**
 * A short label shown on hover and keyboard focus. The trigger keeps its own accessible name; the tooltip
 * only repeats and extends it, so nothing depends on seeing it. It replaces the bare `title` attribute (UI-R2): a
 * `title` never shows on keyboard focus. With no label (`undefined`, `null`, `false` or empty) it never opens, and
 * the tree keeps its shape, so a hint that comes and goes (a disabled reason) never remounts the trigger. A long
 * label (a sentence) is set in regular weight; line breaks in it are kept.
 */
export function Tooltip({
  label,
  description,
  shortcut,
  side = 'bottom',
  open,
  onOpenChange,
  children,
}: {
  label: string | null | undefined | false;
  description?: string;
  shortcut?: string;
  side?: 'top' | 'bottom' | 'left' | 'right';
  /** Controlled open state, for a trigger that must keep its tooltip shut at times (a menu trigger after its menu). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}) {
  const sentence = !!label && label.length > 60;
  return (
    <RadixTooltip.Root open={label ? open : false} onOpenChange={onOpenChange}>
      <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
      {label ? (
      <RadixTooltip.Portal>
        <RadixTooltip.Content
          side={side}
          sideOffset={8}
          collisionPadding={8}
          className="ade-tip z-50 flex max-w-64 flex-col gap-1 rounded-[var(--radius)] border border-line bg-[var(--surface-glass)] px-3 py-2 text-[12px] shadow-[var(--shadow-pop)] backdrop-blur-xl"
        >
          <span className={`flex items-center justify-between gap-3 whitespace-pre-line text-ink ${sentence ? 'font-normal' : 'font-semibold'}`}>
            {label}
            {shortcut ? <Kbd>{shortcut}</Kbd> : null}
          </span>
          {description ? <span className="text-ink-muted">{description}</span> : null}
        </RadixTooltip.Content>
      </RadixTooltip.Portal>
      ) : null}
    </RadixTooltip.Root>
  );
}

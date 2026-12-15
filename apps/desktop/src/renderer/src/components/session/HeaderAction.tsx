import { cx } from '@ade/ui';
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Tooltip } from '../Tooltip.tsx';

export interface HeaderActionProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  /** The button's name, kept as real (screen-reader) text inside it and repeated in the tooltip. */
  label: string;
  /** More words for the tooltip. */
  description?: string;
  icon: ReactNode;
  /** A short visible figure next to the icon, such as a count. The label already says it in words. */
  badge?: ReactNode;
  pressed?: boolean;
  /** False while what the button opens is open, so the tooltip never sits under it. */
  tip?: boolean;
}

/**
 * The session header's compact action: an icon button with its name in a tooltip and in screen-reader text, so the
 * header fits on one line without dropping any control.
 */
export const HeaderAction = forwardRef<HTMLButtonElement, HeaderActionProps>(function HeaderAction(
  { label, description, icon, badge, pressed, tip = true, className, type = 'button', ...rest },
  ref,
) {
  return (
    <Tooltip label={tip ? label : undefined} description={description}>
      <button
        ref={ref}
        type={type}
        aria-pressed={pressed}
        className={cx(
          'inline-flex h-9 min-w-9 shrink-0 items-center justify-center gap-1 rounded-[var(--radius)] border px-2 text-[12px] select-none',
          'transition-[background-color,border-color,color] duration-[var(--motion)] ease-[var(--ease)] motion-reduce:transition-none',
          'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:pointer-events-none disabled:opacity-45',
          pressed ? 'border-accent bg-accent-tint text-accent-soft' : 'border-transparent text-ink-muted hover:bg-surface-raised hover:text-ink',
          className,
        )}
        {...rest}
      >
        {icon}
        <span className="sr-only">{label}</span>
        {badge !== undefined && badge !== null ? (
          <span aria-hidden="true" className="tabular-nums">
            {badge}
          </span>
        ) : null}
      </button>
    </Tooltip>
  );
});

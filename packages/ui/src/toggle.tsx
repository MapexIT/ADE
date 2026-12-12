import { forwardRef } from 'react';
import { Button, cx, type ButtonProps } from './components.tsx';

/**
 * A button that stays on or off (`aria-pressed`), drawn as a pressed control rather than a primary action: soft violet
 * text on the accent tint with an accent line while on, plain while off. Keep `primary` for the one main action of a
 * region. Several of them side by side in a `role="group"` read as a segmented control.
 */
export const ToggleButton = forwardRef<HTMLButtonElement, Omit<ButtonProps, 'variant' | 'aria-pressed'> & { pressed: boolean }>(function ToggleButton(
  { pressed, className, size = 'dense', ...rest },
  ref,
) {
  return (
    <Button
      ref={ref}
      size={size}
      variant="secondary"
      aria-pressed={pressed}
      className={cx(pressed && '!border-accent !bg-accent-tint font-semibold !text-accent-soft', className)}
      {...rest}
    />
  );
});

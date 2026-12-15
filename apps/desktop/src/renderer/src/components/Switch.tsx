import { cx } from '@ade/ui';
import { forwardRef, type ButtonHTMLAttributes } from 'react';

export interface SwitchProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onChange' | 'onClick' | 'children'> {
  checked: boolean;
  onCheckedChange(checked: boolean): void;
}

/** An on/off setting as a real `switch` button. Give it a label (`aria-label`, or a `label` for its id). */
export const Switch = forwardRef<HTMLButtonElement, SwitchProps>(function Switch({ checked, onCheckedChange, className, ...rest }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onCheckedChange(!checked)}
      className={cx(
        'relative h-6 w-11 shrink-0 rounded-full border transition-colors duration-150 disabled:opacity-45',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        checked ? 'border-accent bg-accent' : 'border-line-strong bg-surface-sunken',
        className,
      )}
      {...rest}
    >
      <span aria-hidden="true" className={cx('absolute top-0.5 size-4.5 rounded-full bg-ink transition-[left] duration-150 motion-reduce:transition-none', checked ? 'left-[22px]' : 'left-0.5')} />
    </button>
  );
});

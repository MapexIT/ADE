import { Check, X } from 'lucide-react';
import { cx } from '@ade/ui';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Tooltip } from './Tooltip.tsx';

export const nameIconButton =
  'inline-flex size-7 shrink-0 items-center justify-center rounded-[var(--radius-small)] text-ink-muted transition-[background-color,color,opacity] duration-[var(--motion)] ease-[var(--ease)] hover:bg-surface-raised hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

/**
 * PL-11 and TM-01: a name, typed in place. Enter, the tick or a click elsewhere saves; Escape or the cross leaves it as
 * it was. `save` says whether it was saved (the field stays open when it was not). Emptied, the owner goes back to the
 * name it derives, shown as the placeholder. Survives a double mount (React StrictMode): the effect undoes itself.
 */
export function InlineNameField({
  initial,
  placeholder,
  maxLength,
  label,
  save,
  cancel,
  className,
  size = 'md',
}: {
  initial: string;
  placeholder: string;
  maxLength: number;
  /** The field's accessible name, such as "Session name". */
  label: string;
  save(typed: string): Promise<boolean>;
  cancel(): void;
  className?: string;
  size?: 'sm' | 'md';
}) {
  const [name, setName] = useState(initial);
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const latest = useRef(name);
  latest.current = name;
  const saving = useRef(false);
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (saving.current) return;
    saving.current = true;
    try {
      await save(latest.current);
    } finally {
      saving.current = false;
    }
  };
  const submitRef = useRef(submit);
  submitRef.current = submit;

  useEffect(() => {
    const opened = Date.now();
    input.current?.focus();
    input.current?.select();
    // The menu or palette this was chosen from hands the focus back to its own button as it closes.
    const keep = () => {
      if (Date.now() - opened < 500) setTimeout(() => input.current?.focus(), 0);
    };
    const field = input.current;
    field?.addEventListener('blur', keep);
    const outside = (e: PointerEvent) => {
      if (e.target instanceof Node && !form.current?.contains(e.target)) void submitRef.current();
    };
    document.addEventListener('pointerdown', outside, true);
    return () => {
      field?.removeEventListener('blur', keep);
      document.removeEventListener('pointerdown', outside, true);
    };
  }, []);

  return (
    <form
      ref={form}
      onSubmit={(e) => void submit(e)}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        cancel();
      }}
      className={cx('flex min-w-0 items-center gap-0.5', className)}
    >
      <input
        ref={input}
        value={name}
        maxLength={maxLength}
        aria-label={label}
        placeholder={placeholder}
        onChange={(e) => setName(e.target.value)}
        className={cx(
          'h-7 min-w-0 flex-1 rounded-[var(--radius-small)] border border-line-control bg-bg px-2 font-semibold text-ink placeholder:font-normal placeholder:text-ink-muted focus:border-accent focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-accent',
          size === 'sm' ? 'text-[12.5px]' : 'text-[13px]',
        )}
      />
      <Tooltip label="Save" shortcut="Enter">
        <button type="submit" aria-label="Save name" className={nameIconButton}>
          <Check className="size-4" aria-hidden="true" />
        </button>
      </Tooltip>
      <Tooltip label="Cancel" shortcut="Esc">
        <button type="button" aria-label="Cancel renaming" className={nameIconButton} onClick={cancel}>
          <X className="size-4" aria-hidden="true" />
        </button>
      </Tooltip>
    </form>
  );
}

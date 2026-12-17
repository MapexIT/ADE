import { cx } from '@ade/ui';
import { pageLetter } from '../../lib/own-page-names.ts';

/** PL-19: a page of the user's has its first letter in a dashed frame; ADE's pages have a drawn icon without one. */
export function OwnPageIcon({ name, className }: { name: string; className?: string }) {
  return (
    <span
      aria-hidden="true"
      data-testid="own-page-icon"
      className={cx('relative inline-flex shrink-0 items-center justify-center rounded-[5px] border border-dashed border-accent-soft leading-none font-semibold text-accent-soft', className ?? 'size-[18px] text-[11px]')}
    >
      {pageLetter(name)}
    </span>
  );
}

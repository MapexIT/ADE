import { forwardRef, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode } from 'react';

export const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' ');

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'attention';
type Size = 'dense' | 'normal';
/** `icon` is a square 36 px button for one icon and no words; it needs an `aria-label` and a Tooltip. */
type ButtonSize = Size | 'icon';

const VARIANTS: Record<Variant, string> = {
  primary:
    'bg-accent-strong bg-linear-to-b from-accent-strong to-accent-hover text-accent-ink font-semibold border border-accent shadow-[0_1px_0_rgb(255_255_255/0.22)_inset,0_0_18px_-4px_var(--accent-glow)] hover:bg-accent-hover hover:border-accent-soft hover:shadow-[0_1px_0_rgb(255_255_255/0.28)_inset,0_0_26px_-2px_var(--accent-glow)]',
  secondary:
    'bg-surface-raised/60 text-ink border border-line shadow-[inset_0_1px_0_rgb(196_181_253/0.06)] hover:border-accent/60 hover:bg-surface-raised hover:shadow-[inset_0_1px_0_rgb(196_181_253/0.12),0_0_16px_-6px_var(--accent-glow)]',
  ghost: 'bg-transparent text-ink-muted border border-transparent hover:text-ink hover:bg-surface-raised',
  danger: 'bg-transparent text-danger font-semibold border border-danger-line hover:bg-danger-tint',
  attention:
    'bg-attention-tint text-attention font-semibold border border-attention-line hover:bg-accent-tint hover:shadow-[0_6px_18px_-6px_var(--accent-glow)]',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: ButtonSize;
  icon?: ReactNode;
  /** While true the icon becomes a spinner and the button ignores clicks (WA-11). */
  busy?: boolean;
}

/**
 * Real `button` elements only (accessibility rule). Dense toolbars use 36 px, elsewhere 44 px. An icon-only button
 * uses `size="icon"` (36 px square, no padding), an `aria-label` and a Tooltip.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'normal', icon, busy = false, className, children, type = 'button', ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cx(
        'inline-flex items-center justify-center gap-2 rounded-[var(--radius)] text-[13px] whitespace-nowrap select-none',
        'transition-[background-color,border-color,color,box-shadow,transform] duration-[var(--motion)] ease-[var(--ease)]',
        'active:scale-[0.97] motion-reduce:active:scale-100 disabled:pointer-events-none disabled:opacity-45',
        size === 'icon' ? 'size-9 min-h-9 min-w-9 shrink-0 px-0 [&_svg]:shrink-0' : size === 'dense' ? 'min-h-9 px-3' : 'min-h-11 px-3',
        VARIANTS[variant],
        busy && 'pointer-events-none',
        className,
      )}
      aria-busy={busy || undefined}
      {...rest}
    >
      {busy ? <Spinner /> : icon}
      {children}
    </button>
  );
});

/** WA-11: a small turning arc for something that is working. Static under reduced motion. */
export function Spinner({ className, label }: { className?: string; label?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      className={cx('ade-spinner size-4 shrink-0', className)}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeOpacity="0.22" strokeWidth="2" />
      <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeDasharray="11 27" />
    </svg>
  );
}

/**
 * WA-11: a waiting line: three softly breathing dots and what ADE is waiting for. It fades in after a moment, so a
 * quick load never flashes it.
 */
export function Waiting({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span role="status" className={cx('ade-waiting inline-flex items-center gap-2 text-ink-muted', className)}>
      <span className="ade-dots inline-flex gap-[3px]" aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
      <span>{children}</span>
    </span>
  );
}

/**
 * A still placeholder in the shape of what is loading: a title bar and a few lines. It fades in after a moment like
 * `Waiting`, so a quick load never flashes it, and it never shimmers (WA-11: no other loading animations).
 */
export function Skeleton({ lines = 3, label, className }: { lines?: number; label: string; className?: string }) {
  return (
    <div role="status" aria-label={label} className={cx('ade-waiting flex flex-col gap-2.5', className)}>
      <span aria-hidden="true" className="h-5 w-1/3 rounded-[var(--radius-small)] bg-surface-raised" />
      {Array.from({ length: lines }, (_, i) => (
        <span
          key={i}
          aria-hidden="true"
          className={cx('h-3.5 rounded-[var(--radius-small)] bg-surface-raised/60', i === lines - 1 ? 'w-2/3' : 'w-full')}
        />
      ))}
    </div>
  );
}

type Tone = 'neutral' | 'accent' | 'attention' | 'danger' | 'ok';
const TONES: Record<Tone, string> = {
  neutral: 'border border-line bg-surface-raised/50 text-ink-muted',
  accent: 'border border-accent/60 text-accent-soft bg-accent-tint',
  attention: 'bg-attention-tint text-attention font-semibold border border-attention-line',
  danger: 'bg-danger-tint text-danger font-semibold border border-danger-line',
  ok: 'bg-ok-tint text-ok border border-accent/30',
};

/** A status pill. Always carries a word, never colour alone. */
export function Badge({
  tone = 'neutral',
  className,
  children,
  ...rest
}: HTMLAttributes<HTMLSpanElement> & { tone?: Tone }) {
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1.5 rounded-[var(--radius-small)] px-2 py-0.5 text-[12px] leading-5 whitespace-nowrap tabular-nums transition-colors duration-[var(--motion)]',
        TONES[tone],
        className,
      )}
      {...rest}
    >
      {children}
    </span>
  );
}

export function Card({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cx(
        'rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-soft)] transition-[border-color,box-shadow] duration-[var(--motion)] ease-[var(--ease)]',
        className,
      )}
      {...rest}
    />
  );
}

export function SectionLabel({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cx('font-mono text-[11px] font-medium tracking-[0.1em] uppercase text-ink-muted', className)}
      {...rest}
    />
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="rounded-[var(--radius-small)] border border-line border-b-line-strong bg-surface-raised px-1.5 py-0.5 font-mono text-[11px] text-ink-muted">
      {children}
    </kbd>
  );
}

/**
 * Empty states say what the area is for and offer the one obvious next action (UI rule). The title is a heading (`h2`
 * by default, `level` for another), so heading navigation finds it (UI-R7).
 */
export function EmptyState({
  title,
  body,
  action,
  icon,
  level = 2,
}: {
  title: string;
  body: string;
  action?: ReactNode;
  icon?: ReactNode;
  level?: 2 | 3 | 4;
}) {
  const Heading = `h${level}` as const;
  return (
    <div className="ade-grid flex h-full min-h-40 flex-col items-center justify-center gap-3 p-8 text-center">
      {icon ? (
        <div aria-hidden="true" className="ade-corners ade-corners-small relative flex size-11 items-center justify-center rounded-[var(--radius-small)] border border-accent/30 bg-accent-tint text-accent-soft shadow-[0_0_28px_-6px_var(--accent-glow)]">
          {icon}
        </div>
      ) : null}
      <Heading className="m-0 text-[16px] font-semibold tracking-[-0.01em] text-ink">{title}</Heading>
      <p className="max-w-md text-ink-muted">{body}</p>
      {action}
    </div>
  );
}

export function Tabs<T extends string>({
  value,
  onChange,
  items,
  label,
  size = 'normal',
  line = true,
}: {
  value: T;
  onChange: (v: T) => void;
  items: { value: T; label: ReactNode }[];
  label: string;
  size?: Size;
  /** False when the row the tabs sit in draws the line, over its full width. */
  line?: boolean;
}) {
  const list = useRef<HTMLDivElement>(null);
  // One underline that slides to the selected tab (200 ms, ease-out; it jumps under reduced motion, where the
  // duration token is 0 ms). The first placement does not slide in from the edge.
  const [bar, setBar] = useState<{ left: number; top: number; width: number; ready: boolean } | null>(null);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const place = () => {
      const tab = el.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      if (!tab) return setBar(null);
      const next = { left: tab.offsetLeft + 8, top: tab.offsetTop + tab.offsetHeight - 1, width: Math.max(0, tab.offsetWidth - 16) };
      setBar((cur) =>
        cur && cur.left === next.left && cur.top === next.top && cur.width === next.width ? cur : { ...next, ready: cur !== null },
      );
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(el);
    return () => observer.disconnect();
  }, [value, items.length]);
  return (
    <div ref={list} role="tablist" aria-label={label} className={cx('relative flex flex-wrap gap-1', line && 'border-b border-line')}>
      {items.map((it) => (
        <button
          key={it.value}
          type="button"
          role="tab"
          aria-selected={value === it.value}
          onClick={() => onChange(it.value)}
          className={cx(
            'relative px-3 text-[13px] transition-colors duration-[var(--motion)] ease-[var(--ease)]',
            size === 'dense' ? 'min-h-9' : 'min-h-11',
            value === it.value ? 'font-semibold text-ink' : 'text-ink-muted hover:text-ink',
          )}
        >
          {it.label}
        </button>
      ))}
      {bar ? (
        <span
          aria-hidden="true"
          className={cx(
            'pointer-events-none absolute left-0 h-0.5 rounded-full bg-accent shadow-[0_0_10px_var(--accent)]',
            bar.ready && 'transition-[transform,width] duration-[var(--motion-slow)] ease-[var(--ease)]',
          )}
          style={{ top: bar.top, width: bar.width, transform: `translateX(${bar.left}px)` }}
        />
      ) : null}
    </div>
  );
}

/**
 * The bar at the top of a page: one height (56 px) and one rhythm on every page. The title is the page's `h1`; the
 * description wraps to at most two lines; actions sit on the right in one row of dense buttons.
 */
export function PageHeader({
  title,
  description,
  meta,
  actions,
  icon,
  className,
}: {
  title: ReactNode;
  description?: string;
  /** Badges and pickers right after the title. */
  meta?: ReactNode;
  actions?: ReactNode;
  icon?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cx(
        'ade-beam ade-beam-start ade-grid ade-grid-start flex min-h-14 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-surface px-4 py-2',
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2">
        {icon ? (
          <span aria-hidden="true" className="flex shrink-0 text-accent-soft">
            {icon}
          </span>
        ) : null}
        <h1 className="m-0 min-w-0 truncate text-[16px] font-semibold tracking-[-0.01em]">{title}</h1>
        {/* UI-R2: the description wraps to a second line rather than hiding the rest in a hover-only title. */}
        {description ? <span className="line-clamp-2 min-w-0 flex-1 basis-48 text-ink-muted">{description}</span> : null}
        {meta}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

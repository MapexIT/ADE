import { useId, type ReactNode } from 'react';
import { cx } from '@ade/ui';
import type { MarkFill, MarkShape, Session } from '@ade/contracts';
import { useSessionIdentity } from '../lib/session-identity.ts';
import { agentLabel } from '../lib/format.ts';

/**
 * PL-11: a session's mark. A silhouette (eight shapes) in one of three fills (solid violet, outline, half) next to
 * a two-letter monogram, so sessions are told apart without colour hue. The mark is decoration (aria-hidden): the
 * session's name is always written next to it in text.
 */

const OUTLINES: Record<MarkShape, ReactNode> = {
  circle: <circle cx="8" cy="8" r="6.5" />,
  square: <rect x="2" y="2" width="12" height="12" rx="1.5" />,
  triangle: <path d="M8 1.6 14.8 14H1.2Z" />,
  diamond: <path d="M8 1 15 8 8 15 1 8Z" />,
  hexagon: <polygon points="8,1 14.06,4.5 14.06,11.5 8,15 1.94,11.5 1.94,4.5" />,
  plus: <path d="M5.75 1.5h4.5v4.25h4.25v4.5h-4.25v4.25h-4.5v-4.25H1.5v-4.5h4.25Z" />,
  star: <polygon points="8,1.3 9.82,6.09 14.94,6.34 10.95,9.56 12.29,14.51 8,11.7 3.71,14.51 5.05,9.56 1.06,6.34 6.18,6.09" />,
  crescent: <path d="M10.2 1.4a6.8 6.8 0 1 0 4.6 10.1A5.4 5.4 0 0 1 10.2 1.4Z" />,
};

/** Just the shape, for the picker and wherever the monogram would not fit. */
export function MarkGlyph({ shape, fill, size = 14, className }: { shape: MarkShape; fill: MarkFill; size?: number; className?: string }) {
  const clip = `mark-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const outline = OUTLINES[shape];
  return (
    <svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
      data-mark={`${shape}/${fill}`}
      className={cx('shrink-0 overflow-visible', className)}
      strokeLinejoin="round"
    >
      {fill === 'half' ? (
        <defs>
          <clipPath id={clip}>
            <rect x="0" y="0" width="8" height="16" />
          </clipPath>
        </defs>
      ) : null}
      {fill === 'half' ? (
        <g fill="var(--accent)" stroke="none" clipPath={`url(#${clip})`}>
          {outline}
        </g>
      ) : null}
      <g fill={fill === 'solid' ? 'var(--accent)' : 'none'} stroke={fill === 'solid' ? 'var(--accent)' : 'var(--accent-soft)'} strokeWidth={1.5}>
        {outline}
      </g>
    </svg>
  );
}

export type MarkSize = 'sm' | 'md';

/** The mark as a small badge: the shape and the monogram, outlined so it reads as one unit. */
export function SessionMark({ shape, fill, monogram, size = 'sm', className }: { shape: MarkShape; fill: MarkFill; monogram: string; size?: MarkSize; className?: string }) {
  return (
    <span
      aria-hidden="true"
      data-testid="session-mark"
      className={cx(
        'inline-flex shrink-0 items-center gap-1 rounded-[var(--radius-small)] border border-accent/45 bg-surface-sunken font-mono font-semibold leading-none text-ink select-none',
        size === 'md' ? 'h-6 px-1.5 text-[11px]' : 'h-5 px-1 text-[10px]',
        className,
      )}
    >
      <MarkGlyph shape={shape} fill={fill} size={size === 'md' ? 14 : 11} />
      <span className="tracking-[0.04em]">{monogram}</span>
    </span>
  );
}

/** The mark of a session by id, or nothing for a session that is not loaded. */
export function SessionMarkOf({ sessionId, size = 'sm', className }: { sessionId: string | null | undefined; size?: MarkSize; className?: string }) {
  const id = useSessionIdentity(sessionId);
  if (!id) return null;
  return <SessionMark shape={id.shape} fill={id.fill} monogram={id.monogram} size={size} className={className} />;
}

/**
 * Mark, then name, then (when `details`) agent and branch as secondary text. The same order and sizes everywhere a
 * session appears. Falls back to `fallback` for a session that is not loaded in this workspace.
 */
export function SessionLabel({
  session,
  sessionId,
  fallback,
  size = 'sm',
  details = false,
  className,
  nameClassName,
}: {
  session?: Pick<Session, 'id' | 'agentId' | 'branch'> | null;
  sessionId?: string | null;
  fallback?: string;
  size?: MarkSize;
  details?: boolean;
  className?: string;
  nameClassName?: string;
}) {
  const id = session?.id ?? sessionId ?? null;
  const identity = useSessionIdentity(id);
  const name = identity?.name ?? fallback ?? 'Session';
  return (
    <span className={cx('inline-flex min-w-0 items-center gap-1.5', className)} data-session-label={id ?? undefined}>
      {identity ? <SessionMark shape={identity.shape} fill={identity.fill} monogram={identity.monogram} size={size} /> : null}
      <span className={cx('min-w-0 truncate', nameClassName)}>{name}</span>
      {details && session ? (
        <span className="min-w-0 truncate text-ink-muted">
          {' · '}
          {agentLabel(session.agentId)}
          {session.branch ? ` · ${session.branch}` : ''}
        </span>
      ) : null}
    </span>
  );
}

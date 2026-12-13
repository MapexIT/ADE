import {
  ChevronDown,
  ChevronUp,
  KeyRound,
  Layers,
  MessageCircleQuestion,
  Pilcrow,
  Shield,
  ShieldCheck,
  ShieldOff,
  Zap,
  ZapOff,
} from 'lucide-react';
import { cx } from '@ade/ui';
import type { Session } from '@ade/contracts';
import type { ReactNode } from 'react';
import { useStore } from '../../lib/store.ts';
import { useReplyFormat } from '../../lib/reply-format.ts';
import { useAsideStore } from '../../lib/aside.ts';
import { SANDBOX_LABELS } from '../../lib/format.ts';
import { useSessionFold, type FoldArea } from '../../lib/session-fold.ts';
import { HeaderAction } from './HeaderAction.tsx';
import { Tooltip } from '../Tooltip.tsx';

const AREA_WORDS: Record<FoldArea, { name: string; folded: string }> = {
  header: { name: 'session header', folded: 'Only the name, the state and what is on or off show.' },
  footer: { name: 'message area', folded: 'Only the message box and Send show.' },
};

/** WA-04: folds a violet area of the session to one row, or opens it again. The choice is kept. */
export function FoldToggle({ area, controls }: { area: FoldArea; controls?: string }) {
  const open = useSessionFold((s) => s.open[area]);
  const toggle = useSessionFold((s) => s.toggle);
  const words = AREA_WORDS[area];
  return (
    <HeaderAction
      data-testid={`fold-${area}`}
      aria-expanded={open}
      aria-controls={controls}
      label={open ? `Fold the ${words.name}` : `Open the ${words.name}`}
      description={open ? words.folded : 'Show everything again.'}
      onClick={() => toggle(area)}
      icon={
        open ? (
          <ChevronUp className="size-4" aria-hidden="true" />
        ) : (
          <ChevronDown className="size-4" aria-hidden="true" />
        )
      }
    />
  );
}

/**
 * One folded-header indicator. A preference is an icon alone. A risk (no sandbox, full access) shows its words as well,
 * in the danger style, so the riskiest state never looks like a cosmetic setting (UI-R3, rule 5).
 */
function Indicator({ on, label, icon, risk }: { on: boolean; label: string; icon: ReactNode; risk?: string }) {
  return (
    <li className="flex">
      <Tooltip label={label}>
        <span
          role="img"
          aria-label={label}
          tabIndex={0}
          data-state={on ? 'on' : 'off'}
          data-risk={risk ? 'true' : undefined}
          className={cx(
            'inline-flex h-6 min-w-6 items-center justify-center gap-1 rounded-[var(--radius-small)] border px-1 text-[11px] tabular-nums',
            'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
            risk
              ? 'border-danger-line bg-danger-tint px-1.5 font-semibold text-danger'
              : on
                ? 'border-accent/60 bg-accent-tint text-accent-soft'
                : 'border-line/70 text-ink-muted opacity-70',
          )}
        >
          {icon}
          {risk ? <span aria-hidden="true">{risk}</span> : null}
        </span>
      </Tooltip>
    </li>
  );
}

/**
 * The folded header's row of indicators: what is on and what is off for this session, as icons. Each says it in words
 * to a screen reader and in its tooltip; the two risks (no sandbox, full access) also say it on screen.
 */
export function HeaderIndicators({ session }: { session: Session }) {
  const autoAnswers = useStore((s) => s.views[session.id]?.autoAnswers ?? false);
  const markdown = useReplyFormat((s) => s.format === 'markdown');
  const asidesOpen = useAsideStore((s) => s.pane === session.id);
  const backgroundOpen = useStore((s) => s.subagents?.sessionId === session.id);
  const sandbox = session.sandboxState;
  const SandboxIcon =
    sandbox === 'sandboxed' ? ShieldCheck : sandbox === 'commands-sandboxed' ? Shield : ShieldOff;
  const icon = 'size-3.5';
  // CN-12: Autonomous with no host sandbox around the session.
  const fullAccess = session.permissionProfile === 'autonomous' && sandbox !== 'sandboxed';
  return (
    <ul
      aria-label="On and off"
      className="m-0 flex list-none items-center gap-1 p-0"
      data-testid="header-indicators"
    >
      <Indicator
        on={autoAnswers}
        label={`Auto answers: ${autoAnswers ? 'on' : 'off'}`}
        icon={
          autoAnswers ? (
            <Zap className={icon} aria-hidden="true" />
          ) : (
            <ZapOff className={icon} aria-hidden="true" />
          )
        }
      />
      <Indicator
        on={markdown}
        label={`Markdown replies: ${markdown ? 'on' : 'off, plain text'}`}
        icon={<Pilcrow className={icon} aria-hidden="true" />}
      />
      <Indicator
        on={sandbox !== 'not-sandboxed'}
        label={`Sandbox: ${SANDBOX_LABELS[sandbox]}${session.containment === 'wsl' ? ' in WSL' : ''}`}
        icon={<SandboxIcon className={icon} aria-hidden="true" />}
        risk={sandbox === 'not-sandboxed' ? SANDBOX_LABELS[sandbox] : undefined}
      />
      <Indicator
        on={fullAccess}
        label={`Full access: ${fullAccess ? 'on, nothing asks' : 'off'}`}
        icon={<KeyRound className={icon} aria-hidden="true" />}
        risk={fullAccess ? 'Full access' : undefined}
      />
      <Indicator
        on={asidesOpen}
        label={`Asides pane: ${asidesOpen ? 'open' : 'closed'}`}
        icon={<MessageCircleQuestion className={icon} aria-hidden="true" />}
      />
      <Indicator
        on={backgroundOpen}
        label={`Background work pane: ${backgroundOpen ? 'open' : 'closed'}`}
        icon={<Layers className={icon} aria-hidden="true" />}
      />
    </ul>
  );
}

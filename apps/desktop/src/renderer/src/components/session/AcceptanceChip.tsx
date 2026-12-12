import * as Popover from '@radix-ui/react-popover';
import { GitCompareArrows, ListChecks } from 'lucide-react';
import { useState } from 'react';
import { Button, cx } from '@ade/ui';
import type { Session } from '@ade/contracts';
import { ACCEPTANCE_WORDS, acceptanceChipText } from '@ade/session-core';
import { openAcceptanceInReview, useAcceptance } from '../../lib/acceptance.ts';
import { AcceptanceBody } from '../ReviewAcceptance.tsx';
import { Tooltip } from '../Tooltip.tsx';

/**
 * RV-24: "No criteria" or "Acceptance: 2 of 5 shown" in the session header. The popover lists the criteria with the
 * same actions as Review's section (type or edit criteria, Ask for proof, Run cited tests, ticks) and Open in Review.
 */
export function AcceptanceChip({ session }: { session: Session }) {
  const { view, setView } = useAcceptance(session.id);
  const [open, setOpen] = useState(false);
  const text = acceptanceChipText(view);
  const all = !!view?.criteria.length && view.shown === view.criteria.length;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Tooltip label={ACCEPTANCE_WORDS.section} description="The session's acceptance criteria and the evidence the agent gave for each, checked by ADE.">
        <Popover.Trigger asChild>
          <button
            type="button"
            aria-label={`${ACCEPTANCE_WORDS.section}: ${text}`}
            className={cx(
              'ade-chip-in inline-flex min-h-7 items-center gap-1.5 rounded-[var(--radius-small)] border px-2 text-[12px] transition-[border-color,background-color] duration-[var(--motion)] ease-[var(--ease)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none',
              all ? 'border-accent/60 bg-accent-tint text-accent-soft' : 'border-line text-ink',
            )}
          >
            <ListChecks className="size-3.5" aria-hidden="true" />
            {text}
          </button>
        </Popover.Trigger>
      </Tooltip>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={6}
          collisionPadding={12}
          aria-label={ACCEPTANCE_WORDS.section}
          className="ade-pop z-50 flex max-h-[min(70vh,36rem)] w-[32rem] max-w-[calc(100vw-24px)] flex-col gap-3 overflow-auto rounded-[var(--radius)] border border-line bg-[var(--surface-glass)] p-4 shadow-[var(--shadow-pop)] backdrop-blur-xl"
        >
          {open ? (
            <>
              <span className="font-semibold text-ink">
                {ACCEPTANCE_WORDS.section} · {text}
              </span>
              <AcceptanceBody session={session} view={view} onView={setView} />
              <div>
                <Button
                  size="dense"
                  icon={<GitCompareArrows className="size-4" aria-hidden="true" />}
                  onClick={() => {
                    setOpen(false);
                    openAcceptanceInReview(session.id);
                  }}
                >
                  Open in Review
                </Button>
              </div>
            </>
          ) : null}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

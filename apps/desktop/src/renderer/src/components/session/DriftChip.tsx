import * as Popover from '@radix-ui/react-popover';
import { Copy, GitMerge } from 'lucide-react';
import { useState } from 'react';
import { Button, cx } from '@ade/ui';
import type { DriftFinding, Session } from '@ade/contracts';
import { DRIFT_WORDS } from '@ade/session-core';
import { driftChipLabel, driftChipText, groupDrift, openIntegrate, useSessionDrift } from '../../lib/drift.ts';
import { DriftCompare } from '../integrate/DriftCompare.tsx';
import { DriftRow } from '../integrate/DriftSection.tsx';
import { Tooltip } from '../Tooltip.tsx';

/**
 * PL-12: "Drift: 2" in the session header while findings that name this session are open (not marked Intended);
 * hidden at 0. The popover lists them with the same actions as the Integrate section.
 */
export function DriftChip({ session }: { session: Session }) {
  const { view, findings } = useSessionDrift(session.id);
  const { open: openFindings } = groupDrift(findings);
  const [open, setOpen] = useState(false);
  const [comparing, setComparing] = useState<DriftFinding | null>(null);
  if (session.inPlace || !openFindings.length) return null;
  return (
    <>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Tooltip label={DRIFT_WORDS.section} description="Code this session added that another session or the repository already has, or that clashes with another session.">
          <Popover.Trigger asChild>
            <button
              type="button"
              aria-label={driftChipLabel(openFindings.length)}
              className={cx(
                'ade-chip-in inline-flex min-h-7 items-center gap-1.5 rounded-[var(--radius-small)] border px-2 text-[12px] transition-[border-color,background-color] duration-[var(--motion)] ease-[var(--ease)]',
                'border-attention-line bg-attention-tint font-semibold text-attention focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
              )}
            >
              <Copy className="size-3.5" aria-hidden="true" />
              {driftChipText(openFindings.length)}
            </button>
          </Popover.Trigger>
        </Tooltip>
        <Popover.Portal>
          <Popover.Content
            align="start"
            sideOffset={6}
            collisionPadding={12}
            aria-label={DRIFT_WORDS.section}
            className="ade-pop z-50 flex max-h-[min(70vh,36rem)] w-[34rem] max-w-[calc(100vw-24px)] flex-col gap-3 overflow-auto rounded-[var(--radius)] border border-line bg-[var(--surface-glass)] p-4 shadow-[var(--shadow-pop)] backdrop-blur-xl"
          >
            {open ? (
              <>
                <span className="font-semibold text-ink">{DRIFT_WORDS.section}</span>
                <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                  {openFindings.map((f) => (
                    <DriftRow
                      key={f.id}
                      finding={f}
                      view={view}
                      compact
                      onCompare={(x) => {
                        setOpen(false);
                        setComparing(x);
                      }}
                    />
                  ))}
                </ul>
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="dense" icon={<GitMerge className="size-4" aria-hidden="true" />} onClick={() => openIntegrate()}>
                    Open Integrate
                  </Button>
                </div>
                <p className="m-0 text-[12px] text-ink-muted">{DRIFT_WORDS.honest}</p>
              </>
            ) : null}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <DriftCompare finding={comparing} onClose={() => setComparing(null)} />
    </>
  );
}

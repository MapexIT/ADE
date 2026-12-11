import { ChevronRight, RefreshCw } from 'lucide-react';
import { Button } from '@ade/ui';
import type { AgentId, ContainmentStatus } from '@ade/contracts';
import { useState } from 'react';
import { sandboxSteps } from '../lib/sandbox-steps.ts';

/**
 * CN-12: when the host sandbox is not available, the steps to turn it on, folded under one line so the dialog
 * stays compact. "Check again" probes the machine again.
 */
export function SandboxSetup({
  status,
  agent,
  onRecheck,
}: {
  status: ContainmentStatus;
  agent: { id: AgentId | null; label: string; missing: boolean };
  onRecheck(): Promise<void>;
}) {
  const [checking, setChecking] = useState(false);
  const steps = sandboxSteps(status, agent);
  if (!steps.length) return null;
  return (
    <details className="group rounded-[var(--radius)] border border-line bg-surface-sunken/60 text-[12px]" data-testid="sandbox-setup">
      <summary className="flex min-h-9 cursor-pointer list-none items-center gap-1.5 px-2.5 font-semibold text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-3.5 transition-transform duration-150 ease-out group-open:rotate-90 motion-reduce:transition-none" aria-hidden="true" />
        How to turn on the sandbox
      </summary>
      <div className="flex flex-col gap-2 px-2.5 pb-2.5">
        <ol className="m-0 flex list-decimal flex-col gap-1.5 pl-5 text-ink-muted">
          {steps.map((s, i) => (
            <li key={i}>
              {s.text}
              {s.command ? <code className="mt-1 block w-fit max-w-full overflow-x-auto rounded-[var(--radius-small)] border border-line bg-bg px-1.5 py-0.5 font-mono text-[11px] text-ink select-all">{s.command}</code> : null}
            </li>
          ))}
        </ol>
        <Button
          size="dense"
          className="self-start"
          busy={checking}
          icon={<RefreshCw className="size-3.5" aria-hidden="true" />}
          onClick={() => {
            setChecking(true);
            void onRecheck().finally(() => setChecking(false));
          }}
        >
          {checking ? 'Checking…' : 'Check again'}
        </Button>
      </div>
    </details>
  );
}

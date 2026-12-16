import { errorSourceText, errorText, type AppErrorEntry } from '@ade/contracts';
import { Badge, Button, EmptyState } from '@ade/ui';
import { CircleCheck, Copy, Trash2, TriangleAlert } from 'lucide-react';
import { clearAppErrors, closeAppErrors, copyErrors, errorCounts, openAppErrors, useAppErrors } from '../lib/app-errors.ts';
import { Modal } from './Modal.tsx';
import { Tooltip } from './Tooltip.tsx';

/** HI-20: in the top bar while ADE has caught an error it has not been told to forget; the number is what is new. */
export function AppErrorsButton() {
  const entries = useAppErrors((s) => s.entries);
  const { shown, unseen } = errorCounts(entries);
  if (!shown) return null;
  const words = unseen ? `${unseen} new` : 'none new';
  return (
    <Tooltip label="Errors in ADE" description="What went wrong inside ADE, with details to copy. Clearing the list hides this button.">
      <Button size="dense" variant={unseen ? 'attention' : 'ghost'} onClick={openAppErrors} aria-label={`Errors in ADE: ${words}`} icon={<TriangleAlert className="size-4" aria-hidden="true" />}>
        {unseen ? <span className="tabular-nums">{unseen}</span> : null}
      </Button>
    </Tooltip>
  );
}

const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function ErrorRow({ entry }: { entry: AppErrorEntry }) {
  return (
    <li className="flex flex-col gap-2 rounded-[var(--radius)] border border-line bg-surface-sunken/60 p-3">
      <div className="flex items-start gap-3">
        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-accent-soft" aria-hidden="true" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="line-clamp-3 font-semibold break-words select-text">{entry.message}</span>
          <span className="text-[12px] text-ink-muted">
            {entry.where} · {errorSourceText(entry.source)} · {entry.times > 1 ? `${entry.times} times, last ` : ''}
            <time dateTime={entry.lastAt}>{when(entry.lastAt)}</time>
          </span>
        </div>
        {entry.seen ? null : <Badge tone="accent" className="shrink-0">New</Badge>}
        <Button size="dense" className="shrink-0" icon={<Copy className="size-4" aria-hidden="true" />} aria-label={`Copy details: ${entry.message.slice(0, 80)}`} onClick={() => void copyErrors([entry])}>
          Copy
        </Button>
      </div>
      <details>
        <summary className="cursor-pointer rounded-[var(--radius-small)] text-[12px] text-ink-muted">Details</summary>
        {/* The same text Copy takes, so what is pasted is what was read. */}
        <pre tabIndex={0} className="m-0 mt-2 max-h-72 overflow-auto rounded-[var(--radius-small)] border border-line bg-bg p-3 font-mono text-[12px] whitespace-pre-wrap break-words select-text">
          {errorText(entry, null)}
        </pre>
      </details>
    </li>
  );
}

/** HI-20: every error ADE caught in itself, newest first, each with its details to read and copy. */
export function AppErrorsDialog() {
  const { open, entries } = useAppErrors();
  return (
    <Modal
      open={open}
      onOpenChange={(o) => (o ? openAppErrors() : closeAppErrors())}
      wide
      title="Errors in ADE"
      description="ADE caught these and kept going. They stay on this computer, with anything that looks like a secret removed."
      footer={
        entries.length ? (
          <>
            <Button variant="ghost" icon={<Trash2 className="size-4" aria-hidden="true" />} onClick={clearAppErrors}>
              Clear
            </Button>
            <Button variant="primary" icon={<Copy className="size-4" aria-hidden="true" />} onClick={() => void copyErrors(entries)}>
              Copy all
            </Button>
          </>
        ) : undefined
      }
    >
      {entries.length ? (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {entries.map((e) => (
            <ErrorRow key={e.id} entry={e} />
          ))}
        </ul>
      ) : (
        <EmptyState icon={<CircleCheck className="size-5" />} title="No errors" body="When something goes wrong inside ADE, it is kept here with its details." />
      )}
    </Modal>
  );
}

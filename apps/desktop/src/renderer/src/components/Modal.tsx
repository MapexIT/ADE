import { SessionLabel } from './SessionMark.tsx';
import * as Dialog from '@radix-ui/react-dialog';
import { Button, cx } from '@ade/ui';
import { useState, type ReactNode } from 'react';
import { useStore } from '../lib/store.ts';

export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  wide,
  icon,
  onEscapeKeyDown,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  /** `full`: as wide as a list beside its preview needs. */
  wide?: boolean | 'full';
  /** Shown before the title, e.g. the logo on the welcome screen. */
  icon?: ReactNode;
  /** Called before Escape closes the dialog; `preventDefault()` keeps it open (e.g. to close a menu inside instead). */
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
}) {
  // Focus goes back where it was when the dialog opened (WCAG 2.4.3). Radix returns it to a Dialog.Trigger, and these
  // dialogs open from the store, so without this it fell to the page body. Read while rendering, before the dialog
  // (or an autoFocus inside it) takes focus.
  const [returnTo, setReturnTo] = useState<Element | null>(() => (open ? document.activeElement : null));
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setReturnTo(document.activeElement);
  }
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="ade-overlay fixed inset-0 z-40 bg-black/60 backdrop-blur-[3px]" />
        <Dialog.Content
          onEscapeKeyDown={onEscapeKeyDown}
          onCloseAutoFocus={(e) => {
            if (returnTo instanceof HTMLElement && returnTo.isConnected && returnTo !== document.body) {
              e.preventDefault();
              returnTo.focus({ preventScroll: true });
            }
          }}
          className={cx(
            'ade-dialog ade-corners fixed top-1/2 left-1/2 z-50 flex max-h-[85vh] w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col',
            'rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-pop)]',
            wide === 'full' ? 'max-w-7xl' : wide ? 'max-w-4xl' : 'max-w-xl',
          )}
        >
          <div className="flex items-center gap-4 border-b border-line p-5">
            {icon ? <span className="flex shrink-0">{icon}</span> : null}
            <div className="flex min-w-0 flex-col gap-1">
            <Dialog.Title className="m-0 text-[16px] font-semibold tracking-[-0.01em]">{title}</Dialog.Title>
            {description ? <Dialog.Description className="m-0 text-ink-muted">{description}</Dialog.Description> : <Dialog.Description className="sr-only">{title}</Dialog.Description>}
            </div>
          </div>
          <div data-modal-body className="min-h-0 flex-1 overflow-auto p-5">{children}</div>
          {footer ? <div className="flex flex-wrap justify-end gap-2 border-t border-line p-5">{footer}</div> : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Every destructive action asks first and says what will be lost (UI rule). */
export function ConfirmDialog() {
  const confirm = useStore((s) => s.confirm);
  const set = useStore((s) => s.set);
  const close = () => set({ confirm: null });
  const cancel = () => {
    const c = confirm;
    close();
    c?.onCancel?.();
  };
  return (
    <Modal
      open={!!confirm}
      onOpenChange={(o) => !o && cancel()}
      title={confirm?.title ?? ''}
      footer={
        <>
          <Button onClick={cancel}>{confirm?.cancelLabel ?? 'Keep it'}</Button>
          <Button
            variant={confirm?.danger ? 'danger' : 'primary'}
            onClick={async () => {
              const c = confirm;
              close();
              await c?.onConfirm();
            }}
          >
            {confirm?.confirmLabel}
          </Button>
          {confirm?.alternative ? (
            <Button
              variant="primary"
              onClick={async () => {
                const c = confirm;
                close();
                await c?.alternative?.onSelect();
              }}
            >
              {confirm.alternative.label}
            </Button>
          ) : null}
        </>
      }
    >
      {confirm?.sessionId ? <ConfirmTarget sessionId={confirm.sessionId} /> : null}
      <p className="m-0 text-ink">{confirm?.body}</p>
    </Modal>
  );
}

/** PL-11: names the session a Land or Discard confirmation acts on. */
function ConfirmTarget({ sessionId }: { sessionId: string }) {
  const session = useStore((s) => s.sessions[sessionId]);
  return (
    <p className="m-0 mb-3 flex min-w-0 items-center gap-2" data-testid="confirm-target">
      <span className="text-[11px] font-semibold tracking-[0.06em] text-ink-muted uppercase">Session</span>
      <SessionLabel session={session ?? null} sessionId={sessionId} details nameClassName="font-semibold text-ink" />
    </p>
  );
}

export function Field({ label, htmlFor, hint, className, children }: { label: string; htmlFor: string; hint?: string; className?: string; children: ReactNode }) {
  return (
    <div className={className ? `flex flex-col gap-1.5 ${className}` : 'flex flex-col gap-1.5'}>
      <label htmlFor={htmlFor} className="text-[12px] font-semibold text-ink-muted">
        {label}
      </label>
      {children}
      {hint ? <span className="text-[12px] text-ink-muted">{hint}</span> : null}
    </div>
  );
}

export const inputClass =
  'min-h-11 rounded-[var(--radius)] border border-line-control bg-surface-sunken px-3 text-[13px] text-ink placeholder:text-ink-muted transition-[border-color,box-shadow] duration-[var(--motion)] ease-[var(--ease)] hover:border-ink-muted focus:border-accent focus:shadow-[0_0_0_3px_var(--accent-glow)] focus:outline-none';

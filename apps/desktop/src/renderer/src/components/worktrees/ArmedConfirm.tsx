import { Button } from '@ade/ui';
import { useEffect, useState, type ReactNode } from 'react';
import { Modal } from '../Modal.tsx';

/**
 * A confirmation that says what is lost. With `twoStep`, the first press arms the button ("Remove and lose this
 * work") for 4 seconds and only a second press acts, the pattern ADE uses for work that exists nowhere else.
 */
export function ArmedConfirm({
  open,
  title,
  children,
  confirmLabel,
  armedLabel = 'Remove and lose this work',
  twoStep,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  armedLabel?: string;
  twoStep: boolean;
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
}) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);
  useEffect(() => {
    if (!open) setArmed(false);
  }, [open]);
  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && !busy && onClose()}
      title={title}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Keep it
          </Button>
          <Button
            variant={armed ? 'attention' : 'danger'}
            busy={busy}
            aria-live="polite"
            onClick={async () => {
              if (twoStep && !armed) return setArmed(true);
              setBusy(true);
              try {
                await onConfirm();
              } finally {
                setBusy(false);
                setArmed(false);
              }
            }}
          >
            {armed ? armedLabel : confirmLabel}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-ink">
        {children}
        {twoStep ? <p className="m-0 text-[12px] text-ink-muted">{armed ? 'Press again within 4 seconds to confirm.' : 'This needs two presses.'}</p> : null}
      </div>
    </Modal>
  );
}

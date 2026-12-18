import { Copy, RotateCcw } from 'lucide-react';
import { Button, cx } from '@ade/ui';
import { errorText, toErrorReport, type AppErrorReport } from '@ade/contracts';
import { Component, useState, type ErrorInfo, type ReactNode } from 'react';
import { reportError } from '../lib/report-error.ts';

interface Props {
  children: ReactNode;
  /** The part of ADE inside, in words ("Settings"): named on screen and in the report. */
  where: string;
  /**
   * `screen` fills the place of what failed. `part` is for dialogs and bars, which have no place of their own: a small
   * card in the corner. `window` is the last resort around the whole app: only loading the window again helps.
   */
  kind?: 'screen' | 'part' | 'window';
  /** Runs before another try, to close the dialog that failed (it would fail again at once). */
  onRetry?: () => void;
}

/**
 * HI-20: keeps one failing part from taking the window with it. The error is kept (lib/report-error.ts) and shown
 * here with its details to copy. Uses nothing from the store or the bridge, which may be what failed.
 */
export class ErrorBoundary extends Component<Props, { report: AppErrorReport | null }> {
  override state = { report: null as AppErrorReport | null };

  static getDerivedStateFromError(error: unknown) {
    return { report: toErrorReport(error, { source: 'window', where: '' }) };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo) {
    const extra = info.componentStack ? `Components:${info.componentStack}` : null;
    this.setState({ report: toErrorReport(error, { source: 'window', where: this.props.where, extra }) });
    // Shown right here, so without a notice of its own; a failed dialog is easy to miss and gets one.
    reportError(error, this.props.where, { extra, quiet: this.props.kind === undefined || this.props.kind === 'screen' });
  }

  private readonly retry = () => {
    this.props.onRetry?.();
    this.setState({ report: null });
  };

  override render() {
    const { report } = this.state;
    const { kind = 'screen', where } = this.props;
    if (!report) return this.props.children;
    const what = kind === 'screen' ? 'This screen hit an error.' : kind === 'window' ? 'ADE hit an error and cannot draw its window.' : `${where} hit an error.`;
    return (
      <div
        role="alert"
        className={cx(
          'flex flex-col gap-3 text-ink',
          // An open dialog turns the pointer off for everything behind it; this card stays usable above it.
          kind === 'part'
            ? 'pointer-events-auto fixed bottom-4 left-4 z-[60] w-[min(26rem,calc(100vw-2rem))] rounded-[var(--radius-card)] border border-danger-line bg-surface p-4 shadow-[var(--shadow-pop)]'
            : 'h-full items-center justify-center overflow-auto p-6 text-center',
        )}
      >
        <p className="m-0 font-semibold">{what}</p>
        <p className="m-0 max-w-xl text-ink-muted">
          {kind === 'window' ? 'Your sessions and terminals keep running. Load the window again to go on.' : 'The rest of ADE goes on, and your sessions keep running.'}
        </p>
        <p className="m-0 max-h-32 max-w-xl overflow-auto font-mono text-[12px] break-words text-ink-muted select-text">{report.message}</p>
        <div className={cx('flex flex-wrap gap-2', kind !== 'part' && 'justify-center')}>
          {kind === 'window' ? (
            <Button icon={<RotateCcw className="size-4" aria-hidden="true" />} size="dense" variant="primary" onClick={() => window.location.reload()}>
              Load the window again
            </Button>
          ) : (
            <Button icon={<RotateCcw className="size-4" aria-hidden="true" />} size="dense" variant="primary" onClick={this.retry}>
              {this.props.onRetry ? 'Close it' : 'Try again'}
            </Button>
          )}
          <CopyDetails report={report} />
        </div>
      </div>
    );
  }
}

/** Copies through the bridge itself and says so on the button, as the toasts may not be there. */
function CopyDetails({ report }: { report: AppErrorReport }) {
  const [said, setSaid] = useState('Copy details');
  const copy = async () => {
    try {
      const app = (await window.ade.main('main.info', {}).catch(() => null)) as { version: string; platform: string } | null;
      await window.ade.main('main.copyText', { text: errorText(report, app) });
      setSaid('Copied');
    } catch {
      setSaid('Could not copy');
    }
  };
  return (
    <Button size="dense" icon={<Copy className="size-4" aria-hidden="true" />} onClick={() => void copy()}>
      <span aria-live="polite">{said}</span>
    </Button>
  );
}

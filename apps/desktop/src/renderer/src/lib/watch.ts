import { maybeTitle } from '@ade/session-core';
import type { TerminalInfo, WatchFired } from '@ade/contracts';
import { useNotificationMute } from './notifications-mute.ts';
import { watchCommandText, watchNotificationText, watchReasonText } from '@ade/shell-integration/watch';
import { host, main, pty } from './bridge.ts';
import { useStore } from './store.ts';
import { onWatchFired, useTerminals } from './terminals.ts';
import { AUTO_WATCH_SETTING, autoWatchTargets } from './auto-watch.ts';

export { AUTO_WATCH_SETTING };

const TITLES: Record<WatchFired['reason'], string> = {
  finished: 'A command finished',
  failed: 'A command failed',
  quiet: 'A command may be waiting for you',
  matched: 'A command printed what you watched for',
};

/** Where a terminal works, in words. */
function place(terminal: TerminalInfo): string {
  if (!terminal.sessionId) return 'your checkout';
  return maybeTitle(useStore.getState().sessions[terminal.sessionId]) ?? 'a session';
}

let autoWatch = true;
/** Settings, Terminals: "Tell me when a long command finishes in a terminal I am not looking at". */
export function setAutoWatch(enabled: boolean) {
  autoWatch = enabled;
}

/** The terminals on the screen now. The store's active one stays active while the user is on another page. */
const visibleTerminals = () => new Set([...document.querySelectorAll<HTMLElement>('[data-terminal]')].filter((e) => e.getClientRects().length > 0).map((e) => e.dataset.terminal!));

let wired = false;
/**
 * A fired watch shows a toast, and an OS notification through `main.notify` (which main skips while the window has
 * focus). The notification carries the command and the reason, never the output.
 */
export function wireWatch() {
  if (wired) return;
  wired = true;
  onWatchFired((terminal, f) => {
    const s = useStore.getState();
    const command = watchCommandText(f.command);
    s.toast(`${command} · ${watchReasonText(f)}`, f.reason === 'failed' ? 'danger' : 'info');
    // AP-12: muted, the toast still shows; nothing goes to the desktop.
    if (!useNotificationMute.getState().muted) void main('main.notify', {
      title: TITLES[f.reason],
      body: `${command} in ${place(terminal)}. ${watchNotificationText(f)}`.slice(0, 1000),
      ...(terminal.sessionId ? { sessionId: terminal.sessionId } : {}),
    }).catch(() => undefined);
  });
  void host
    .call('settings.get', { key: AUTO_WATCH_SETTING })
    .then((v) => setAutoWatch(v.value !== false))
    .catch(() => undefined);
  const done = new Set<string>();
  setInterval(() => {
    if (!autoWatch) return;
    const t = useTerminals.getState();
    const targets = autoWatchTargets(t.terminals, t.blocks, { visible: visibleTerminals(), focused: document.hasFocus(), now: Date.now(), done });
    for (const { terminalId, blockId } of targets) {
      done.add(blockId);
      void pty.call('pty.watch', { id: terminalId, rule: { end: 'any', quietSeconds: null, match: null, auto: true } }).catch(() => undefined);
    }
  }, 5000);
}

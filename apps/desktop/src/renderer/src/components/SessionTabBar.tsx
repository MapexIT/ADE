import { CircleDot, Circle } from 'lucide-react';
import { Button, cx } from '@ade/ui';
import { useSessionList } from '../lib/session-lists.ts';
import { useSessionLists, useSessionTabs } from '../lib/session-tabs.ts';

/**
 * PL-14: the top of each session tab while several are open. Says in words which one the Sessions list opens sessions
 * in. Using a tab makes it current too; the button is for the keyboard and for who looks for one.
 */
export function SessionTabBar({ panelId, onUse }: { panelId: string; onUse: () => void }) {
  const several = useSessionTabs((t) => t.ids.length > 1);
  const current = useSessionTabs((t) => t.current === panelId);
  if (!several) return null;
  return <Bar testId="session-tab-bar" current={current} text={current ? 'Current tab: sessions you choose open here' : 'Keeps its own session'} onUse={onUse} />;
}

/** The same on each Sessions list while several are open. Choosing in a list makes it current too. */
export function SessionListBar() {
  const several = useSessionLists((t) => t.ids.length > 1);
  const { current, use } = useSessionList();
  if (!several) return null;
  return <Bar testId="session-list-bar" current={current} text={current ? 'Current list: follows the session tab' : 'Keeps its own choice'} onUse={use} />;
}

function Bar({ testId, current, text, onUse }: { testId: string; current: boolean; text: string; onUse: () => void }) {
  const Icon = current ? CircleDot : Circle;
  return (
    <div
      data-testid={testId}
      data-current={current}
      className={cx('flex min-h-8 shrink-0 items-center gap-2 border-b px-3 text-[12px]', current ? 'border-accent/50 bg-accent-tint text-ink' : 'border-line bg-surface text-ink-muted')}
    >
      <Icon className={cx('size-3.5 shrink-0', current && 'text-accent-soft')} aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">{text}</span>
      {current ? null : (
        <Button size="dense" variant="ghost" className="-my-1 shrink-0" onClick={onUse}>
          Make current
        </Button>
      )}
    </div>
  );
}

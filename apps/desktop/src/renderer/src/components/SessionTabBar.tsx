import { CircleDot, Circle } from 'lucide-react';
import { cx } from '@ade/ui';
import { useSessionList } from '../lib/session-lists.ts';
import { useSessionLists, useSessionTabs } from '../lib/session-tabs.ts';

/**
 * PL-14: the top of each session tab while several are open. Says in words which one the Sessions list opens sessions
 * in. Using a tab makes it current too. While it is not, the whole bar is the Make current button.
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
  const row = 'flex min-h-8 w-full items-center gap-2 px-3 text-left text-[12px]';
  const content = (
    <>
      <Icon className={cx('size-3.5 shrink-0', current && 'text-accent-soft')} aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">{text}</span>
    </>
  );
  return (
    <div data-testid={testId} data-current={current} className={cx('shrink-0 border-b', current ? 'border-accent/50 bg-accent-tint text-ink' : 'border-line bg-surface text-ink-muted')}>
      {current ? (
        <div className={row}>{content}</div>
      ) : (
        <button
          type="button"
          onClick={onUse}
          className={cx(row, 'cursor-pointer transition-colors duration-[var(--motion)] hover:bg-surface-raised hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent')}
        >
          {content}
          <span className="shrink-0 font-semibold text-ink">Make current</span>
        </button>
      )}
    </div>
  );
}

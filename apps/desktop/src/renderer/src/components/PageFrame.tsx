import { PageHeader } from '@ade/ui';
import type { ReactNode } from 'react';
import { PAGES } from '../lib/pages.ts';
import type { Tab } from '../lib/store.ts';
import { PageEmblem } from './ambient/PageEmblem.tsx';

/**
 * A page with the shared header on top (icon, title and the page's one-line description from `lib/pages.ts`), for
 * pages whose screen does not draw its own `PageHeader`. The screen fills the rest.
 */
export function PageFrame({ tab, icon, actions, children }: { tab: Tab; icon: ReactNode; actions?: ReactNode; children: ReactNode }) {
  const page = PAGES.find((p) => p.tab === tab);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title={page?.title ?? tab} description={page?.description} icon={<PageEmblem tab={tab} icon={icon} />} actions={actions} />
      <div className="relative min-h-0 flex-1">
        <div className="absolute inset-0">{children}</div>
      </div>
    </div>
  );
}

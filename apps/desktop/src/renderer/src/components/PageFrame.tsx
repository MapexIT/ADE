import { PageHeader } from '@ade/ui';
import type { ReactNode } from 'react';
import { PAGES } from '../lib/pages.ts';
import type { Tab } from '../lib/store.ts';
import type { EmblemTab } from './ambient/emblems.ts';
import { PageEmblem } from './ambient/PageEmblem.tsx';

/**
 * A page with the shared header on top (icon, title and the page's one-line description from `lib/pages.ts`), for
 * pages whose screen does not draw its own `PageHeader`. The screen fills the rest. `emblem` puts the page's animation at
 * the end of the header or at the foot of the page, for screens that have no place of their own for it.
 */
export function PageFrame({ tab, icon, emblem, children }: { tab: Tab; icon: ReactNode; emblem?: 'end' | 'foot'; children: ReactNode }) {
  const page = PAGES.find((p) => p.tab === tab);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title={page?.title ?? tab} description={page?.description} icon={icon} actions={emblem === 'end' ? <PageEmblem tab={tab as EmblemTab} /> : undefined} />
      <div className="relative min-h-0 flex-1">
        <div className="absolute inset-0">{children}</div>
      </div>
      {emblem === 'foot' ? <PageEmblem tab={tab as EmblemTab} className="my-2 self-center" /> : null}
    </div>
  );
}

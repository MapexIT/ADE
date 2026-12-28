import { type OwnPage } from '@ade/contracts';
import { Button } from '@ade/ui';
import { Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { askDeletePage, namePage, useOwnPages } from '../../lib/own-pages.ts';
import { dockById } from '../../lib/session-tabs.ts';
import { useStore } from '../../lib/store.ts';
import { PageEmblem } from '../ambient/PageEmblem.tsx';
import { ErrorBoundary } from '../ErrorBoundary.tsx';
import { PanelDock } from '../PanelDock.tsx';
import { OwnPageIcon } from './OwnPageIcon.tsx';
import { PageScroll } from './PageScroll.tsx';
import { createSheet, PageSheet } from './PageSheet.tsx';

/** PL-19: the user's own pages. One is drawn when it is first opened, and stays, like Sessions, for its panels' sake. */
export function OwnPagesView() {
  const pages = useOwnPages((o) => o.pages);
  const open = useStore((s) => s.page);
  const [visited, setVisited] = useState<readonly string[]>([]);
  if (open && !visited.includes(open)) setVisited([...visited, open]);
  return pages
    .filter((p) => visited.includes(p.id))
    .map((p) => (
      <div key={p.id} className="ade-fade-in absolute inset-0" hidden={p.id !== open}>
        <ErrorBoundary where={p.name}>
          <OwnPageView page={p} />
        </ErrorBoundary>
      </div>
    ));
}

function OwnPageView({ page }: { page: OwnPage }) {
  const [dock] = useState(() => dockById(page.id));
  const [sheet] = useState(createSheet);
  return (
    <section aria-label={page.name} className="flex h-full min-h-0 flex-col">
      <header className="flex min-h-12 shrink-0 items-center gap-3 border-b border-line px-4">
        <OwnPageIcon name={page.name} className="size-6 text-[13px]" />
        <h1 className="m-0 min-w-0 truncate text-[15px] font-semibold">{page.name}</h1>
        <span className="shrink-0 rounded-full border border-dashed border-accent-soft px-2 text-[11px] leading-5 text-accent-soft">Your page</span>
        <PageEmblem tab="own-page" className="ml-1" />
        <span className="flex-1" />
        <PageScroll page={page} sheet={sheet} />
        <Button size="dense" variant="ghost" onClick={() => namePage(page.id)} icon={<Pencil className="size-4" aria-hidden="true" />}>
          Rename
        </Button>
        <Button size="dense" variant="ghost" onClick={() => askDeletePage(page)} icon={<Trash2 className="size-4" aria-hidden="true" />}>
          Delete
        </Button>
      </header>
      <div className="min-h-0 flex-1">
        <PageSheet page={page} sheet={sheet}>
          {(onRestore) => <PanelDock dock={dock} onRestore={onRestore} />}
        </PageSheet>
      </div>
    </section>
  );
}

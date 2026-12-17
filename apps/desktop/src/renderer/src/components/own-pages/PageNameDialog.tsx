import { OWN_PAGE_NAME_MAX, type OwnPage } from '@ade/contracts';
import { Button } from '@ade/ui';
import { useState } from 'react';
import { pageNameProblem } from '../../lib/own-page-names.ts';
import { createPage, renamePage, useOwnPages } from '../../lib/own-pages.ts';
import { Field, inputClass, Modal } from '../Modal.tsx';

/** PL-19: names a new page, or renames one. */
export function PageNameDialog() {
  const dialog = useOwnPages((o) => o.dialog);
  const pages = useOwnPages((o) => o.pages);
  if (!dialog) return null;
  return <NameForm key={dialog.id ?? 'new'} page={pages.find((p) => p.id === dialog.id) ?? null} pages={pages} />;
}

const close = () => useOwnPages.setState({ dialog: null });

function NameForm({ page, pages }: { page: OwnPage | null; pages: OwnPage[] }) {
  const [name, setName] = useState(page?.name ?? '');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const problem = busy ? null : pageNameProblem(name, pages, page?.id ?? null);
  // An empty field is not called wrong before the user tries to use it.
  const shown = problem && (tried || name.trim()) ? problem : null;
  const submit = async () => {
    setTried(true);
    if (problem || busy) return;
    setBusy(true);
    const done = page ? await renamePage(page.id, name) : await createPage(name);
    if (done) close();
    else setBusy(false);
  };
  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      title={page ? 'Rename page' : 'New page'}
      {...(page ? {} : { description: 'It starts empty. Add the panels you want, and it stays as you leave it.' })}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="own-page-name-form" disabled={busy || !!shown}>
            {page ? 'Rename' : 'Create page'}
          </Button>
        </>
      }
    >
      <form
        id="own-page-name-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label="Name" htmlFor="own-page-name">
          <input
            id="own-page-name"
            autoFocus
            autoComplete="off"
            maxLength={OWN_PAGE_NAME_MAX}
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-invalid={!!shown}
            aria-describedby="own-page-name-note"
            className={inputClass}
          />
          <span id="own-page-name-note" role={shown ? 'alert' : undefined} className="text-[12px] text-ink-muted">
            {shown ?? 'Each page needs a name of its own.'}
          </span>
        </Field>
      </form>
    </Modal>
  );
}

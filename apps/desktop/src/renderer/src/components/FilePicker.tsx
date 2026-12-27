import { Waiting } from '@ade/ui';
import { Command } from 'cmdk';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { host } from '../lib/bridge.ts';
import { pickFiles } from '../lib/file-picker.ts';
import { attempt } from '../lib/store.ts';
import { Modal } from './Modal.tsx';

/** A dialog with a fuzzy search over `files` (null while they are read). */
export function FileSearch({ files, waiting = false, note, onPick, onClose, title, children }: { files: readonly string[] | null; /** More files are on their way. */ waiting?: boolean; note?: (path: string) => string | null; onPick: (relPath: string) => void; onClose: () => void; title: string; children?: ReactNode }) {
  const [search, setSearch] = useState('');
  // The search covers every file; only the best matches are rendered.
  const shown = useMemo(() => pickFiles(files ?? [], search), [files, search]);
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} title={title}>
      <Command label={title} shouldFilter={false} className="flex flex-col gap-2">
        <Command.Input autoFocus value={search} onValueChange={setSearch} placeholder="Type to search files" className="min-h-11 rounded-[var(--radius)] border border-line-control bg-bg px-3 text-ink focus:border-accent focus:outline-none" />
        <Command.List className="max-h-80 overflow-auto">
          <Command.Empty className="p-3 text-ink-muted">{files && !waiting ? 'No matching files.' : <Waiting>Loading files…</Waiting>}</Command.Empty>
          {shown.map((path) => {
            const said = note?.(path);
            return (
              <Command.Item key={path} value={path} onSelect={() => onPick(path)} className="flex cursor-pointer items-baseline gap-3 rounded-[var(--radius-small)] px-2 py-1.5 font-mono text-[12px] data-[selected=true]:bg-accent-tint">
                <span className="min-w-0 break-all">{path}</span>
                {said ? <span className="ml-auto shrink-0 font-sans text-[11px] text-ink-muted">{said}</span> : null}
              </Command.Item>
            );
          })}
        </Command.List>
      </Command>
      {children}
    </Modal>
  );
}

/** Go to file: the tracked and untracked files of a root, without ignored ones. */
export function FilePicker({ root, onPick, onClose, title = 'Choose a file' }: { root: string; onPick: (relPath: string) => void; onClose: () => void; title?: string }) {
  const [files, setFiles] = useState<string[] | null>(null);
  useEffect(() => {
    void attempt(() => host.call('files.list', { root })).then((f) => setFiles((f ?? []).filter((x) => !x.isDir).map((x) => x.path)));
  }, [root]);
  return <FileSearch files={files} onPick={onPick} onClose={onClose} title={title} />;
}

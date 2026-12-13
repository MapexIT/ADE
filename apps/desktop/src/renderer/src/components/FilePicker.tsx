import { Waiting } from '@ade/ui';
import { Command } from 'cmdk';
import { useEffect, useMemo, useState } from 'react';
import { host } from '../lib/bridge.ts';
import { pickFiles } from '../lib/file-picker.ts';
import { attempt } from '../lib/store.ts';
import { Modal } from './Modal.tsx';

/** Go to file / attach file: fuzzy search over the tracked and untracked files of a root. */
export function FilePicker({ root, onPick, onClose, title = 'Choose a file' }: { root: string; onPick: (relPath: string) => void; onClose: () => void; title?: string }) {
  const [files, setFiles] = useState<string[] | null>(null);
  const [search, setSearch] = useState('');
  useEffect(() => {
    void attempt(() => host.call('files.list', { root })).then((f) => setFiles((f ?? []).filter((x) => !x.isDir).map((x) => x.path)));
  }, [root]);
  // The search covers every file; only the best matches are rendered.
  const shown = useMemo(() => pickFiles(files ?? [], search), [files, search]);
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} title={title}>
      <Command label={title} shouldFilter={false} className="flex flex-col gap-2">
        <Command.Input autoFocus value={search} onValueChange={setSearch} placeholder="Type to search files" className="min-h-11 rounded-[var(--radius)] border border-line-control bg-bg px-3 text-ink focus:border-accent focus:outline-none" />
        <Command.List className="max-h-80 overflow-auto">
          <Command.Empty className="p-3 text-ink-muted">{files ? 'No matching files.' : <Waiting>Loading files…</Waiting>}</Command.Empty>
          {shown.map((path) => (
            <Command.Item key={path} value={path} onSelect={() => onPick(path)} className="cursor-pointer rounded-[var(--radius-small)] px-2 py-1.5 font-mono text-[12px] data-[selected=true]:bg-accent-tint">
              {path}
            </Command.Item>
          ))}
        </Command.List>
      </Command>
    </Modal>
  );
}

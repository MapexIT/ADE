import { Button } from '@ade/ui';
import { FolderOpen } from 'lucide-react';
import { useRef, useState } from 'react';
import { useAttachGitOnly } from '../../lib/attach-setting.ts';
import { useAttachable } from '../../lib/attachable.ts';
import { FileSearch } from '../FilePicker.tsx';

/** ST-03: Attach file: every file of the session, or only those Git tracks (Settings, Sessions), or one from elsewhere. */
export function AttachPicker({ sessionId, root, onPick, onOutside, onClose }: { sessionId: string; root: string; onPick: (path: string, fromCheckout: boolean) => void; onOutside: (files: File[]) => void; onClose: () => void }) {
  const gitOnly = useAttachGitOnly();
  const [chosen, setChosen] = useState<boolean | null>(null);
  const every = chosen ?? !gitOnly;
  const list = useAttachable({ sessionId, root, scope: every ? 'all' : 'git', active: true });
  const input = useRef<HTMLInputElement>(null);
  return (
    <FileSearch
      title="Attach a file"
      files={list.ready || list.paths.length ? list.paths : null}
      waiting={!list.ready}
      note={(path) => (list.checkout.has(path) ? 'your checkout' : null)}
      onPick={(path) => onPick(path, list.checkout.has(path))}
      onClose={onClose}
    >
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <label className="flex min-h-9 items-center gap-2">
          <input type="checkbox" checked={every} onChange={(e) => setChosen(e.target.checked)} className="size-5 accent-[var(--accent)]" />
          Include files Git does not track
        </label>
        <Button size="dense" onClick={() => input.current?.click()} icon={<FolderOpen className="size-4" aria-hidden="true" />}>
          From this computer
        </Button>
        <input
          ref={input}
          type="file"
          multiple
          hidden
          data-testid="attach-outside"
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            if (files.length) onOutside(files);
          }}
        />
      </div>
      {list.truncated ? <p className="m-0 mt-2 text-[12px] text-ink-muted">There are too many files to list them all. Use From this computer for one that is missing.</p> : null}
    </FileSearch>
  );
}

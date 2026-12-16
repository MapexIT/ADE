import { FolderSearch, FolderX, ListX } from 'lucide-react';
import { Button } from '@ade/ui';
import { locateWorkspace, removeWorkspace } from '../lib/commands.ts';
import { currentWorkspace, useStore } from '../lib/store.ts';

/** HI-19: the open workspace's folder is gone: show where it is now, or take it off the list. */
export function MissingFolderBar() {
  const ws = useStore(currentWorkspace);
  if (!ws?.missing) return null;
  return (
    <div role="alert" className="ade-fade-in flex flex-wrap items-center gap-3 border-b border-attention-line bg-attention-tint px-4 py-2" data-testid="missing-folder">
      <FolderX className="size-4 shrink-0 text-attention" aria-hidden="true" />
      <span className="min-w-0 flex-1 break-words text-ink">
        The folder of {ws.name} is not at {ws.rootPath} any more. If you moved it, show ADE where it is and its sessions carry on.
      </span>
      <Button size="dense" variant="attention" onClick={() => void locateWorkspace(ws)} icon={<FolderSearch className="size-4" aria-hidden="true" />}>
        Locate folder…
      </Button>
      <Button size="dense" variant="ghost" onClick={() => removeWorkspace(ws)} icon={<ListX className="size-4" aria-hidden="true" />}>
        Remove from list…
      </Button>
    </div>
  );
}

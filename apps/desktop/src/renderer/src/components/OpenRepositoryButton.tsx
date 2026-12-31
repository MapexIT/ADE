import { Button } from '@ade/ui';
import { FolderOpen, FolderPlus } from 'lucide-react';
import { pickAndOpenWorkspace, useFolders } from '../lib/folders.ts';

/** UI-R7, ST-13: open a folder or make a new one, the next action of every "no repository open" empty state. */
export function OpenRepositoryButton() {
  return (
    <span className="inline-flex flex-wrap justify-center gap-2">
    <Button variant="primary" size="dense" icon={<FolderOpen className="size-4" aria-hidden="true" />} onClick={() => void pickAndOpenWorkspace()}>
      Open a folder
    </Button>
    <Button size="dense" icon={<FolderPlus className="size-4" aria-hidden="true" />} onClick={() => useFolders.getState().setNewOpen(true)}>
      New folder
    </Button>
    </span>
  );
}

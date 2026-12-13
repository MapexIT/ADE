import { Button } from '@ade/ui';
import { FolderOpen } from 'lucide-react';
import { pickAndOpenWorkspace } from '../lib/commands.ts';

/** UI-R7: the one next action of every "no repository open" empty state. */
export function OpenRepositoryButton() {
  return (
    <Button variant="primary" size="dense" icon={<FolderOpen className="size-4" aria-hidden="true" />} onClick={() => void pickAndOpenWorkspace()}>
      Open a repository
    </Button>
  );
}

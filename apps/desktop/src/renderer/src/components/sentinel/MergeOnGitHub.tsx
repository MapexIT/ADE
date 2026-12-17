import { Button, type ButtonProps } from '@ade/ui';
import { GitMerge } from 'lucide-react';
import { main } from '../../lib/bridge.ts';
import { attempt } from '../../lib/store.ts';
import { Tooltip } from '../Tooltip.tsx';

/** CO-17: a pull request the Sentinel is on is merged by the user, on GitHub. This only opens its page there. */
export function MergeOnGitHub({ url, label, variant = 'primary' }: { url: string; label: string; variant?: ButtonProps['variant'] }) {
  return (
    <Tooltip label="Opens the pull request on GitHub. The Sentinel never merges, and neither does ADE while it is on">
      <Button size="dense" variant={variant} aria-label={`Merge ${label} on GitHub`} icon={<GitMerge className="size-4" aria-hidden="true" />} onClick={() => void attempt(() => main('main.openExternal', { url }))}>
        Merge on GitHub
      </Button>
    </Tooltip>
  );
}

import type { Landing, LandingsView, TryRun } from '@ade/contracts';
import { Button, cx } from '@ade/ui';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { Copy, FileDiff, FlaskConical, MessagesSquare, MoreHorizontal, Redo2, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { host } from '../../lib/bridge.ts';
import { copyText } from '../../lib/clipboard.ts';
import { carriedLines, clockTime, displayName, fileStateText, isUncommitted, landedLine, summaryMarkdown } from '../../lib/landings.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { DiffDialog } from './DiffDialog.tsx';
import { TakeBackDialog } from './TakeBackDialog.tsx';
import { TryWithoutDialog, TryWithoutPanel } from './TryWithoutPanel.tsx';
import { Tooltip } from '../Tooltip.tsx';

const menuItem = 'flex min-h-9 cursor-pointer items-center gap-2 rounded-[var(--radius-small)] px-3 outline-none data-[highlighted]:bg-accent-tint';

/** RV-22: one landing in full: what it carried, each file's state now, and what can be done with it. */
export function LandingDetail({ workspaceId, view, landing, run, tickedIds }: { workspaceId: string; view: LandingsView; landing: Landing; run: TryRun | null; tickedIds: string[] }) {
  const [dialog, setDialog] = useState<'back' | 'again' | null>(null);
  const [trying, setTrying] = useState(false);
  const [diffOpen, setDiffOpen] = useState(false);
  const nameOf = (id: string) => {
    const l = view.landings.find((x) => x.id === id);
    return l ? displayName(l) : null;
  };
  const carried = carriedLines(landing.carried);
  const name = displayName(landing);
  const branchMoved = landing.checkoutBranch && view.branch && landing.checkoutBranch !== view.branch;
  const tryIds = tickedIds.length ? tickedIds : isUncommitted(landing) ? [landing.id] : [];
  const showsRun = !!run && (run.kind === 'culprit' || run.landingIds.includes(landing.id));

  const copyPatch = () =>
    void attempt(async () => {
      const p = await host.call('landings.patch', { workspaceId, landingId: landing.id });
      await copyText(p.patch, p.truncated ? 'Copied the first 2 MB of the patch.' : 'Patch copied.');
    });
  const openSession = () => {
    if (!landing.sessionId) return;
    useStore.getState().selectSession(landing.sessionId);
    useStore.getState().setTab('sessions');
  };

  return (
    <section aria-labelledby="landing-detail-title" className="ade-fade-in flex h-full min-h-0 flex-col overflow-auto" key={landing.id}>
      <div className="flex flex-col gap-1.5 border-b border-line p-4">
        <h2 id="landing-detail-title" tabIndex={-1} className="m-0 text-[16px] font-semibold outline-none focus-visible:underline">
          {landing.title}
        </h2>
        <p className="m-0 text-ink-muted">{landedLine(landing, clockTime(landing.ts))}</p>
        <p key={landing.sentence} className="ade-fade-in m-0 font-semibold text-ink" data-testid="landing-detail-state">
          {landing.sentence}
        </p>
        {branchMoved ? (
          <p className="m-0 text-ink-muted">
            Landed on <code className="font-mono text-ink">{landing.checkoutBranch}</code>; you are on <code className="font-mono text-ink">{view.branch}</code>
          </p>
        ) : null}
        {landing.how === 'three-way' ? <p className="m-0 text-ink-muted">Git staged the files it merged when this landed.</p> : null}
        {landing.readOnlyReason ? <p className="m-0 text-ink-muted">{landing.readOnlyReason}</p> : null}
        {landing.pullRequest ? <p className="m-0 text-ink-muted">Pull request #{landing.pullRequest}</p> : null}
      </div>

      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3" role="group" aria-label="Landing actions">
        {landing.canLandAgain && !landing.canTakeBack ? (
          <Button variant="primary" size="dense" icon={<Redo2 className="size-4" aria-hidden="true" />} onClick={() => setDialog('again')}>
            Land again
          </Button>
        ) : (
          <Tooltip label={landing.canTakeBack ? undefined : (landing.readOnlyReason ?? 'Nothing left to take back')}><Button variant="primary" size="dense" icon={<Undo2 className="size-4" aria-hidden="true" />} disabled={!landing.canTakeBack} onClick={() => setDialog('back')}>
            Take back
          </Button></Tooltip>
        )}
        {landing.canLandAgain && landing.canTakeBack ? (
          <Button size="dense" icon={<Redo2 className="size-4" aria-hidden="true" />} onClick={() => setDialog('again')}>
            Land again
          </Button>
        ) : null}
        <Tooltip label={!view.checks.length ? 'No checks are set up; add one on the Run page' : !tryIds.length ? 'Only landings still uncommitted in your checkout can be tried without' : undefined}><Button
          size="dense"
          icon={<FlaskConical className="size-4" aria-hidden="true" />}
          disabled={!tryIds.length || !view.checks.length || run?.status === 'running'}
          onClick={() => setTrying(true)}
        >
          {tickedIds.length > 1 ? `Try without ${tickedIds.length} landings` : 'Try without'}
        </Button></Tooltip>
        <Tooltip label={landing.patchKept ? undefined : 'The patch of this landing is not kept'}><Button size="dense" icon={<FileDiff className="size-4" aria-hidden="true" />} disabled={!landing.patchKept} onClick={() => setDiffOpen(true)}>
          Open diff
        </Button></Tooltip>
        <Tooltip label={landing.sessionExists ? undefined : 'The session was deleted from history'}><Button size="dense" icon={<MessagesSquare className="size-4" aria-hidden="true" />} disabled={!landing.sessionExists} onClick={openSession}>
          Open session
        </Button></Tooltip>
        <Menu.Root>
          <Tooltip label="More actions" description="Copy patch, copy summary">
            <Menu.Trigger asChild>
              <Button size="icon" variant="ghost" aria-label={`More for ${name}'s landing`} icon={<MoreHorizontal className="size-4" aria-hidden="true" />} />
            </Menu.Trigger>
          </Tooltip>
          <Menu.Portal>
            <Menu.Content align="end" sideOffset={4} className="ade-pop z-50 min-w-48 rounded-[var(--radius)] border border-line bg-[var(--surface-glass)] p-1 shadow-[var(--shadow-pop)] backdrop-blur-xl">
              <Menu.Item disabled={!landing.patchKept} onSelect={copyPatch} className={cx(menuItem, !landing.patchKept && 'opacity-45')}>
                <Copy className="size-4" aria-hidden="true" /> Copy patch
              </Menu.Item>
              <Menu.Item onSelect={() => void copyText(summaryMarkdown(landing), 'Summary copied.')} className={menuItem}>
                <Copy className="size-4" aria-hidden="true" /> Copy summary
              </Menu.Item>
            </Menu.Content>
          </Menu.Portal>
        </Menu.Root>
      </div>

      {showsRun ? <TryWithoutPanel workspaceId={workspaceId} run={run!} landingId={landing.id} nameOf={nameOf} /> : null}

      {carried.length ? (
        <section aria-label="Carried" className="border-b border-line px-4 py-3">
          <h3 className="m-0 mb-1 text-[12px] font-semibold text-ink-muted">Carried</h3>
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
            {carried.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </section>
      ) : null}

      <table className="w-full table-fixed border-collapse text-[13px]">
        <caption className="sr-only">Files of this landing</caption>
        <colgroup>
          <col />
          <col className="w-28" />
          <col className="w-56" />
        </colgroup>
        <thead>
          <tr className="border-b border-line text-left text-[12px] text-ink-muted">
            <th scope="col" className="py-2 pl-4 font-normal">File</th>
            <th scope="col" className="py-2 font-normal">Lines</th>
            <th scope="col" className="py-2 pr-4 font-normal">State now</th>
          </tr>
        </thead>
        <tbody>
          {landing.files.map((f) => (
            <tr key={f.path} className="border-b border-line align-top">
              <Tooltip label={f.path}><td className="truncate py-1.5 pl-4 font-mono text-[12px]">
                {f.path}
              </td></Tooltip>
              <td className="py-1.5 text-ink-muted">
                +{f.added} −{f.removed}
              </td>
              <td className="py-1.5 pr-4">
                <span key={f.state ?? 'none'} className="ade-fade-in">
                  {fileStateText(f, nameOf)}
                </span>
                {f.alsoIn.length ? <span className="block text-[12px] text-ink-muted">Also landed by {f.alsoIn.map((id) => nameOf(id) ?? 'another landing').join(', ')}</span> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <TakeBackDialog workspaceId={workspaceId} landing={landing} direction={dialog} onClose={() => setDialog(null)} />
      <TryWithoutDialog workspaceId={workspaceId} open={trying} landings={view.landings.filter((l) => tryIds.includes(l.id))} checks={view.checks} onClose={() => setTrying(false)} />
      <DiffDialog workspaceId={workspaceId} landing={diffOpen ? landing : null} onClose={() => setDiffOpen(false)} />
    </section>
  );
}

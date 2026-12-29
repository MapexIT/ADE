import { CircleCheck, CircleDashed, RefreshCw } from 'lucide-react';
import { Button, cx, Waiting } from '@ade/ui';
import { useAgentsHere } from '../../lib/agents-here.ts';

/** HI-17: the coding CLIs on the current workspace's machine, when that is not this computer. */
export function RemoteClis({ active, wide }: { active: boolean; wide?: boolean }) {
  const { agents, remoteHost, problem, checking, recheck } = useAgentsHere(active);
  if (!remoteHost) return null;
  const real = agents.filter((a) => a.id !== 'fake');
  return (
    <>
    <section className="flex flex-col gap-1" aria-label={`Coding CLIs on ${remoteHost}`} data-testid="remote-clis">
      <div className="flex items-center gap-2 px-1">
        <h3 className="m-0 mr-auto text-[13px] font-semibold">On {remoteHost}</h3>
        <Button size="dense" variant="ghost" busy={checking} onClick={() => void recheck()} icon={<RefreshCw className="size-4" aria-hidden="true" />} aria-label={`Check the CLIs on ${remoteHost} again`}>
          Check again
        </Button>
      </div>
      {problem ? <p className="m-0 px-1 text-[12px] text-ink-muted">{problem}</p> : null}
      {!problem && !agents.length ? <Waiting>Looking for CLIs on {remoteHost}…</Waiting> : null}
      <ul className={cx('m-0 list-none p-0', wide ? 'grid grid-cols-1 items-start gap-2 xl:grid-cols-2' : 'flex flex-col gap-1')}>
        {real.map((a) => {
          const ready = a.health === 'ready';
          const Icon = ready ? CircleCheck : CircleDashed;
          return (
            <li key={a.id} className="flex flex-col gap-1 rounded-[var(--radius-small)] border border-line bg-surface/60 px-3 py-2" data-testid={`remote-cli-${a.id}`}>
              <div className="flex items-center gap-2">
                <Icon className={cx('size-4 shrink-0', ready ? 'text-accent-soft' : 'text-ink-muted')} aria-hidden="true" />
                <span className="font-semibold">{a.label}</span>
                <span className="text-[12px] text-ink-muted">{ready ? 'Installed' : a.path ? 'Cannot start' : 'Not installed'}</span>
                {a.version ? <span className="ml-auto truncate font-mono text-[11px] text-ink-muted">{a.version}</span> : null}
              </div>
              {a.path ? <code className="break-all font-mono text-[11px] text-ink-muted">{a.path}</code> : null}
              {a.reason ? <p className="m-0 text-[12px] text-ink-muted">{a.reason}</p> : null}
            </li>
          );
        })}
      </ul>
    </section>
    {wide ? <h3 className="m-0 mt-5 mb-2 px-1 text-[13px] font-semibold">On this computer</h3> : null}
    </>
  );
}

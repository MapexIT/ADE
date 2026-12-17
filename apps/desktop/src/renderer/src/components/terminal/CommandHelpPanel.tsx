import { catalogueFor, helpFor, type CommandHelp } from '@ade/shell-integration/command-help';
import { CircleHelp, TriangleAlert, X } from 'lucide-react';
import { cx, SectionLabel } from '@ade/ui';
import { COMMAND_HELP_SETTING } from '@ade/session-core';
import type { ReactNode } from 'react';
import { useEffect, useMemo, useState } from 'react';
import { host, pty } from '../../lib/bridge.ts';
import { useCommandHelpEnabled, useCommandHelpSetting, useTypedLines } from '../../lib/command-help.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { destructiveReason } from '../../lib/terminal-intel.ts';
import { useTerminals } from '../../lib/terminals.ts';
import { Tooltip } from '../Tooltip.tsx';

/**
 * SM-24: how the command being typed works, over the command history while its name is complete: what each typed word
 * means, then everything else it can take. It goes away when the command runs or the line is empty again.
 */
export function CommandHelpPanel({ terminalId }: { terminalId: string }) {
  const enabled = useCommandHelpEnabled();
  const shell = useTerminals((t) => t.terminals[terminalId]?.shell);
  const line = useTypedLines((t) => t.byTerminal[terminalId] ?? '');
  const help = useMemo(() => (enabled && shell && line ? helpFor(line, catalogueFor(shell)) : null), [enabled, shell, line]);
  // Closed for this command line; the next one shows it again.
  const [closed, setClosed] = useState(false);
  useEffect(() => {
    if (!line) setClosed(false);
  }, [line]);
  if (!help || closed) return null;
  const put = (text: string) => void pty.call('pty.write', { id: terminalId, data: `${/\s$/.test(line) ? '' : ' '}${text} ` });
  const turnOff = async () => {
    if (!(await attempt(() => host.call('settings.set', { key: COMMAND_HELP_SETTING, value: false })))) return;
    useCommandHelpSetting.getState().put(false);
    useStore.getState().toast('Help with commands is off. Turn it on again in Settings, Sessions and terminals.');
  };
  return (
    <aside
      aria-label={`How ${help.title} works`}
      data-testid="command-help"
      className="ade-help-panel absolute inset-0 z-10 flex flex-col bg-surface"
      // The terminal keeps the focus, so typing goes on after a click here.
      onMouseDown={(e) => e.preventDefault()}
    >
      <header className="flex items-center gap-2 border-b border-line px-3 py-2">
        <CircleHelp className="size-4 shrink-0 text-accent-soft" aria-hidden="true" />
        <h2 className="m-0 min-w-0 flex-1 truncate font-mono text-[13px] font-semibold text-ink">{help.title}</h2>
        <button type="button" onClick={() => void turnOff()} className="min-h-8 rounded-[var(--radius-small)] px-2 text-[12px] text-ink-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-accent">
          Turn off
        </button>
        <Tooltip label="Close" description="Until the next command">
          <button type="button" aria-label="Close command help" onClick={() => setClosed(true)} className="flex min-h-8 min-w-8 items-center justify-center rounded-[var(--radius-small)] text-ink-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-accent">
            <X className="size-4" aria-hidden="true" />
          </button>
        </Tooltip>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3 text-[12.5px]">
        <Intro help={help} line={line} />
        {help.parts.length > 1 ? (
          <Part title="What you typed">
            <dl className="m-0 grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-4 gap-y-1.5">
              {help.parts.map((p, i) => (
                <div key={`${i}${p.text}`} className="contents">
                  <dt className={cx('max-w-44 truncate font-mono', p.kind === 'value' ? 'text-ink-soft' : 'text-accent-soft')}>{p.text}</dt>
                  <dd className="m-0 text-ink-soft">{p.meaning ? p.meaning[0]!.toUpperCase() + p.meaning.slice(1) : <span className="text-ink-muted">Not known to ADE</span>}</dd>
                </div>
              ))}
            </dl>
          </Part>
        ) : null}
        {help.subcommands.length ? (
          <Part title="Commands">
            <Rows rows={help.subcommands.map((s) => ({ name: s.names.join(', '), args: s.args, text: s.text, put: s.names[0]! }))} onPut={put} />
          </Part>
        ) : null}
        {help.options.length ? (
          <Part title="Options">
            <Rows rows={help.options.map((o) => ({ name: o.names.join(', '), args: o.args, text: o.text, put: o.names.at(-1)! }))} onPut={put} />
          </Part>
        ) : null}
      </div>
    </aside>
  );
}

function Intro({ help, line }: { help: CommandHelp; line: string }) {
  const danger = destructiveReason(line);
  return (
    <div className="flex flex-col gap-2">
      <p className="m-0 text-[13px] text-ink">{help.text}.</p>
      <code className="block overflow-x-auto rounded-[var(--radius-small)] border border-line bg-surface-sunken px-2.5 py-2 font-mono text-[12px] whitespace-pre text-ink-soft">{help.usage}</code>
      {help.also.length ? <p className="m-0 text-ink-muted">Also: {help.also.join(', ')}</p> : null}
      {danger ? (
        <p className="m-0 flex items-start gap-2 rounded-[var(--radius-small)] border border-attention px-2.5 py-2 text-ink">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          Careful: this {danger}.
        </p>
      ) : null}
    </div>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <SectionLabel>{title}</SectionLabel>
      {children}
    </section>
  );
}

function Rows({ rows, onPut }: { rows: { name: string; args: string; text: string; put: string }[]; onPut(text: string): void }) {
  return (
    <ul className="m-0 flex list-none flex-col p-0">
      {rows.map((r) => (
        <li key={r.name}>
          <button type="button" onClick={() => onPut(r.put)} aria-label={`Add ${r.put}: ${r.text}`} className="flex min-h-8 w-full flex-col gap-0.5 rounded-[var(--radius-small)] px-2 py-1 text-left hover:bg-accent-tint focus-visible:outline-2 focus-visible:outline-accent">
            <span className="font-mono text-[12px] text-ink">
              {r.name} {r.args ? <span className="text-ink-muted">{r.args}</span> : null}
            </span>
            <span className="text-ink-muted">{r.text}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

import { Check, CheckCheck, ChevronRight, CircleMinus, Globe, MessageCircleQuestionMark, Save, Shield, ShieldAlert } from 'lucide-react';
import { Badge, Button, cx, SectionLabel } from '@ade/ui';
import { SensitiveCategory, type SensitiveFinding, type SensitiveLookupPreview, type SensitiveLookupResult, type SensitiveSettings, type SensitiveView, type Session } from '@ade/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { host } from '../lib/bridge.ts';
import { CATEGORY_HINTS, CATEGORY_LABELS, askWhyPrompt, isOpen, mentionText, routeText, seenText, turnText, weightLabel, whereText } from '../lib/sensitive.ts';
import { attempt, useStore } from '../lib/store.ts';
import { inputClass } from './Modal.tsx';
import { Tooltip } from './Tooltip.tsx';

const PAGE = 30;

/**
 * RV-18: the session's sensitive changes. Reloads whenever `refreshKey` changes (pass the changes list, so it follows
 * that list's debounce). A response is dropped when a newer request or a `setView` call came after it.
 */
export function useSensitive(sessionId: string | null, refreshKey: unknown) {
  const [loaded, setLoaded] = useState<{ sessionId: string; view: SensitiveView } | null>(null);
  const generation = useRef(0);
  const setView = useCallback(
    (v: SensitiveView) => {
      generation.current++;
      if (sessionId) setLoaded({ sessionId, view: v });
    },
    [sessionId],
  );
  const state = useStore((s) => (sessionId ? s.sessions[sessionId]?.state : undefined));
  const ended = state === 'landed' || state === 'discarded';
  useEffect(() => {
    const mine = ++generation.current;
    if (!sessionId || ended) return;
    const keep = (v: SensitiveView | null) => mine === generation.current && setLoaded(v ? { sessionId, view: v } : null);
    void host.call('sensitive.list', { sessionId }).then(keep, () => keep(null));
  }, [sessionId, ended, refreshKey]);
  return { view: !ended && loaded?.sessionId === sessionId ? loaded.view : null, setView };
}

/** "Ask the agent why": opens the session with a message in its box for the user to edit. Nothing is sent from here. */
function askAgentWhy(sessionId: string, f: SensitiveFinding) {
  const s = useStore.getState();
  if (s.selectedSessionId !== sessionId) s.selectSession(sessionId);
  s.set({ tab: 'sessions', composerDraft: { sessionId, text: askWhyPrompt(f) } });
}

/** The weight as an icon and its words: filled violet for "Look closely", outlined for "Worth a look". */
function WeightMark({ weight }: { weight: SensitiveFinding['weight'] }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-accent-soft">
      <span
        aria-hidden="true"
        className={cx('inline-flex size-5 shrink-0 items-center justify-center rounded-[var(--radius-small)]', weight === 'close' ? 'bg-accent-strong text-accent-ink' : 'border border-accent text-accent-soft')}
      >
        <ShieldAlert className="size-3.5" />
      </span>
      {weightLabel(weight)}
    </span>
  );
}

/** RV-18: a small shield on a flagged file in the changed-files list. */
export function SensitiveMark({ count }: { count: number }) {
  if (!count) return null;
  return (
    <Tooltip label={`${count} sensitive change${count === 1 ? '' : 's'} not marked as seen`}><Badge tone="accent">
      <Shield aria-hidden="true" className="size-3.5" />
      {count === 1 ? 'Sensitive' : `${count} sensitive`}
    </Badge></Tooltip>
  );
}

/** "Look up in the registry": shows the exact command first and runs it only when pressed. */
function RegistryLookup({ session, name }: { session: Session; name: string }) {
  const [preview, setPreview] = useState<SensitiveLookupPreview | null>(null);
  const [result, setResult] = useState<SensitiveLookupResult | null>(null);
  const [running, setRunning] = useState(false);
  useEffect(() => {
    let live = true;
    void host.call('sensitive.lookupPreview', { sessionId: session.id, name }).then((p) => live && setPreview(p), () => live && setPreview(null));
    return () => {
      live = false;
    };
  }, [session.id, name]);
  if (!preview) return null;
  const run = async () => {
    setRunning(true);
    const r = await attempt(() => host.call('sensitive.lookup', { sessionId: session.id, name }));
    setRunning(false);
    if (r) setResult(r);
  };
  return (
    <div role="group" aria-label={`Look up ${name} in the registry`} className="flex flex-col gap-1.5 rounded-[var(--radius-small)] border border-line bg-surface-sunken p-2">
      <span className="text-[12px] text-ink-muted">This asks the npm registry over the network:</span>
      <code className="font-mono text-[12px] break-all text-ink">{preview.command.join(' ')}</code>
      {preview.enabled ? (
        <Button size="dense" busy={running} icon={<Globe className="size-4" aria-hidden="true" />} onClick={() => void run()} className="self-start">
          Run the look-up
        </Button>
      ) : (
        <span className="text-[12px] text-ink-muted">Off. Switch on &quot;Look up in the registry&quot; in Settings to run it.</span>
      )}
      {result ? (
        <p role="status" className="m-0 text-[12.5px]">
          {result.error
            ? result.error
            : `First published ${result.created ? new Date(result.created).toLocaleDateString('en-GB', { dateStyle: 'medium' }) : 'on an unknown date'}; ${result.versions ?? 'an unknown number of'} version${result.versions === 1 ? '' : 's'}.`}
        </p>
      ) : null}
    </div>
  );
}

function FindingRow({
  session,
  finding: f,
  included,
  onOpen,
  onSeen,
  onLeaveOut,
}: {
  session: Session;
  finding: SensitiveFinding;
  included: boolean;
  onOpen: (path: string, line: number | null) => void;
  onSeen: (ids: string[]) => void;
  onLeaveOut: (path: string) => void;
}) {
  const [lookup, setLookup] = useState(false);
  const seen = seenText(f);
  return (
    <li className={cx('flex flex-col gap-1.5 rounded-[var(--radius)] border p-2.5', isOpen(f) ? 'border-line' : 'border-line opacity-75')} aria-label={f.title}>
      <div className="flex flex-wrap items-center gap-1.5">
        <WeightMark weight={f.weight} />
        <span className="text-[12px] text-ink-muted">{CATEGORY_LABELS[f.category]}</span>
        {seen ? <Badge tone={f.seen === 'changed' ? 'attention' : 'neutral'}>{seen}</Badge> : null}
        {f.expected ? <Badge>Expected path</Badge> : null}
      </div>
      <p className="m-0 text-[13px] break-words text-ink">{f.title}</p>
      {f.detail ? <p className="m-0 text-[12px] break-words text-ink-muted">{f.detail}</p> : null}
      <button type="button" onClick={() => onOpen(f.path, f.line)} className="self-start text-left font-mono text-[12px] break-all text-accent-soft underline-offset-2 hover:underline">
        {whereText(f)}
      </button>
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-[12px] text-ink-muted">
        <li>{turnText(f)}</li>
        <li>{mentionText(f)}</li>
        <li className="break-words">{routeText(f)}</li>
      </ul>
      <div className="flex flex-wrap gap-1 [&>button]:px-2">
        {f.seen !== 'yes' ? (
          <Button size="dense" icon={<Check className="size-4" aria-hidden="true" />} onClick={() => onSeen([f.id])} aria-label={`Seen: ${f.title}`}>
            Seen
          </Button>
        ) : null}
        <Button size="dense" variant="ghost" icon={<MessageCircleQuestionMark className="size-4" aria-hidden="true" />} onClick={() => askAgentWhy(session.id, f)}>
          Ask the agent why
        </Button>
        <Button size="dense" variant="ghost" icon={<CircleMinus className="size-4" aria-hidden="true" />} disabled={!included} onClick={() => onLeaveOut(f.path)}>
          {included ? 'Leave out of landing' : 'Left out of landing'}
        </Button>
        {f.lookup ? (
          <Button size="dense" variant="ghost" icon={<Globe className="size-4" aria-hidden="true" />} aria-expanded={lookup} onClick={() => setLookup((v) => !v)}>
            Look up in the registry
          </Button>
        ) : null}
      </div>
      {lookup && f.lookup ? <RegistryLookup session={session} name={f.lookup} /> : null}
    </li>
  );
}

/**
 * RV-18: the Sensitive changes section above the changed-files list. Hidden when nothing is found. Every action is a
 * user's: marking seen, asking the agent (a message to edit and send) and leaving a file out of the land selection.
 */
export function SensitiveSection({
  session,
  view,
  onView,
  selected,
  onOpen,
  onLeaveOut,
}: {
  session: Session;
  view: SensitiveView | null;
  onView: (v: SensitiveView) => void;
  selected: ReadonlySet<string>;
  onOpen: (path: string, line: number | null) => void;
  onLeaveOut: (path: string) => void;
}) {
  const [open, setOpen] = useState(true);
  const [shown, setShown] = useState(PAGE);
  if (!view || !view.findings.length) return null;
  const markSeen = (ids: string[]) => {
    for (let i = 0; i < ids.length; i += 100) {
      void attempt(() => host.call('sensitive.seen', { sessionId: session.id, ids: ids.slice(i, i + 100) })).then((v) => v && onView(v));
    }
  };
  const unseen = view.findings.filter((f) => f.seen !== 'yes').map((f) => f.id);
  return (
    <section aria-label="Sensitive changes" className="flex flex-col gap-2 rounded-[var(--radius)] border border-accent/60 bg-accent-tint/40 p-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" aria-expanded={open} aria-controls="sensitive-list" onClick={() => setOpen((v) => !v)} className="flex min-h-9 flex-1 items-center gap-1.5 text-left font-semibold">
          <ChevronRight aria-hidden="true" className={cx('size-4 transition-transform duration-150 ease-out motion-reduce:transition-none', open && 'rotate-90')} />
          Sensitive changes
        </button>
        <Badge tone={view.counted ? 'accent' : 'neutral'}>{view.counted ? `${view.counted} to look at` : 'All seen'}</Badge>
      </div>
      {open ? (
        <div id="sensitive-list" className="ade-sensitive-in flex flex-col gap-2">
          <p className="m-0 text-[12px] text-ink-muted">Found from Git and this session&apos;s events. No model reads your code, and nothing here blocks landing.</p>
          {view.notes.map((n) => (
            <p key={n} className="m-0 text-[12px] text-ink-muted">
              {n}
            </p>
          ))}
          {unseen.length > 1 ? (
            <Button size="dense" variant="ghost" icon={<CheckCheck className="size-4" aria-hidden="true" />} className="self-start" onClick={() => markSeen(unseen)}>
              Mark all as seen
            </Button>
          ) : null}
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {view.findings.slice(0, shown).map((f) => (
              <FindingRow key={f.id} session={session} finding={f} included={selected.has(f.path)} onOpen={onOpen} onSeen={markSeen} onLeaveOut={onLeaveOut} />
            ))}
          </ul>
          {view.findings.length > shown ? (
            <Button size="dense" variant="ghost" className="self-start" onClick={() => setShown((n) => n + PAGE)}>
              Show {Math.min(PAGE, view.findings.length - shown)} more of {view.findings.length - shown}
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

/** RV-18 settings for this workspace: categories, expected paths and the registry look-up (off by default). */
export function SensitiveSettingsSection({ workspaceId }: { workspaceId: string }) {
  const [settings, setSettings] = useState<SensitiveSettings | null>(null);
  const [expected, setExpected] = useState('');
  const toast = useStore((s) => s.toast);
  useEffect(() => {
    void host.call('sensitive.settings.get', { workspaceId }).then((s) => {
      setSettings(s);
      setExpected(s.expected.join('\n'));
    });
  }, [workspaceId]);
  if (!settings) return null;
  const toggle = (c: SensitiveCategory, on: boolean) => setSettings({ ...settings, off: on ? settings.off.filter((x) => x !== c) : [...settings.off, c] });
  const save = async () => {
    const patterns = expected.split('\n').map((l) => l.trim()).filter(Boolean);
    const saved = await attempt(() => host.call('sensitive.settings.set', { workspaceId, settings: { ...settings, expected: patterns } }));
    if (saved) {
      setSettings(saved);
      setExpected(saved.expected.join('\n'));
      toast('Sensitive changes settings saved.');
    }
  };
  return (
    <section aria-label="Sensitive changes" className="flex flex-col gap-2">
      <SectionLabel>Sensitive changes</SectionLabel>
      <p className="m-0 text-[12px] text-ink-muted">What Review lists for a second look in this workspace. Found from Git and stored events with no model call.</p>
      {SensitiveCategory.options.map((c) => (
        <label key={c} className="flex min-h-11 items-start gap-2">
          <input type="checkbox" checked={!settings.off.includes(c)} onChange={(e) => toggle(c, e.target.checked)} className="mt-1 size-5 accent-[var(--accent)]" />
          <span>
            {CATEGORY_LABELS[c]}
            <span className="block text-[12px] text-ink-muted">{CATEGORY_HINTS[c]}</span>
          </span>
        </label>
      ))}
      <label htmlFor="sensitive-expected" className="font-semibold">
        Expected paths
      </label>
      <textarea
        id="sensitive-expected"
        rows={3}
        value={expected}
        onChange={(e) => setExpected(e.target.value)}
        placeholder={'One pattern per line, for example\n.github/workflows/**'}
        className={`${inputClass} font-mono text-[12px]`}
        aria-describedby="sensitive-expected-hint"
      />
      <span id="sensitive-expected-hint" className="text-[12px] text-ink-muted">
        Up to 20 patterns. Findings there are listed but never counted.
      </span>
      <label className="flex min-h-11 items-start gap-2">
        <input type="checkbox" checked={settings.registryLookup} onChange={(e) => setSettings({ ...settings, registryLookup: e.target.checked })} className="mt-1 size-5 accent-[var(--accent)]" />
        <span>
          Look up in the registry
          <span className="block text-[12px] text-ink-muted">
            Lets you check when a new npm package was first published. It runs npm view, which asks the npm registry over the network, and only when you press it. Off by default.
          </span>
        </span>
      </label>
      <Button icon={<Save className="size-4" aria-hidden="true" />} className="self-start" onClick={() => void save()}>
        Save sensitive changes settings
      </Button>
    </section>
  );
}

import { BENCH_LIMITS, type BenchChoices, type BenchConfig, type BenchOptions, type BenchRun, type PermissionProfile } from '@ade/contracts';
import { overLimit, plannedAttempts, planSentence } from '@ade/session-core';
import { Button, Skeleton } from '@ade/ui';
import { Play, Plus, Trash2 } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import { agentLabel, choiceWords, defaultOptions, newConfig, PROFILE_WORDS, WHERE_WORDS } from '../../lib/bench.ts';
import { host } from '../../lib/bridge.ts';
import { attempt } from '../../lib/store.ts';
import { inputClass, Modal } from '../Modal.tsx';
import { SessionMarkOf } from '../SessionMark.tsx';
import { Tooltip } from '../Tooltip.tsx';

const dateText = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const checkbox = 'size-4 accent-[var(--accent)]';
const selectClass = `${inputClass} min-h-9`;

/**
 * HI-16: the New bench dialog. Tasks (landed sessions, with why some cannot be chosen), configurations (an installed
 * agent with a model and a mode it advertised), where and how the attempts run, and a summary. Nothing starts before
 * "Start N attempts".
 */
export function NewBenchDialog({ workspaceId, open, onOpenChange, onStarted }: { workspaceId: string; open: boolean; onOpenChange: (open: boolean) => void; onStarted: (run: BenchRun) => void }) {
  const [choices, setChoices] = useState<BenchChoices | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [configs, setConfigs] = useState<BenchConfig[]>([]);
  const [options, setOptions] = useState<BenchOptions>(defaultOptions([]));
  const [busy, setBusy] = useState(false);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    let live = true;
    setChoices(null);
    setFailed(null);
    host
      .call('bench.choices', { workspaceId })
      .then((c) => {
        if (!live) return;
        setChoices(c);
        setTicked(new Set());
        const first = newConfig(c.agents, []);
        setConfigs([first, { ...newConfig(c.agents, [first]), lessons: false }]);
        setOptions(defaultOptions(c.checks.filter((x) => x.chosen).map((x) => x.id)));
      })
      .catch((err: Error) => live && setFailed(err.message));
    return () => {
      live = false;
    };
  }, [open, workspaceId]);

  const chosenTasks = useMemo(() => (choices?.tasks ?? []).filter((t) => ticked.has(t.sessionId)), [choices, ticked]);
  const n = plannedAttempts(chosenTasks.length, configs);
  const over = overLimit(n);
  const agentProblem = configs.map((c) => choices?.agents.find((a) => a.agentId === c.agentId)?.reason ?? null).find(Boolean) ?? null;
  const autonomousBlocked = options.permissionProfile === 'autonomous' && !choices?.sandboxAvailable;
  const blocked = !chosenTasks.length ? 'Choose at least one task.' : !configs.length ? 'Add a configuration.' : (over ?? agentProblem ?? (autonomousBlocked ? 'Autonomous needs the host sandbox.' : null));

  const setConfig = (key: string, patch: Partial<BenchConfig>) => setConfigs((list) => list.map((c) => (c.key === key ? { ...c, ...patch } : c)));
  const setOpt = (patch: Partial<BenchOptions>) => setOptions((o) => ({ ...o, ...patch }));

  const start = () =>
    void attempt(async () => {
      setBusy(true);
      try {
        const run = await host.call('bench.start', { workspaceId, taskIds: chosenTasks.map((t) => t.sessionId), configs, options });
        onStarted(run);
        onOpenChange(false);
      } finally {
        setBusy(false);
      }
    });

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      wide
      title="New bench"
      description="Replay landed sessions on other agents, models and modes. Each attempt is an ordinary session; nothing lands from a bench."
      footer={
        <div className="flex w-full flex-wrap items-center justify-end gap-2">
          {blocked && choices ? <span className="mr-auto text-[12px] text-ink-muted">{blocked}</span> : null}
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="primary" icon={<Play className="size-4" aria-hidden="true" />} disabled={!!blocked || !choices} busy={busy} onClick={start} data-testid="bench-start">
            Start {n} {n === 1 ? 'attempt' : 'attempts'}
          </Button>
        </div>
      }
    >
      {failed ? <p className="m-0 text-ink">The tasks could not be read: {failed}</p> : null}
      {!choices && !failed ? <Skeleton label="Reading landed sessions" lines={4} /> : null}
      {choices ? (
        <div className="flex flex-col gap-5">
          <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
            <legend className="mb-1 text-[13px] font-semibold">Tasks</legend>
            {!choices.tasks.length ? <p className="m-0 text-ink-muted">Nothing has landed in this repository yet. Land a session and it can be replayed here.</p> : null}
            <ul className="m-0 flex max-h-56 list-none flex-col gap-1 overflow-y-auto p-0" aria-label="Landed sessions">
              {choices.tasks.map((t) => {
                const boxId = `${id}-task-${t.sessionId}`;
                const why = `${boxId}-why`;
                return (
                  <li key={t.sessionId} className="flex items-start gap-2 rounded-[var(--radius-small)] px-2 py-1.5 hover:bg-surface-raised/60">
                    <input
                      id={boxId}
                      type="checkbox"
                      className={`${checkbox} mt-0.5`}
                      disabled={!t.choosable}
                      checked={ticked.has(t.sessionId)}
                      aria-describedby={why}
                      onChange={() =>
                        setTicked((s) => {
                          const next = new Set(s);
                          if (next.has(t.sessionId)) next.delete(t.sessionId);
                          else if (next.size < BENCH_LIMITS.tasks) next.add(t.sessionId);
                          return next;
                        })
                      }
                    />
                    <label htmlFor={boxId} className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <SessionMarkOf sessionId={t.sessionId} />
                        <span className={t.choosable ? 'truncate font-semibold text-ink' : 'truncate text-ink-muted'}>{t.title}</span>
                      </span>
                      <span id={why} className="text-[12px] text-ink-muted">
                        {agentLabel(t.agentId)} · landed {dateText(t.landedAt)} · {t.paths.length} {t.paths.length === 1 ? 'file' : 'files'}, +{t.added} −{t.removed} · {t.patchKept ? 'patch kept' : 'patch no longer kept'}
                        {t.attachments ? ` · ${t.attachments} attached ${t.attachments === 1 ? 'file' : 'files'}` : ''}
                        {t.followUps ? ` · ${t.followUps} ${t.followUps === 1 ? 'follow-up' : 'follow-ups'}` : ''}
                        {t.reason ? <span className="block text-ink">Cannot be chosen: {t.reason}</span> : null}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
            <label className="flex items-start gap-2 text-[13px]">
              <input type="checkbox" className={`${checkbox} mt-0.5`} checked={options.followUps} onChange={(e) => setOpt({ followUps: e.target.checked })} />
              <span>
                Replay my follow-ups too
                <span className="block text-[12px] text-ink-muted">Sends each session’s later prompts in order, each after the attempt’s previous turn ends. Marked “Follow-ups replayed, not reactive”.</span>
              </span>
            </label>
          </fieldset>

          <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
            <legend className="mb-1 text-[13px] font-semibold">Configurations</legend>
            {configs.map((c, i) => {
              const agent = choices.agents.find((a) => a.agentId === c.agentId);
              const models = agent?.models ?? [];
              const modes = agent?.modes ?? [];
              const rowId = `${id}-cfg-${c.key}`;
              return (
                <div key={c.key} role="group" aria-label={`Configuration ${i + 1}`} className="flex flex-wrap items-end gap-2 rounded-[var(--radius)] border border-line px-2 py-2">
                  <label className="flex flex-col gap-1 text-[12px] text-ink-muted">
                    Agent
                    <select aria-label="Agent" className={selectClass} value={c.agentId} onChange={(e) => setConfig(c.key, { agentId: e.target.value as BenchConfig['agentId'], modelId: null, modeId: null })}>
                      {choices.agents.map((a) => (
                        <option key={a.agentId} value={a.agentId} disabled={!!a.reason}>
                          {a.label}
                          {a.version ? ` ${a.version}` : ''}
                          {a.reason ? ` (${a.reason})` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1 text-[12px] text-ink-muted">
                    Model
                    <select aria-label="Model" className={selectClass} value={c.modelId ?? ''} disabled={!models.length} aria-describedby={`${rowId}-model`} onChange={(e) => setConfig(c.key, { modelId: e.target.value || null })}>
                      <option value="">Agent’s default</option>
                      {models.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1 text-[12px] text-ink-muted">
                    Mode
                    <select aria-label="Mode" className={selectClass} value={c.modeId ?? ''} disabled={!modes.length} aria-describedby={`${rowId}-model`} onChange={(e) => setConfig(c.key, { modeId: e.target.value || null })}>
                      <option value="">Agent’s default</option>
                      {modes.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex min-h-9 items-center gap-2 text-[13px]">
                    <input type="checkbox" className={checkbox} checked={c.lessons} onChange={(e) => setConfig(c.key, { lessons: e.target.checked })} />
                    Lessons
                  </label>
                  <label className="flex flex-col gap-1 text-[12px] text-ink-muted">
                    Runs
                    <select aria-label="Runs" className={selectClass} value={c.repeats} onChange={(e) => setConfig(c.key, { repeats: Number(e.target.value) })}>
                      {[1, 2, 3].map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </select>
                  </label>
                  <Tooltip label="Remove this configuration">
                    <Button size="icon" variant="ghost" aria-label={`Remove configuration ${i + 1}`} icon={<Trash2 className="size-4" aria-hidden="true" />} onClick={() => setConfigs((l) => l.filter((x) => x.key !== c.key))} />
                  </Tooltip>
                  <span id={`${rowId}-model`} className="w-full text-[12px] text-ink-muted">
                    {[choiceWords(models, 'models'), choiceWords(modes, 'modes')].filter(Boolean).join(' ') || `${agentLabel(c.agentId)} advertised ${models.length} ${models.length === 1 ? 'model' : 'models'} and ${modes.length} ${modes.length === 1 ? 'mode' : 'modes'}.`}
                  </span>
                </div>
              );
            })}
            <div>
              <Button size="dense" icon={<Plus className="size-4" aria-hidden="true" />} disabled={configs.length >= BENCH_LIMITS.configs} onClick={() => setConfigs((l) => [...l, newConfig(choices.agents, l)])}>
                Add configuration
              </Button>
            </div>
          </fieldset>

          <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
            <legend className="mb-1 text-[13px] font-semibold">Where attempts run</legend>
            {(['worktree', 'isolated'] as const).map((w) => (
              <label key={w} className="flex items-start gap-2 text-[13px]">
                <input type="radio" name={`${id}-where`} className={`${checkbox} mt-0.5`} checked={options.where === w} onChange={() => setOpt({ where: w })} />
                <span>
                  {WHERE_WORDS[w].label}
                  <span className="block text-[12px] text-ink-muted">{WHERE_WORDS[w].sentence}</span>
                </span>
              </label>
            ))}
          </fieldset>

          <fieldset className="m-0 grid min-w-0 grid-cols-1 gap-3 border-0 p-0 sm:grid-cols-2">
            <legend className="mb-1 text-[13px] font-semibold">How attempts run</legend>
            <label className="flex flex-col gap-1 text-[12px] text-ink-muted">
              Permission profile
              <select className={selectClass} value={options.permissionProfile} onChange={(e) => setOpt({ permissionProfile: e.target.value as PermissionProfile })} aria-describedby={`${id}-profile`}>
                {(Object.keys(PROFILE_WORDS) as PermissionProfile[]).map((p) => (
                  <option key={p} value={p} disabled={p === 'autonomous' && !choices.sandboxAvailable}>
                    {PROFILE_WORDS[p]}
                    {p === 'autonomous' && !choices.sandboxAvailable ? ' (needs the host sandbox)' : ''}
                  </option>
                ))}
              </select>
              <span id={`${id}-profile`}>{choices.sandboxAvailable ? 'Autonomous is only offered because attempts can be sandboxed.' : `Autonomous is off: ${choices.sandboxReason ?? 'the host sandbox is not available'}.`}</span>
            </label>
            <label className="flex items-start gap-2 self-end text-[13px]">
              <input type="checkbox" className={`${checkbox} mt-0.5`} checked={options.refuseUnanswered} onChange={(e) => setOpt({ refuseUnanswered: e.target.checked })} />
              <span>
                Refuse what no rule answers
                <span className="block text-[12px] text-ink-muted">Otherwise such requests go to Needs you, marked “Bench”. Refusals are counted.</span>
              </span>
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-ink-muted">
              Time limit per attempt (minutes)
              <input
                type="number"
                className={selectClass}
                min={BENCH_LIMITS.minMinutes}
                max={BENCH_LIMITS.maxMinutes}
                value={options.minutes}
                onChange={(e) => setOpt({ minutes: Math.min(BENCH_LIMITS.maxMinutes, Math.max(BENCH_LIMITS.minMinutes, Math.round(Number(e.target.value) || BENCH_LIMITS.minMinutes))) })}
              />
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-ink-muted">
              Total cost limit in US dollars (optional)
              <input
                type="number"
                className={selectClass}
                min={0}
                step="0.5"
                placeholder="No limit"
                value={options.costLimitUsd ?? ''}
                onChange={(e) => setOpt({ costLimitUsd: e.target.value && Number(e.target.value) > 0 ? Number(e.target.value) : null })}
              />
              <span>Counts reported cost only; agents that do not report cost are not limited by it.</span>
            </label>
          </fieldset>

          <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
            <legend className="mb-1 text-[13px] font-semibold">Checks run on each result</legend>
            {!choices.checks.length ? <p className="m-0 text-[12px] text-ink-muted">No run configurations yet. Without checks, attempts are scored on closeness and steering only.</p> : null}
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {choices.checks.map((c) => (
                <label key={c.id} className="flex items-center gap-2 text-[13px]">
                  <input
                    type="checkbox"
                    className={checkbox}
                    checked={options.checkIds.includes(c.id)}
                    onChange={(e) => setOpt({ checkIds: e.target.checked ? [...options.checkIds, c.id] : options.checkIds.filter((x) => x !== c.id) })}
                  />
                  {c.name}
                </label>
              ))}
            </div>
            <label className="flex items-start gap-2 text-[13px]">
              <input type="checkbox" className={`${checkbox} mt-0.5`} checked={options.keepWorktrees} onChange={(e) => setOpt({ keepWorktrees: e.target.checked })} />
              <span>
                Keep worktrees
                <span className="block text-[12px] text-ink-muted">Otherwise each attempt’s worktree is removed when the bench ends; its session stays in history, read-only.</span>
              </span>
            </label>
          </fieldset>

          <p className="m-0 rounded-[var(--radius)] border border-line bg-surface-sunken/60 px-3 py-2 text-[13px]" aria-live="polite" data-testid="bench-plan">
            {chosenTasks.length ? planSentence(n, choices.concurrencyCap, chosenTasks) : `Choose tasks to see how many sessions start. At most ${choices.concurrencyCap} run at once.`}
            {over ? <span className="block">{over}</span> : null}
          </p>
        </div>
      ) : null}
    </Modal>
  );
}

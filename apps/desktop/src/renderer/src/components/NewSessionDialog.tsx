import { Hourglass, Play } from 'lucide-react';
import { pickerQuotaText } from '@ade/session-core';
import { Badge, Button, cx, Tabs, Waiting } from '@ade/ui';
import type { AgentId, ContainmentStatus, PermissionProfile, WorkflowSummary } from '@ade/contracts';
import { useEffect, useMemo, useState } from 'react';
import type { ReasoningSettings } from '@ade/contracts';
import { REMOTE_UNSUPPORTED } from '@ade/contracts';
import { DEFAULT_SETTINGS } from '@ade/reasoning';
import { ReasoningSelect } from './session/ReasoningPicker.tsx';
import { host } from '../lib/bridge.ts';
import { agentLabel, inAgentOrder, PROFILE_LABELS, promptPreview, textPrompt } from '../lib/format.ts';
import { useAgentQuota, useNow } from '../lib/quota.ts';
import { attempt, useStore } from '../lib/store.ts';
import { Field, inputClass, Modal } from './Modal.tsx';
import { AgentOverrideFields, useAgentOverrides } from './workflows/AgentOverrides.tsx';
import { SessionLessons, useSessionLessons } from './Lessons.tsx';
import { preferredAgentId } from '../lib/default-agent.ts';
import { BULK_LIMIT, parseTaskList } from '@ade/session-core';
import { SandboxSetup } from './SandboxSetup.tsx';
import { parsePatterns } from '../lib/territory.ts';
import { inputHintText, useAgentCommands, useKnownCommands, withCommand } from '../lib/agent-commands.ts';
import { CommandBrowser, CommandInputHint, SlashMenu, useSlashMenu } from './session/CommandPicker.tsx';
// ST-12
import { LinkedRepoPicker } from './session/LinkedRepos.tsx';
import { linkBlockedReason } from '../lib/linked.ts';
import { useAgentsHere } from '../lib/agents-here.ts';

const PROFILES: { id: PermissionProfile; hint: string }[] = [
  { id: 'ask', hint: 'Ask before edits and commands.' },
  { id: 'auto-edit', hint: 'File edits are approved automatically; commands still ask.' },
  { id: 'read-only', hint: 'Edits and commands are refused automatically.' },
  { id: 'autonomous', hint: 'Nothing asks. Only for sandboxed sessions.' },
];

/** CN-12: Autonomous for a session no sandbox contains, for an agent that offers it. */
const FULL_ACCESS_HINT = 'Nothing asks. Without the sandbox the agent can change any file and run any command your account can, outside the worktree too.';

/** Remembers that the user confirmed full access without the sandbox once, so it stays the default after that. */
const FULL_ACCESS_CONFIRMED_SETTING = 'sessions.fullAccessConfirmed';

/** CN-07: shown next to the sandbox checkbox, so nobody reads more into "sandboxed" than it enforces. */
export const SANDBOX_SCOPE = 'Writes are limited to the worktree, its Git data and the agent\'s own folders. Reads and the network are not limited.';

/**
 * ST-02 composer for a new session; CO-02 shows exactly what is sent before sending. WF-02: the same dialog can
 * start a workflow instead of a single agent, with the text as the work item.
 */
export function NewSessionDialog() {
  const prefill = useStore((s) => s.newSession);
  const workspaceId = useStore((s) => s.workspaceId);
  const set = useStore((s) => s.set);
  const selectSession = useStore((s) => s.selectSession);
  const upsert = useStore((s) => s.upsertSession);
  const open = prefill !== null;
  // HI-17: a remote workspace runs its agents on that computer, where ADE has no sandbox to offer.
  const { agents: agentsHere, remoteHost, problem: agentsProblem } = useAgentsHere(open);
  const agents = useMemo(() => inAgentOrder(agentsHere), [agentsHere]);

  const usable = agents.filter((a) => a.health !== 'not-installed');
  const [agentId, setAgentId] = useState<AgentId | ''>('');
  const [prompt, setPrompt] = useState('');
  const [title, setTitle] = useState('');
  const [baseRef, setBaseRef] = useState('HEAD');
  /** PL-15: the fence Territory's forecast filled in, editable here. */
  const [fenceText, setFenceText] = useState('');
  const fence = useMemo(() => parsePatterns(fenceText), [fenceText]);
  /** The profile the user picked in this dialog; null means the default, the fullest access the session allows. */
  const [profileChoice, setProfileChoice] = useState<PermissionProfile | null>(null);
  const [fullAccessConfirmed, setFullAccessConfirmed] = useState(false);
  const [bringChanges, setBringChanges] = useState(false);
  const [containment, setContainment] = useState<ContainmentStatus | null>(null);
  const [sandboxed, setSandboxed] = useState(false);
  const [inPlaceAllowed, setInPlaceAllowed] = useState(false);
  const [inPlace, setInPlace] = useState(false);
  /** ST-12: other local repositories this session also works in. */
  const [linkedIds, setLinkedIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<'agent' | 'workflow' | 'compare' | 'tasks'>('agent');
  /** CO-15: "Many tasks": one task per line, each its own session. */
  const [tasksText, setTasksText] = useState('');
  const tasks = useMemo(() => parseTaskList(tasksText), [tasksText]);
  const [compareIds, setCompareIds] = useState<AgentId[]>([]);
  const [workflows, setWorkflows] = useState<WorkflowSummary[]>([]);
  const [workflowId, setWorkflowId] = useState('');
  const [reasoning, setReasoning] = useState<ReasoningSettings>(DEFAULT_SETTINGS);
  const workflow = workflows.find((w) => w.id === workflowId) ?? null;
  const stand = useAgentOverrides(workflow?.agents ?? [], open && mode === 'workflow');
  // ED-05: the first-prompt lessons, each switchable off for this session.
  const sessionLessons = useSessionLessons(workspaceId, open);
  const lessonIds = sessionLessons.lessons.length ? { lessonIds: sessionLessons.ids } : {};

  useEffect(() => {
    if (!open) return;
    const item = prefill?.workItem;
    setPrompt(prefill?.prompt ?? (item ? `${item.title}\n\n${item.description}`.trim() : ''));
    setTitle((prefill?.title ?? item?.title ?? '').slice(0, 200));
    setBaseRef(prefill?.baseRef ?? 'HEAD');
    setFenceText(prefill?.fence?.join(', ') ?? '');
    setCompareIds([]);
    setTasksText('');
    setProfileChoice(prefill?.profile ?? null);
    setFullAccessConfirmed(false);
    void attempt(() => host.call('settings.get', { key: FULL_ACCESS_CONFIRMED_SETTING })).then((r) => setFullAccessConfirmed(r?.value === true));
    setBringChanges(false);
    setInPlace(false);
    setLinkedIds([]);
    setReasoning(DEFAULT_SETTINGS);
    setMode(prefill?.continueFrom ? 'agent' : prefill?.compare ? 'compare' : (prefill?.mode ?? 'agent'));
    if (prefill?.continueFrom) setAgentId(prefill.continueFrom.agentId);
    else if (prefill?.agentId) setAgentId(prefill.agentId);
    void attempt(() => host.call('containment.status', {})).then((s) => {
      setContainment(s ?? null);
      setSandboxed(!!s?.defaultOn);
    });
    void attempt(() => host.call('settings.get', { key: 'sessions.runInPlace' })).then((r) => setInPlaceAllowed(r?.value === true));
  }, [open, prefill]);

  // Runnable workflows: repository files first, then templates; ones whose trigger matches the context first.
  useEffect(() => {
    if (!open || !workspaceId) return;
    void attempt(() => host.call('workflows.list', { workspaceId })).then((l) => {
      const want = prefill?.handOff?.checkOutput
        ? ['failed-check', 'terminal-command']
        : prefill?.workItem
          ? ['work-item']
          : ['manual'];
      const valid = (l ?? []).filter((w) => !w.problems.some((p) => p.level === 'error'));
      valid.sort((a, b) => Number(want.includes(b.trigger)) - Number(want.includes(a.trigger)));
      setWorkflows(valid);
      setWorkflowId((cur) => (valid.some((w) => w.id === cur) ? cur : (valid[0]?.id ?? '')));
    });
  }, [open, workspaceId, prefill]);

  // Pick a ready agent when the list arrives; never reset the typed fields (the list refreshes in the background).
  useEffect(() => {
    // An empty list is one not known yet (a remote machine being asked): the choice is kept for when it arrives.
    if (!open || !agents.length) return;
    // Claude Code when it is ready (lib/default-agent.ts).
    const fallback = preferredAgentId(agents.filter((a) => a.health === 'ready'));
    setAgentId((current) => (current && agents.some((a) => a.id === current && a.health === 'ready') ? current : fallback));
  }, [open, agents]);

  const agent = agents.find((a) => a.id === agentId);
  const sandboxLabel = containment?.kind === 'wsl' ? `Run inside WSL${containment.distro ? ` (${containment.distro})` : ''}` : 'Run in the sandbox';
  const chosenAgents: AgentId[] = mode === 'compare' ? compareIds : agentId ? [agentId] : [];
  const agentMissingInSandbox = !!containment?.available && chosenAgents.some((id) => !containment.agents.includes(id));
  const sandboxBlocked = !!remoteHost || !containment?.available || agentMissingInSandbox;
  const sandboxOn = sandboxed && !sandboxBlocked;
  const sandboxHint = remoteHost
    ? `${REMOTE_UNSUPPORTED}: the session runs on ${remoteHost}, not sandboxed.`
    : !containment
    ? 'Checking the sandbox…'
    : !containment.available
      ? (containment.reason ?? 'Not available on this machine.')
      : agentMissingInSandbox
        ? `${mode === 'compare' ? 'An agent you chose' : (agent?.label ?? 'This agent')} is not installed inside ${containment.distro ?? 'the sandbox'}.`
        : SANDBOX_SCOPE;
  // CN-12: without the sandbox, Autonomous is full access, offered for an agent that allows it and only after a
  // confirmation. Compare keeps needing the sandbox.
  const fullAccessOffered = mode === 'agent' && !sandboxOn && !!agent?.fullAccessWithoutSandbox;
  // Starting and continuing default to Autonomous: in the sandbox straight away, and without it (CN-12 full access)
  // once the user has confirmed full access one time. Elsewhere the default is Ask.
  const fullAccessDefault = fullAccessOffered && fullAccessConfirmed;
  const profile: PermissionProfile = profileChoice ?? (sandboxOn || fullAccessDefault ? 'autonomous' : 'ask');
  const setProfile = (p: PermissionProfile) => setProfileChoice(p);
  const fullAccess = profile === 'autonomous' && !sandboxOn;
  const profileHint =
    fullAccess && fullAccessOffered
      ? FULL_ACCESS_HINT
      : profile === 'ask' && fullAccessOffered && !fullAccessConfirmed
        ? `${PROFILES[0]!.hint} Pick Full access and confirm it once to make it the default.`
        : PROFILES.find((p) => p.id === profile)?.hint;
  const confirmFullAccess = (on: boolean) => {
    setFullAccessConfirmed(on);
    void attempt(() => host.call('settings.set', { key: FULL_ACCESS_CONFIRMED_SETTING, value: on }));
  };

  const recheckSandbox = async () => {
    const s = await attempt(() => host.call('containment.status', { refresh: true }));
    if (s) {
      setContainment(s);
      if (s.available && s.defaultOn) setSandboxed(true);
    }
  };
  const startDisabledReason = !workspaceId
    ? 'Open a repository first.'
    : !agent
      ? 'Choose an agent.'
      : agent.health !== 'ready'
        ? (agent.reason ?? `${agent.label} needs you to sign in through its own terminal UI.`)
        : !prompt.trim()
          ? 'Write what the agent should do.'
          : fullAccess && !fullAccessOffered
            ? 'Autonomous needs a sandboxed session.'
            : fullAccess && !fullAccessConfirmed
              ? 'Confirm full access without the sandbox first.'
              : mode === 'agent' && fence.error
                ? `Fix the fence: ${fence.error}`
                : null;

  const compareDisabledReason = !workspaceId
    ? 'Open a repository first.'
    : compareIds.length < 2
      ? 'Choose two or three agents.'
      : !prompt.trim()
        ? 'Write what the agents should do.'
        : profile === 'autonomous' && !sandboxOn
          ? 'Autonomous needs a sandboxed session.'
          : null;

  const startCompare = async () => {
    if (compareDisabledReason || !workspaceId) return;
    setBusy(true);
    const created = await attempt(() =>
      host.call('sessions.compare', {
        workspaceId,
        agentIds: compareIds,
        prompt: content,
        permissionProfile: profile,
        bringChanges,
        hostSandbox: sandboxOn,
        ...(title.trim() ? { title: title.trim() } : {}),
        ...(baseRef.trim() && baseRef.trim() !== 'HEAD' ? { baseRef: baseRef.trim() } : {}),
        ...lessonIds,
      }),
    );
    setBusy(false);
    if (created?.length) {
      for (const s of created) upsert(s);
      selectSession(created[0]!.id);
      set({ newSession: null, tab: 'sessions', compareGroup: created[0]!.compareGroup });
    }
  };

  const runDisabledReason = !workspaceId
    ? 'Open a repository first.'
    : !workflow
      ? 'Choose a workflow.'
      : stand.blocked
        ? 'No ready agent can stand in for an agent this workflow names.'
        : null;

  const startRun = async () => {
    if (runDisabledReason || !workflow || !workspaceId) return;
    setBusy(true);
    const item = prefill?.workItem;
    const workItem: Record<string, string> = {};
    if (title.trim()) workItem.title = title.trim();
    if (prompt.trim()) workItem.description = prompt.trim();
    if (item?.ref) workItem.ref = item.ref;
    if (item?.url) workItem.url = item.url;
    const run = await attempt(() =>
      host.call('workflows.start', {
        workspaceId,
        workflowId: workflow.id,
        workItem,
        agentOverrides: stand.overrides,
        ...(prefill?.handOff ? { handOff: prefill.handOff } : {}),
      }),
    );
    setBusy(false);
    if (run) set({ newSession: null, tab: 'workflows', focusRunId: run.id });
  };

  const content = useMemo(() => textPrompt(prompt, prefill?.attachments ?? []), [prompt, prefill]);

  // ST-04: the first prompt can start with one of the agent's slash commands. A session has not started yet, so the
  // list is the one this agent sent last time, and says so.
  const commandAgent = mode === 'agent' && agentId ? agentId : null;
  const offered = useAgentCommands(commandAgent);
  const usedCommand = useKnownCommands((k) => k.used);
  const pickCommand = (command: { name: string }) => {
    const value = withCommand(prompt, command);
    setPrompt(value);
    if (commandAgent) usedCommand(commandAgent, command.name);
    requestAnimationFrame(() => {
      const box = document.getElementById('ns-prompt');
      if (box instanceof HTMLTextAreaElement) {
        box.focus();
        box.setSelectionRange(value.length, value.length);
      }
    });
  };
  const menu = useSlashMenu({ commands: offered.commands, recent: offered.recent, text: prompt, onPick: pickCommand });
  const commandAgentName = commandAgent ? agentLabel(commandAgent) : '';

  const linkBlocked = linkBlockedReason({ mode, inPlace, remote: !!remoteHost, fenced: mode === 'agent' && fence.globs.length > 0, continued: !!prefill?.continueFrom });

  const start = async () => {
    if (startDisabledReason || !agentId || !workspaceId) return;
    setBusy(true);
    const session = await attempt(() =>
      host.call('sessions.create', {
        workspaceId,
        agentId,
        prompt: content,
        permissionProfile: profile,
        bringChanges: inPlace ? false : bringChanges,
        hostSandbox: sandboxOn,
        ...(fullAccess ? { fullAccess: true } : {}),
        ...(inPlace && !remoteHost ? { inPlace: true } : {}),
        ...(title.trim() ? { title: title.trim() } : {}),
        ...(!inPlace && baseRef.trim() && baseRef.trim() !== 'HEAD' ? { baseRef: baseRef.trim() } : {}),
        ...(prefill?.workItem ? { workItemRef: prefill.workItem.ref } : {}),
        ...(prefill?.skills?.length ? { skills: prefill.skills } : {}),
        ...(prefill?.reviewOf ? { reviewOf: prefill.reviewOf } : {}),
        ...(reasoning.method !== 'io' ? { reasoning } : {}),
        ...(prefill?.continueFrom ? { continueFrom: prefill.continueFrom.sessionId } : {}),
        ...(mode === 'agent' && fence.globs.length ? { fence: fence.globs } : {}),
        ...(linkedIds.length && !linkBlocked ? { linkedWorkspaceIds: linkedIds } : {}),
        ...lessonIds,
      }),
    );
    setBusy(false);
    if (session) {
      upsert(session);
      selectSession(session.id);
      set({ newSession: null, tab: 'sessions' });
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && set({ newSession: null })}
      onEscapeKeyDown={(e) => {
        // Escape in the prompt closes the command menu first, not the dialog.
        if (menu.open && e.target instanceof HTMLElement && e.target.id === 'ns-prompt') e.preventDefault();
      }}
      title={prefill?.continueFrom ? 'Continue from the CLI' : 'New session'}
      description={
        prefill?.continueFrom
          ? `Continues “${prefill.continueFrom.title ?? 'Untitled conversation'}” from ${agents.find((a) => a.id === prefill.continueFrom!.agentId)?.label ?? 'the agent'}’s CLI in a new worktree. The conversation is loaded first, then your message is sent.`
          : mode === 'agent'
          ? 'One conversation with one agent, in its own worktree and branch.'
          : mode === 'compare'
            ? 'The same prompt to two or three agents, each in its own worktree, compared side by side.'
            : mode === 'tasks'
            ? 'Paste a list: each line starts its own session, in its own worktree and branch. You review everything before anything starts.'
            : 'A workflow chains agent sessions with checks and gates. Nothing lands until you approve a gate.'
      }
      wide
      footer={
        mode === 'tasks' ? (
          <>
            <span className="mr-auto self-center text-ink-muted">
              {tasks.length === 0 ? 'Write one task per line.' : tasks.length > BULK_LIMIT ? `At most ${BULK_LIMIT} tasks at once.` : 'Next: agent or workflow, prompt template and a preview.'}
            </span>
            <Button onClick={() => set({ newSession: null })}>Cancel</Button>
            <Button icon={<Play className="size-4" aria-hidden="true" />} variant="primary" disabled={tasks.length === 0} onClick={() => set({ newSession: null, bulkStart: { tasks } })}>
              Continue with {tasks.length} {tasks.length === 1 ? 'task' : 'tasks'}…
            </Button>
          </>
        ) : mode === 'compare' ? (
          <>
            {compareDisabledReason ? <span className="mr-auto self-center text-ink-muted">{compareDisabledReason}</span> : null}
            <Button onClick={() => set({ newSession: null })}>Cancel</Button>
            <Button busy={busy} icon={<Play className="size-4" aria-hidden="true" />} variant="primary" disabled={!!compareDisabledReason || busy} onClick={() => void startCompare()}>
              {busy ? 'Starting…' : `Start ${compareIds.length || ''} sessions`.replace('  ', ' ')}
            </Button>
          </>
        ) : mode === 'workflow' ? (
          <>
            {runDisabledReason ? (
              <span className="mr-auto self-center text-ink-muted">{runDisabledReason}</span>
            ) : null}
            <Button onClick={() => set({ newSession: null })}>Cancel</Button>
            <Button busy={busy} icon={<Play className="size-4" aria-hidden="true" />} variant="primary" disabled={!!runDisabledReason || busy} onClick={() => void startRun()}>
              {busy ? 'Starting…' : 'Start run'}
            </Button>
          </>
        ) : (
          <>
            {startDisabledReason ? (
              <span className="mr-auto self-center text-ink-muted">{startDisabledReason}</span>
            ) : null}
            <Button onClick={() => set({ newSession: null })}>Cancel</Button>
            <Button busy={busy} icon={<Play className="size-4" aria-hidden="true" />} variant="primary" disabled={!!startDisabledReason || busy} onClick={() => void start()}>
              {busy ? 'Starting…' : 'Start session'}
            </Button>
          </>
        )
      }
    >
      <div className={cx('mb-4', prefill?.continueFrom && 'hidden')}>
        <Tabs
          label="Start with"
          value={mode}
          onChange={setMode}
          items={[
            { value: 'agent', label: 'One agent' },
            { value: 'compare', label: 'Compare agents' },
            { value: 'workflow', label: 'A workflow' },
            { value: 'tasks', label: 'Many tasks' },
          ]}
        />
      </div>
      {mode === 'tasks' ? (
        <Field label="Tasks, one per line" htmlFor="ns-tasks" hint={`${tasks.length} ${tasks.length === 1 ? 'line' : 'lines'} · blank lines are ignored. Each line becomes its own session with a branch named from the line.`}>
          <textarea id="ns-tasks" rows={9} value={tasksText} onChange={(e) => setTasksText(e.target.value)} className={cx(inputClass, 'py-2.5 font-mono')} autoFocus />
        </Field>
      ) : (
      // Two balanced columns: the prompt grows to the height of the settings beside it, so no space is left empty.
      <div className="grid gap-4 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex min-w-0 flex-col gap-4">
          <Field
            className="flex-1"
            label={
              prefill?.continueFrom
                ? 'What should the agent do next?'
                : mode === 'agent'
                ? 'What should the agent do?'
                : mode === 'compare'
                  ? 'What should the agents do?'
                  : 'What is the work? (fills {{workItem.description}})'
            }
            htmlFor="ns-prompt"
          >
            <div className="relative flex flex-1 flex-col">
              <textarea
                id="ns-prompt"
                rows={5}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => void menu.keyDown(e)}
                {...menu.inputProps}
                aria-describedby={inputHintText(prompt, offered.commands) ? 'ns-command-hint' : undefined}
                placeholder={commandAgent && offered.commands.length ? 'Describe the work, or type / for a command.' : undefined}
                className={cx(inputClass, 'min-h-32 flex-1 resize-none py-2.5')}
                autoFocus
              />
              {commandAgent ? <SlashMenu menu={menu} agent={commandAgentName} /> : null}
            </div>
            {commandAgent ? (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <CommandBrowser commands={offered.commands} recent={offered.recent} source={offered.source} agent={commandAgentName} onInsert={pickCommand} />
                <CommandInputHint id="ns-command-hint" text={prompt} commands={offered.commands} />
              </div>
            ) : null}
          </Field>
          <div className={cx('grid gap-4', mode !== 'workflow' && 'sm:grid-cols-2')}>
            <Field
              label={mode === 'workflow' ? 'Title (fills {{workItem.title}})' : 'Title (optional)'}
              htmlFor="ns-title"
              hint={mode === 'agent' ? 'Also names the branch.' : undefined}
            >
              <input
                id="ns-title"
                value={title}
                // The host takes at most 200 characters (CreateSessionInput.title); longer was refused on Start.
                maxLength={200}
                onChange={(e) => setTitle(e.target.value)}
                className={inputClass}
              />
            </Field>
            {mode !== 'workflow' ? (
              <Field label="Base branch or commit" htmlFor="ns-base">
                <input
                  id="ns-base"
                  value={inPlace ? 'Your checkout' : baseRef}
                  maxLength={200}
                  spellCheck={false}
                  disabled={inPlace}
                  onChange={(e) => setBaseRef(e.target.value)}
                  className={cx(inputClass, 'font-mono')}
                />
              </Field>
            ) : null}
          </div>
          {mode === 'agent' && prefill?.fence ? (
            <Field label="Fence (CN-10)" htmlFor="ns-fence" hint={fence.error ?? 'The paths this session may change, separated by commas. A fence does not stop an agent. ADE reports what crosses it.'}>
              <input id="ns-fence" value={fenceText} onChange={(e) => setFenceText(e.target.value)} spellCheck={false} aria-invalid={!!fence.error || undefined} className={cx(inputClass, 'font-mono')} />
            </Field>
          ) : null}
          {mode !== 'workflow' ? <SessionLessons state={sessionLessons} /> : null}
          {mode === 'agent' ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-[12px] font-semibold text-ink-muted">How the first prompt is generated</span>
              <ReasoningSelect id="ns-reasoning" value={reasoning} onChange={setReasoning} agent={agents.find((a) => a.id === agentId)?.label ?? 'the agent'} />
              {reasoning.method !== 'io' ? (
                <span className="text-[12px] text-ink-muted">ADE reasons once the worktree is ready, then sends the prompt with the chosen approach. Follow-ups use the same method until you change it.</span>
              ) : null}
            </div>
          ) : null}
          {mode === 'workflow' && prefill?.handOff?.checkOutput ? (
            <div className="flex flex-col gap-1.5 rounded-[var(--radius)] border border-dashed border-line p-3">
              <span className="text-[12px] font-semibold text-ink-muted">
                Passed to the first step as {'{{checkOutput}}'}
              </span>
              <pre className="m-0 max-h-40 overflow-auto font-mono text-[12px] whitespace-pre-wrap">
                {prefill.handOff.checkOutput}
              </pre>
            </div>
          ) : null}
          {mode === 'agent' && prefill?.skills?.length ? (
            <p className="m-0 text-ink-muted">
              Skills loaded for this session only: {prefill.skills.join(', ')}
            </p>
          ) : null}
          {mode === 'agent' && (prefill?.workItem || prefill?.attachments?.length) ? (
            <div className="flex flex-col gap-1.5 rounded-[var(--radius)] border border-dashed border-line p-3">
              <span className="text-[12px] font-semibold text-ink-muted">What is sent</span>
              <p className="m-0 whitespace-pre-wrap">{promptPreview(content)}</p>
            </div>
          ) : null}
        </div>
        {mode === 'workflow' ? (
          <div className="flex flex-col gap-4">
            <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
              <legend className="mb-1.5 text-[12px] font-semibold text-ink-muted">Workflow</legend>
              {workflows.length === 0 ? <span className="text-ink-muted">No runnable workflows.</span> : null}
              {workflows.map((w) => (
                <label
                  key={w.id}
                  className={cx(
                    'flex min-h-11 items-center gap-2 rounded-[var(--radius)] border px-3 py-1.5',
                    workflowId === w.id ? 'border-accent bg-accent-tint' : 'border-line',
                  )}
                >
                  <input
                    type="radio"
                    name="ns-workflow"
                    value={w.id}
                    checked={workflowId === w.id}
                    onChange={() => setWorkflowId(w.id)}
                    className="accent-[var(--accent)]"
                  />
                  <span className="flex flex-1 flex-col">
                    <span>{w.name}</span>
                    <span className="text-[12px] text-ink-muted">
                      {w.source === 'template' ? 'Template' : 'This repository'} · {w.nodes.length} steps
                    </span>
                  </span>
                </label>
              ))}
            </fieldset>
            <AgentOverrideFields state={stand} />
          </div>
        ) : (
          <div className="flex min-w-0 flex-col gap-4">
            <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
              <legend className="mb-1.5 text-[12px] font-semibold text-ink-muted">{mode === 'compare' ? 'Agents (two or three)' : 'Agent'}</legend>
              {agentsProblem ? <p className="m-0 text-[12px] text-ink-muted">{agentsProblem}</p> : agents.length === 0 ? <Waiting>{remoteHost ? `Checking the agents on ${remoteHost}…` : 'Checking agents…'}</Waiting> : null}
              {agents.map((a) => (
                <label
                  key={a.id}
                  className={cx(
                    'flex min-h-10 items-center gap-2 rounded-[var(--radius)] border px-3',
                    (mode === 'compare' ? compareIds.includes(a.id) : agentId === a.id) ? 'border-accent bg-accent-tint' : 'border-line',
                    a.health === 'not-installed' && 'opacity-60',
                  )}
                >
                  {mode === 'compare' ? (
                    <input
                      type="checkbox"
                      value={a.id}
                      checked={compareIds.includes(a.id)}
                      disabled={a.health !== 'ready' || (!compareIds.includes(a.id) && compareIds.length >= 3)}
                      onChange={(e) => setCompareIds((ids) => (e.target.checked ? [...ids, a.id] : ids.filter((x) => x !== a.id)))}
                      className="size-4 accent-[var(--accent)]"
                    />
                  ) : (
                    <input
                      type="radio"
                      name="ns-agent"
                      value={a.id}
                      checked={agentId === a.id}
                      disabled={a.health === 'not-installed' || (!!prefill?.continueFrom && a.id !== prefill.continueFrom.agentId)}
                      onChange={() => setAgentId(a.id)}
                      className="accent-[var(--accent)]"
                    />
                  )}
                  <span className="flex-1">{a.label}</span>
                  <Badge
                    tone={
                      a.health === 'ready' ? 'ok' : a.health === 'needs-sign-in' ? 'attention' : 'neutral'
                    }
                  >
                    {a.health === 'ready'
                      ? 'Ready'
                      : a.health === 'needs-sign-in'
                        ? 'Needs sign-in'
                        : 'Not installed'}
                  </Badge>
                </label>
              ))}
              {usable.length === 0 && agents.length ? (
                <span className="text-[12px] text-ink-muted">{remoteHost ? `Install an agent on ${remoteHost}, then open this window again.` : 'Install an agent from first-run setup.'}</span>
              ) : null}
              {mode !== 'compare' && agentId ? <AgentQuotaLine agentId={agentId} /> : null}
            </fieldset>
            <div className="flex flex-col gap-1">
              <label className={cx('flex min-h-11 items-center gap-2', sandboxBlocked && 'opacity-60')}>
                <input
                  type="checkbox"
                  checked={sandboxOn}
                  disabled={sandboxBlocked}
                  onChange={(e) => setSandboxed(e.target.checked)}
                  className="size-5 accent-[var(--accent)]"
                />
                {sandboxLabel}
              </label>
              <span className="text-[12px] text-ink-muted">{sandboxHint}</span>
              {containment && sandboxBlocked && !remoteHost ? (
                <SandboxSetup
                  status={containment}
                  agent={{ id: agent?.id ?? null, label: agent?.label ?? 'the agent', missing: agentMissingInSandbox }}
                  onRecheck={recheckSandbox}
                />
              ) : null}
            </div>
            <Field
              label="Permission profile"
              htmlFor="ns-profile"
              hint={profileHint}
            >
              <select
                id="ns-profile"
                value={profile}
                onChange={(e) => setProfile(e.target.value as PermissionProfile)}
                className={inputClass}
              >
                {PROFILES.map((p) => (
                  <option key={p.id} value={p.id} disabled={p.id === 'autonomous' && !sandboxOn && !fullAccessOffered}>
                    {p.id !== 'autonomous' || sandboxOn ? PROFILE_LABELS[p.id] : fullAccessOffered ? 'Full access, without the sandbox' : `${PROFILE_LABELS[p.id]} (needs a sandbox)`}
                  </option>
                ))}
              </select>
            </Field>
            {fullAccess && fullAccessOffered ? (
              <label className="flex items-start gap-2 rounded-[var(--radius)] border border-accent bg-accent-tint p-2.5 text-[12px]">
                <input
                  type="checkbox"
                  checked={fullAccessConfirmed}
                  onChange={(e) => confirmFullAccess(e.target.checked)}
                  className="mt-0.5 size-4 shrink-0 accent-[var(--accent)]"
                />
                <span>
                  I understand that {agent?.label ?? 'the agent'} runs without the sandbox and nothing asks me first. The header shows the
                  session's real sandbox state, and every step stays in its history.
                </span>
              </label>
            ) : null}
            <label className={cx('flex min-h-11 items-center gap-2', inPlace && 'opacity-60')}>
              <input
                type="checkbox"
                checked={bringChanges && !inPlace}
                disabled={inPlace}
                onChange={(e) => setBringChanges(e.target.checked)}
                className="size-5 accent-[var(--accent)]"
              />
              Bring my uncommitted changes
            </label>
            {inPlaceAllowed && !remoteHost && mode === 'agent' ? (
              <div className="flex flex-col gap-1">
                <label className="flex min-h-11 items-center gap-2">
                  <input
                    type="checkbox"
                    checked={inPlace}
                    onChange={(e) => setInPlace(e.target.checked)}
                    className="size-5 accent-[var(--accent)]"
                  />
                  Work in my checkout
                </label>
                <span className="text-[12px] text-ink-muted">
                  No worktree. ADE takes a snapshot first, and Discard puts every file back. One session at a time.
                </span>
              </div>
            ) : null}
            {mode === 'agent' ? <LinkedRepoPicker workspaceId={workspaceId} value={linkedIds} onChange={setLinkedIds} blocked={linkBlocked} /> : null}
          </div>
        )}
      </div>
      )}
    </Modal>
  );
}

/**
 * SR-11: under the agent picker, a usage limit the agent reported recently. Start stays enabled: another model, or
 * the reset, may already allow work.
 */
export function AgentQuotaLine({ agentId }: { agentId: AgentId }) {
  const quota = useAgentQuota(agentId);
  const now = useNow();
  if (!quota) return null;
  return (
    <span className="flex items-center gap-1.5 text-[12px] text-attention" role="status">
      <Hourglass className="size-3.5 shrink-0" aria-hidden="true" />
      {pickerQuotaText(agentLabel(agentId), quota, now)}
    </span>
  );
}

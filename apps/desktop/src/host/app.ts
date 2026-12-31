import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { ADE_CLIENT_INFO, createRuntimes, type AdapterLocator, type Command } from '@ade/acp-client';
import { ATTENTION_WINDOW_SETTING, readAttentionWindow } from '@ade/contracts'; // AP-17
import { AttentionWindows } from './attention-service.ts'; // AP-17
import { GITHUB_CHECK_SETTING, gitHubOpenUrl, KEEP_COMMAND_OUTPUT_SETTING, NOTIFICATIONS_MUTED_SETTING, parseSetting, readSetting, REASONING_AGENTS_SETTING, RpcError, type Handlers, type HostApi, type Session } from '@ade/contracts';
import { STAY_AWAKE_SETTING, StayAwakeSettings } from '@ade/contracts'; // PL-16
import { FolderService } from './folders.ts';
import { EventBus } from './bus.ts';
import { openStore } from './db.ts';
import { Repositories } from './repositories.ts';
import { ReviewService } from './review-service.ts';
import { hasLinks, LinkedRepos } from './linked-repos.ts'; // ST-12
import { sweepTrash } from './trash.ts';
import { TraceService } from './trace.ts';
import { LandedBlameService } from './landed-blame.ts';
import { SensitiveService } from './sensitive.ts';
import { RepeatsService } from './repeats.ts'; // RV-23
import { AgentInstaller } from './agent-install.ts';
import { AgentService, detectRunConfigs, FileService, WorkspaceService } from './services.ts';
import { isIsolatedCopy, SessionService, type HostPaths } from './session-service.ts';
import { GitTrust } from './git-trust.ts'; // CN-13
import { sessionName } from './session-names.ts';
import { readWorkspaceConfig } from './workspace-config.ts';
import type { McpServerSpec } from '@ade/acp-client';
import { listWorkflows } from './workflows.ts';
import { ConnectionStatusService } from './connection-status.ts';
import { CredentialCache, GitHubCliProvider, runFile, ShortcutMcpProvider, type Runner } from './connectors.ts';
import { ChecksService } from './checks.ts';
import { BranchService } from './branches.ts';
import { PULL_REQUESTS_KEY, PullRequestService, type PullRequestRecord } from './pull-requests.ts';
import { PullRequestBoard } from './pull-request-board.ts';
import { PlanLinkRepo } from './plan-store.ts';
import { McpShortcutActions, type ShortcutActions } from './shortcut-actions.ts';
import { WorkItemSync } from './work-item-sync.ts';
import { findOnPath } from '@ade/acp-client';
import { McpManager } from './mcp-manager.ts';
import { commitDetail, commitDiff, gitGraph } from './git-graph.ts';
import { ReviewAssistant } from './review-assistant.ts';
import { ReasoningService } from './reasoning-service.ts';
import { AsideService } from './aside-service.ts'; // SR-12
import { TelegramNotifier, terminalAlertText, type FetchLike } from './telegram.ts';
import { LoopWatch } from './loop-watch.ts';
import { askOnce } from './one-shot.ts';
import { ScratchService } from './scratch.ts';
import { instructionStatus } from './instruction-files.ts';
import { LessonService } from './lessons.ts';
import { exportAudit, searchSessions } from './history-search.ts';
import { sessionDigest } from './digest.ts'; // HI-21
import { LspService } from './lsp.ts';
import { PreviewMcp, type PreviewDriver } from './preview-mcp.ts';
// CO-16
import { CrosstalkService } from './crosstalk.ts';
import { CROSSTALK_SERVER, CROSSTALK_SETTING } from '@ade/contracts';
import { readFileSync, rmSync } from 'node:fs';
import { relative as relPath } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { ComposerState, LoopSettings, PromptBoxes, ReceiptSettings, redactCommand, TerminalLayout, type ConnectorSecret } from '@ade/contracts';
import { changedFiles, diffPatch, git, ignoredPaths } from '@ade/git';
import { RECEIPT_EVENTS, ReceiptService } from './receipts.ts';
import { ReviewRequestWatch } from './review-requests.ts';
import { REVIEW_SESSIONS_KEY, ReviewStart } from './review-start.ts'; // AP-14
import { readTail, ShellHistory, type ShellHistoryDeps } from './shell-history.ts';
import { WorkItemService } from './work-items.ts';
import { commandResolver } from './executors.ts';
import { WorkflowService } from './workflow-service.ts';
import { SkillService } from './skills.ts';
import { ContainmentService, type Exec } from './containment.ts';
import { rulesKey } from './workspace-rules.ts';
import { RULE_HISTORY_EVENTS, RuleAdviceService } from './rule-advice.ts';
import { homedir } from 'node:os';
import { IntegrateService } from './integrate.ts';
import { BaselineService } from './baseline.ts';
import { TurnSearchService } from './turn-search.ts';
import { StaleReadsService } from './stale-reads.ts';
import { localOwner, SharingService } from './sharing.ts';
import { loadWorkflowSource } from './workflows.ts';
import { FENCE_EVENTS, FenceService } from './fences.ts';
import { onCurrentBase } from './moved-base.ts';
import { restorePaths, snapshot, revParse, treeSizes } from '@ade/git';
import { ScorecardService } from './scorecard.ts';
import { CatchUpService } from './catch-up.ts';
import { readCliTranscript } from './claude-transcript.ts';
import { outputReadable, readTaskOutput } from './claude-background.ts';
import { BackgroundWatcher } from './background-watch.ts';
import { ContextWatch } from './context-watch.ts';
import { AGENT_LABELS, ContextSettings, QuotaSettings, type AgentId } from '@ade/contracts';
import { UsageService } from './usage.ts';
import { CliLimitsService, RealCliLimitsReader, type CliLimitsReader } from './cli-limits.ts';
// PL-12
import { DriftService } from './drift.ts';
import { ReviewBudgetService } from './review-budget.ts'; // PL-21
import { QuotaWatch, type QuotaClock } from './quota-watch.ts';
import { backgroundCounts, givenTitle, isTerminal, maybeTitle, deriveBackground, DRIFT_WORDS, subagentCounts } from '@ade/session-core';
import { PlanService } from './plans.ts';
import { WorktreesService } from './worktrees.ts';
import { WarmWorktrees } from './warm-worktrees.ts'; // CN-14
import { BulkStartService } from './bulk-start.ts';
// RV-22
import { LandingsService } from './landings.ts';
import { TrialService } from './trial.ts'; // RV-26
import { GitOpsService } from './git-ops.ts'; // HI-18
import { TerritoryService } from './territory.ts';
import { BenchService } from './bench.ts';
import { LoopRunService } from './loop-run.ts'; // PL-22
import { createProbe, type SystemProbe } from './system-probe.ts';
import { killTree } from '@ade/acp-client';
import { recentStream } from './observe-stream.ts';
import { AcceptanceService } from './acceptance.ts'; // RV-24
import { CoverageService } from './coverage.ts'; // RV-25
import { TourService } from './tour.ts'; // RV-27
import { RemoteService } from './remote.ts'; // HI-17
import { GitHubGraph } from './github-graph.ts'; // CO-17
import { SentinelService } from './sentinel/service.ts'; // CO-17
import { checkFromTerminal, continueFromTerminal } from './terminal-handover.ts'; // SM-23
import type { ShortcutReader } from './sentinel/shortcut-source.ts'; // CO-17
import { Conversations } from './conversations.ts'; // WA-01
import { seenAlready } from './seen-already.ts';
import { NoticeStore } from './notices.ts'; // AP-15
import { remoteAdapterFile, type AdapterFile } from './remote-agents.ts';
import type { UserPath } from '@ade/acp-client';
import { placeIn, realPath, worktreePaths } from './cli-list.ts'; // SR-10
import { remoteFor, type SshProgram, type TransportFactory } from '@ade/remote';
import { REMOTE_UNSUPPORTED } from '@ade/contracts';

export interface HostConfig {
  userData: string;
  /** Node command for running JS adapters (Electron binary with ELECTRON_RUN_AS_NODE in the app). */
  node: Command;
  nodeEnv: Record<string, string>;
  /** PL-22: shorter waits for tests. */
  loopRuns?: { retryDelayMs?: number; minuteMs?: number };
  /** Windows: `resources/hide-windows.cjs`, loaded in front of every adapter `node` runs, so no console window opens. */
  hideWindowsEntry?: string;
  /** Path of the fake agent entry; when set, the `fake` agent is offered (tests and development only). */
  fakeAgentEntry?: string;
  /** Resolves adapter entry points; defaults to Node resolution from this file. */
  adapterEntry?: AdapterLocator['adapterEntry'];
  databasePath?: string;
  /** Home folder for the agents' user skills folders (SK-05); tests point it at a temporary folder. */
  homeDir?: string;
  /** SM-11: overrides where the shells' saved history is read from (tests only, so they never read the user's own). */
  shellHistory?: Partial<ShellHistoryDeps>;
  /** RV-12: overrides the GitHub CLI and how it is run (tests only). */
  github?: { gh: string | null; run: Runner };
  /** AP-07: poll GitHub for pull requests waiting on the user's review. The app turns it on; tests leave it off. */
  reviewRequests?: boolean;
  /** HI-08: drives the preview window (main implements it); without one, agents get no preview tools. */
  previewDriver?: PreviewDriver;
  /** CR-08: the runner MCP server's entry; when set, sessions get the `ade-runner` tools. */
  runnerMcpEntry?: string;
  /** CO-05, CO-08, CO-09: replaces the Shortcut MCP actions (tests only). */
  shortcut?: ShortcutActions & Partial<ShortcutReader>;
  /** CO-17: watch the Sentinel's items once a minute from start-up. The app turns it on; tests poll by hand. */
  sentinel?: boolean;
  /** CN-07: overrides the platform and process runner the sandbox probe uses (tests only). */
  sandbox?: { platform?: NodeJS.Platform; exec?: Exec };
  /** SR-11: the clock and timers armed resumes use (tests only). */
  quotaClock?: QuotaClock;
  /**
   * SR-11: real agent ids the fake agent stands in for, so a hand-off to "another agent" can be tested without a
   * real agent or network. Only with `fakeAgentEntry` (tests and development builds).
   */
  fakeStandIns?: AgentId[];
  /** CN-11: what the system says about processes and ports; tests and end-to-end runs pass a fake. */
  systemProbe?: SystemProbe;
  /** CN-14: how often ADE looks whether a warm worktree is missing (tests only; default 30 s). */
  warmTickMs?: number;
  /** ST-09: how each CLI is asked for its plan limits; end-to-end runs pass answers from a file, never the real CLIs. */
  cliLimits?: CliLimitsReader;
  /**
   * HI-17 tests only: how a remote host is reached instead of `ssh` (ADE's helper run directly with a local Node, so
   * this machine stands in for the remote one).
   */
  remoteTransport?: (host: string) => TransportFactory;
  /** ST-01: extends this process's PATH with the folders the user's CLIs are in; tests leave the PATH alone. */
  userPath?: Pick<UserPath, 'ready'>;
  /** Where the build put the adapters made into one file for remote machines and WSL (HI-17, CN-07). */
  remoteAdaptersDir?: string;
  /** Tests only: the adapter files ADE puts on a remote machine (HI-17). */
  remoteAdapter?: AdapterFile;
  /** Tests only: how long a host no workspace uses stays connected after Test or Browse (hunt 7). */
  remoteUnusedIdleMs?: number;
  /** HI-17 tests only: a stand-in for the system `ssh` (a script run with a local Node), sign-in prompts included. */
  remoteSsh?: SshProgram;
}

/** TM-06: ends a session's terminals, and every terminal inside `worktree` when given; resolves once they exited. */
export type TerminalKiller = (sessionId: string, worktree: string | null) => Promise<void>;
/** TM-06: the longest a discard waits for the pty process to end a session's terminals. */
export const TERMINAL_KILL_TIMEOUT_MS = 15_000;

export const defaultAdapterEntry: AdapterLocator['adapterEntry'] = (pkg) => {
  try {
    const require = createRequire(typeof __filename === 'string' ? __filename : import.meta.url);
    const pkgJson = require.resolve(`${pkg}/package.json`);
    // Packaged builds unpack the adapters so they can be spawned.
    return join(dirname(pkgJson), 'dist', 'index.js').replace(`app.asar${sep}`, `app.asar.unpacked${sep}`);
  } catch {
    return null;
  }
};

/** Composition root for the host process. Electron-free, so tests drive it directly. */
export function createHost(config: HostConfig) {
  const paths: HostPaths = {
    userData: config.userData,
    worktrees: join(config.userData, 'worktrees'),
    patches: join(config.userData, 'patches'),
    fakeAgentState: join(config.userData, 'fake-agent'),
  };
  for (const p of Object.values(paths)) mkdirSync(p, { recursive: true });

  const db = openStore(config.databasePath ?? join(config.userData, 'ade.db'));
  const repos = new Repositories(db);
  const bus = new EventBus();
  const runtimes = createRuntimes(
    {
      adapterEntry: config.adapterEntry ?? defaultAdapterEntry,
      nodeCommand: () => (config.hideWindowsEntry ? { ...config.node, args: [...config.node.args, '--require', config.hideWindowsEntry] } : config.node),
      nodeEnv: () => config.nodeEnv,
    },
    config.fakeAgentEntry ? { fakeAgentEntry: config.fakeAgentEntry, ...(config.fakeStandIns ? { fakeStandIns: config.fakeStandIns } : {}) } : {},
  );
  // CN-13: before any Git call, so the first look at a repository comes before any agent works in it.
  const gitTrust = new GitTrust(repos, bus, config.userData, isIsolatedCopy);
  const sessions = new SessionService(repos, bus, runtimes, paths);
  const conversations = new Conversations(repos.events); // WA-01
  // HI-17: remote workspaces over SSH; every remote host is registered before any Git call on its paths.
  const adapterFile = config.remoteAdapter ?? remoteAdapterFile(config.adapterEntry ?? defaultAdapterEntry, config.remoteAdaptersDir ?? null);
  const remote = new RemoteService({
    userData: config.userData,
    repos,
    bus,
    ...(config.remoteTransport ? { transport: config.remoteTransport } : {}),
    ...(config.homeDir ? { homeDir: config.homeDir } : {}),
    ...(config.remoteUnusedIdleMs !== undefined ? { unusedIdleMs: config.remoteUnusedIdleMs } : {}),
    ...(config.remoteSsh ? { ssh: config.remoteSsh } : {}),
    adapterFile,
  });
  sessions.remote = remote;
  const isRemoteSession = (sessionId: string) => {
    const s = repos.sessions.get(sessionId);
    return !!(s && repos.workspaces.get(s.workspaceId)?.remote);
  };
  // WA-12: the end of background work in ACP sessions, from Claude Code's own transcript.
  const backgroundWatch = new BackgroundWatcher(repos, bus, (sessionId, event) => sessions.record(sessionId, event));
  sessions.onAgentGone = (sessionId) => backgroundWatch.agentGone(sessionId);
  // The probe writes (or fails to write) in the real home folder, so it always uses it, even in tests.
  const containment = new ContainmentService(
    repos.settings,
    { probe: join(config.userData, 'sandbox-probe'), tmp: join(config.userData, 'sandbox-tmp') },
    () => [...runtimes.keys()],
    config.sandbox?.platform ?? process.platform,
    config.sandbox?.exec,
    undefined,
    { file: adapterFile, dir: join(config.userData, 'adapters') },
  );
  sessions.sandbox = containment;
  const review = new ReviewService(repos, sessions, paths);
  // RV-26: Try in checkout. Only a press writes to the checkout; Land, Discard and Undo turn wait for Stop trying.
  const trial = new TrialService({ repos, bus, record: (sessionId, event) => void sessions.record(sessionId, event), hasActiveTurn: (sessionId) => sessions.hasActiveTurn(sessionId) });
  review.trialGuard = { session: (sessionId) => trial.guardSession(sessionId), checkout: (workspaceId) => trial.guardCheckout(workspaceId) };
  // ST-12: linked repositories in Review: their changes, landing one at a time or all after a check, and Discard.
  const linked = new LinkedRepos({
    repos,
    sessions,
    paths,
    trial: { session: (sessionId) => trial.guardSession(sessionId), checkout: (workspaceId) => trial.guardCheckout(workspaceId) },
    landPrimary: (sessionId, mode, files, message) => review.land(sessionId, mode, files, message),
    primaryChanges: (sessionId) => review.changes(sessionId, null),
    onLanded: (s, action, detail) => review.onLanded?.(s, action, detail) ?? Promise.resolve(),
  });
  review.linked = linked;
  sessions.trialBlocks = (workspaceId) => trial.inPlaceBlock(workspaceId);
  trial.recover();
  // HI-18
  const gitOps = new GitOpsService({
    repos,
    dir: join(config.userData, 'git-ops'),
    hasActiveTurn: (sessionId) => sessions.hasActiveTurn(sessionId),
    kill: (pid) => killTree(pid),
    trialReason: (workspaceId) => trial.inPlaceBlock(workspaceId) && 'Your checkout is showing a trial of a session. Stop the trial first.',
    changed: (workspaceId) => {
      if (disposed) return;
      bus.emit('git.changed', { workspaceId });
      bus.emit('worktrees.changed', { workspaceId });
    },
  });
  const trace = new TraceService(repos);
  const workspaces = new WorkspaceService(repos, gitTrust);
  const agents = new AgentService(runtimes, config.userPath);
  sessions.onSignIn = (agentId, needed) => {
    if (agents.setNeedsSignIn(agentId, needed)) bus.emit('agents.changed', {});
  };
  // ST-07: installs a missing coding CLI when the user asks; health is detected again afterwards.
  const installer = new AgentInstaller({
    emit: (state) => bus.emit('agents.install', state),
    installed: async () => void (await agents.status(true)),
  });
  // The start timeout does not run while ADE installs the agent.
  sessions.agentInstalling = (agentId) => installer.list().some((s) => s.agentId === agentId && s.state === 'running');
  const files = new FileService(repos, sessions);
  const credentials = new CredentialCache();
  const workItems = new WorkItemService();
  const shortcut = new ShortcutMcpProvider(credentials);
  workItems.register(shortcut);
  // A stand-in gh (end-to-end runs) answers work items too, so no test lists the real account's issues.
  const github = config.github ? new GitHubCliProvider(credentials, config.github.run, config.github.gh) : new GitHubCliProvider(credentials);
  if (github.available()) workItems.register(github);
  const workflows = new WorkflowService(
    repos,
    bus,
    {
      repos,
      bus,
      sessions,
      review,
      worktreesDir: paths.worktrees,
      resolveCommand: commandResolver(config.node, config.nodeEnv),
    },
    () => sessions.refreshInbox(),
  );
  sessions.inboxSources.push(() => workflows.inbox());
  // CO-15: bulk start goes through the same start paths as one session or one workflow run.
  const bulk = new BulkStartService(repos, bus, {
    createSession: (input) => sessions.create(input, { reviewHold: true }), // PL-21: new sessions the user starts
    startWorkflow: (input) => workflows.start(input),
    workflowName: async (workspaceId, workflowId) => (await workflows.detail(workspaceId, workflowId)).summary.name,
    cancelQueued: (sessionId) => sessions.cancelQueued(sessionId),
    workflowRun: (runId) => workflows.get(runId),
    cancelWorkflow: (runId) => workflows.cancel(runId),
  });
  // WA-10: loop watch records what it finds as session events, so it works with the window closed.
  const loops = new LoopWatch({
    bus,
    record: (sessionId, event, turnId) => sessions.record(sessionId, event, turnId ?? null),
    cancel: (sessionId) => sessions.cancel(sessionId),
    settings: () => {
      const parsed = LoopSettings.safeParse(repos.settings.raw('loops') ?? {});
      return parsed.success ? parsed.data : LoopSettings.parse({});
    },
    session: (sessionId) => repos.sessions.get(sessionId),
    name: (s) => sessionName(repos, s),
    audit: (entry) => repos.audit.append(entry),
    refreshInbox: () => sessions.refreshInbox(),
  });
  sessions.inboxSources.push(() => loops.inbox());
  // RV-16: turn receipts are session events too, issued by the host when a turn ends.
  const receipts = new ReceiptService({
    bus,
    record: (sessionId, event, turnId) => sessions.record(sessionId, event, turnId ?? null),
    settings: () => {
      const parsed = ReceiptSettings.safeParse(repos.settings.raw('receipts') ?? {});
      return parsed.success ? parsed.data : ReceiptSettings.parse({});
    },
    session: (sessionId) => repos.sessions.get(sessionId),
    name: (s) => sessionName(repos, s),
    turns: (sessionId) => repos.turns.list(sessionId),
    receiptEvents: (sessionId) => repos.events.listOfTypes(sessionId, RECEIPT_EVENTS),
    git: { changedFiles, diffPatch, ignoredPaths },
    audit: (entry) => repos.audit.append(entry),
  });
  // CN-10: fences report what crosses them as session events; they never stop an agent.
  const fences = new FenceService({
    bus,
    record: (sessionId, event, turnId) => sessions.record(sessionId, event, turnId ?? null),
    session: (sessionId) => repos.sessions.get(sessionId),
    name: (s) => sessionName(repos, s),
    sessions: (workspaceId) => repos.sessions.list(workspaceId),
    turns: (sessionId) => repos.turns.list(sessionId),
    fenceEvents: (sessionId) => repos.events.listOfTypes(sessionId, FENCE_EVENTS),
    firstPrompt: (sessionId) => {
      const first = repos.events.listOfTypes(sessionId, ['user.message'])[0];
      return first?.type === 'user.message' ? first.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n') : '';
    },
    hasActiveTurn: (sessionId) => sessions.hasActiveTurn(sessionId),
    prompt: (sessionId, content, origin) => sessions.prompt(sessionId, content, origin),
    touched: (sessionId) => sessions.touchedFiles(sessionId),
    git: { changedFiles, snapshot, restorePaths },
    onCurrentBase: (s, checkpoint, at) => onCurrentBase(repos, s as Session & { worktreePath: string; baseCommit: string }, checkpoint, at),
    audit: (entry) => repos.audit.append(entry),
    caseInsensitive: process.platform === 'win32',
    linked: (sessionId) => hasLinks(repos, sessionId), // ST-12
  });
  // CO-16: crosstalk, ADE's MCP server for workspace awareness; notes reach another agent only when the user delivers.
  const crosstalk = new CrosstalkService({
    repos,
    bus,
    record: (sessionId, event) => sessions.record(sessionId, event),
    prompt: (sessionId, content, origin, noteFrom) => sessions.prompt(sessionId, content, origin, noteFrom),
    refreshInbox: () => sessions.refreshInbox(),
    git: { changedFiles, snapshot, git },
    caseInsensitive: process.platform === 'win32',
  });
  sessions.inboxSources.push(() => crosstalk.inbox());
  crosstalk.recover();
  const resolveCommand = commandResolver(config.node, config.nodeEnv);
  sessions.resolveCommand = resolveCommand;
  const checks = new ChecksService(repos, sessions, resolveCommand, () => sessions.sandbox);
  // TM-06: main implements this (terminals live in the pty process); tests leave it unset.
  let terminalKiller: TerminalKiller | null = null;
  sessions.releaseProcesses = async (s) => {
    // The checkout of a session in place is the user's own: its terminals there are not the session's to end.
    const worktree = s.worktreePath && !s.inPlace ? s.worktreePath : null;
    checks.cancel(s.id); // RV-10: a running check's process tree is killed
    await terminalKiller?.(s.id, worktree).catch(() => undefined);
  };
  review.receiptWarnings = (sessionId) => receipts.open(sessionId).map((i) => `Turn ${i.turnIndex + 1}: ${i.text}`);
  // RV-24: acceptance criteria and evidence are session events; citations are checked against Git and stored events.
  const acceptance = new AcceptanceService({
    repos,
    bus,
    record: (sessionId, event, turnId) => sessions.record(sessionId, event, turnId ?? null),
    workItems,
    checks,
    allTurnsRange: (sessionId) => review.allTurnsRange(sessionId),
  });
  review.acceptanceWarnings = (sessionId) => acceptance.openLines(sessionId);
  // RV-18: sensitive changes, from Git and stored events; only the ids the user marks as seen are stored.
  const sensitive = new SensitiveService({
    repos,
    trace: (sessionId, paths) => trace.traceMany(sessionId, paths),
    record: (sessionId, event) => sessions.record(sessionId, event),
    resolveCommand,
    caseInsensitive: process.platform === 'win32',
  });
  review.sensitiveWarnings = (sessionId, files) => sensitive.landWarnings(sessionId, files);
  // RV-23: repeated changes, from Git's diff; only `repeats.reviewed` events and the RV-15 marks they make are stored.
  const repeats = new RepeatsService({ repos, review, record: (sessionId, event) => sessions.record(sessionId, event) });
  const runnerLog = (sessionId: string) => join(config.userData, 'runner', `${sessionId}.jsonl`);
  mkdirSync(join(config.userData, 'runner'), { recursive: true });
  /** CR-08: runs the agent made through the runner tool join the run history after each turn. */
  const ingestRunner = (sessionId: string) => {
    const file = runnerLog(sessionId);
    let text = '';
    try {
      text = readFileSync(file, 'utf8');
      rmSync(file, { force: true });
    } catch {
      return;
    }
    const session = repos.sessions.get(sessionId);
    if (!session) return;
    for (const line of text.split('\n').filter(Boolean)) {
      try {
        const r = JSON.parse(line) as { command: string[]; cwd: string; startedAt: string; endedAt: string; exitCode: number | null; output: string };
        const run = repos.runs.record(
          { runConfigId: null, sessionId, worktreePath: session.worktreePath ?? '', command: r.command, startedAt: r.startedAt, endedAt: r.endedAt, exitCode: r.exitCode, output: r.output },
          session.workspaceId,
        );
        sessions.record(sessionId, { type: 'run.finished', runId: run.id, exitCode: r.exitCode });
      } catch {
        // a torn line: skip it
      }
    }
  };
  sessions.afterTurn = async (sessionId) => {
    ingestRunner(sessionId);
    // HI-17: checks run on this machine, so a remote session's turn does not start them (they read "not available").
    if (isRemoteSession(sessionId)) return;
    await checks.afterTurn(sessionId);
  };
  const lsp = new LspService((path) => files.rootOf(path), undefined, config.node.command);
  let previewDriver: PreviewDriver | null = config.previewDriver ?? null;
  const screenshotsDir = join(config.userData, 'screenshots');
  const preview = new PreviewMcp(
    () => previewDriver,
    screenshotsDir,
    (sessionId, url, file) => sessions.record(sessionId, { type: 'preview.screenshot', url, file }),
  );
  const scratch = new ScratchService(join(config.userData, 'scratch'), containment, config.node, config.nodeEnv);
  const branches = new BranchService(repos, sessions);
  const gh = config.github ? config.github.gh : findOnPath('gh');
  const ghRun = config.github?.run ?? runFile;
  const connectionStatus = new ConnectionStatusService(credentials, ghRun, gh, findOnPath('git'));
  const shortcutActions = config.shortcut ?? new McpShortcutActions(shortcut.connection);
  const sync = new WorkItemSync(repos, sessions, () => (config.shortcut || credentials.get('shortcut') ? shortcutActions : null), credentials, ghRun, gh);
  const pullRequests = new PullRequestService(repos, sessions, review, credentials, sync, ghRun, gh);
  workflows.openPullRequest = (sessionId, input) => pullRequests.open(sessionId, input);
  // RV-19: the Pull requests page, with drift, base attribution and the ledger of what went to the agent.
  const planLinks = new PlanLinkRepo(db);
  const pullRequestBoard = new PullRequestBoard({
    db,
    repos,
    sessions,
    creds: credentials,
    run: ghRun,
    gh,
    records: () => repos.settings.get<Record<string, PullRequestRecord>>(PULL_REQUESTS_KEY, {}),
    onTopOf: (sessionId) => planLinks.get(sessionId)?.onTopOf ?? null,
    receiptItems: (sessionId) => receipts.open(sessionId).map((i) => `Turn ${i.turnIndex + 1}: ${i.text}`),
    sensitiveWarnings: async (sessionId) => sensitive.landWarnings(sessionId, (await sensitive.list(sessionId)).findings.map((f) => f.path)),
    acceptanceWarnings: (sessionId) => acceptance.openLines(sessionId),
    landMerged: (sessionId) => pullRequests.landIfOpen(sessionId),
    emit: (workspaceId) => {
      if (!disposed) bus.emit('pullRequests.changed', { workspaceId });
    },
  });
  pullRequests.board = pullRequestBoard;
  workflows.connectorAction = (connector, action, ref, text) => sync.runAction(connector, action, ref, text);
  sessions.onCreated = (s) => sync.onSessionCreated(s);
  review.onLanded = (s, action, detail) => {
    // RV-22: the Landings page refreshes; so does Worktrees, which may have read the session between its land event
    // and its end (landing now takes a moment longer while the blobs are kept).
    if (!disposed) bus.emit('landings.changed', { workspaceId: s.workspaceId });
    if (!disposed) bus.emit('worktrees.changed', { workspaceId: s.workspaceId });
    return sync.onLanded(s, action, detail);
  };
  // AP-07, AP-08: pull requests that need the user, at start-up and every three minutes (needs `gh`, signed in).
  // SM-11: PowerShell's and bash's own saved history, read-only, for Command history.
  const shellHistory = new ShellHistory({
    readTail,
    run: runFile,
    powershells: () => [findOnPath('pwsh'), findOnPath('powershell')].filter((p): p is string => !!p),
    env: process.env,
    platform: process.platform,
    ...config.shellHistory,
  });
  const reviewRequests = new ReviewRequestWatch({
    workspaces: () => repos.workspaces.shown(),
    creds: credentials,
    run: ghRun,
    gh,
    // AP-07: without gh, review requests come from the GitHub REST API with the stored token; tests point it at a stand-in.
    fetch: (url, init) => fetch(url, init),
    ...(process.env.ADE_GITHUB_API ? { apiBase: process.env.ADE_GITHUB_API } : {}),
    refreshInbox: () => sessions.refreshInbox(),
    onStatus: (status) => bus.emit('github.watchStatus', status),
    notify: (title, body, reviewUrl, openUrl) => {
      const link = gitHubOpenUrl(openUrl); // AP-16: only a GitHub page, never a review request
      bus.emit('notify', { sessionId: '', kind: reviewUrl ? 'review-request' : 'pull-request', title, body, target: 'inbox', ...(reviewUrl ? { reviewUrl } : {}), ...(link ? { openUrl: link } : {}) });
    },
    settings: repos.settings,
    audit: (entry) => repos.audit.append(entry),
  });
  sessions.inboxSources.push(() => reviewRequests.inbox());
  const reviewStart = new ReviewStart({
    workspaces: () => repos.workspaces.shown(),
    read: (path) => reviewRequests.read(path),
    asked: (url) => reviewRequests.asksFor(url),
    session: (id) => repos.sessions.get(id),
    settings: repos.settings,
  });
  if (config.reviewRequests) reviewRequests.start();
  // CO-17: the Sentinel, with the same GitHub login and Shortcut connection as everything else.
  // AP-15: every notification is kept for the drawer, 30 days or until deleted.
  const notices = new NoticeStore(db);
  const noticesChanged = () => bus.emit('notices.changed', notices.list());
  notices.prune();
  const noticePrune = setInterval(() => notices.prune() && noticesChanged(), 60 * 60 * 1000);
  noticePrune.unref?.();
  // Set once the host shuts down: a watch can still report after the database is closed.
  let disposed = false;
  // AP-17: attention windows hold what does not block an agent until the next boundary; the rest goes on at once.
  const attention = new AttentionWindows({
    db,
    minutes: () => readAttentionWindow(repos.settings.raw(ATTENTION_WINDOW_SETTING)),
    deliver: (items, summary) => {
      if (disposed) return;
      // Each held item goes to the drawer as new; the desktop and Telegram get the one summary.
      for (const { at, notice: n } of items) notices.add({ title: n.title, body: n.body, sessionId: n.sessionId, reviewUrl: n.reviewUrl ?? null, openUrl: n.openUrl ?? null, seen: false }, at);
      noticesChanged();
      bus.emit('notify.deliver', { sessionId: '', title: summary.title, body: summary.body, target: 'notices', summary: true });
    },
    onChange: (status) => {
      if (!disposed) bus.emit('attention.changed', status);
    },
  });
  // The sessions shown in a focused window: a turn finishing there is seen already, so it makes no notice.
  let viewing = new Set<string>();
  bus.on('notify', (n) => {
    if (disposed) return;
    if (seenAlready(n, viewing)) return;
    if (!attention.hold(n)) bus.emit('notify.deliver', n);
  });
  attention.start();
  bus.on('notify.deliver', (n) => {
    // AP-17: a summary stands for items that went to the drawer on their own.
    if (disposed || n.summary) return;
    // AP-12: unmuted, the host sends it to the desktop (host/index.ts reads the same setting), so it is seen already.
    const seen = repos.settings.get<boolean>(NOTIFICATIONS_MUTED_SETTING, false) !== true;
    notices.add({ title: n.title, body: n.body, sessionId: n.sessionId, reviewUrl: n.reviewUrl ?? null, openUrl: n.openUrl ?? null, seen });
    noticesChanged();
  });
  const sentinel = new SentinelService({
    db,
    repos,
    sessions,
    bus,
    graph: new GitHubGraph({ creds: credentials, run: ghRun, gh, fetch: (url, init) => fetch(url, init), ...(process.env.ADE_GITHUB_API ? { apiBase: process.env.ADE_GITHUB_API } : {}) }),
    shortcut: () => (config.shortcut || credentials.get('shortcut') ? (shortcutActions as McpShortcutActions) : null),
    pulls: reviewStart,
    endSession: (id) => endSession(id),
  });
  if (config.sentinel) sentinel.start();
  // CO-05: a merged pull request lands its session. Checked every five minutes and whenever its status is shown.
  const mergeTimer = setInterval(() => void pullRequests.pollMerges().catch(() => undefined), 5 * 60_000);
  mergeTimer.unref();
  // CO-13: personal, repository and built-in MCP servers in one place.
  const mcp = new McpManager(repos, () => [
    {
      name: 'ade-runner',
      kind: 'stdio',
      target: 'Built into ADE',
      setting: 'runner.forAgents',
      defaultOn: true,
      note: "Runs this workspace's code runner configurations inside the session's worktree.",
      missing: () => (config.runnerMcpEntry ? [] : ['a build that includes it']),
    },
    {
      name: 'ade-preview',
      kind: 'http',
      target: 'Built into ADE (local only)',
      setting: 'preview.forAgents',
      defaultOn: true,
      note: 'Lets agents open, click, read and screenshot the preview window. Only agents that support HTTP MCP receive it.',
      missing: () => (previewDriver ? [] : ['the preview window']),
    },
    {
      name: CROSSTALK_SERVER,
      kind: 'http',
      target: 'Built into ADE (local only)',
      setting: CROSSTALK_SETTING,
      defaultOn: false,
      perWorkspace: true,
      note: 'Crosstalk: lets agents see the other sessions of this workspace (names, fences, plans, changed files; never prompts or diffs), stake claims (a claim, not a lock) and leave notes that reach another session only when you deliver them. Switched per workspace. Only agents that support HTTP MCP receive it.',
      missing: () => [],
    },
    {
      name: 'shortcut',
      kind: 'http',
      target: ShortcutMcpProvider.URL,
      setting: 'connectors.shareWithAgents',
      defaultOn: false,
      note: 'Hands your Shortcut token to the agent, so it can read and change stories.',
      missing: () => (credentials.get('shortcut') ? [] : ['a Shortcut token']),
    },
  ]);
  mkdirSync(join(config.userData, 'review-tmp'), { recursive: true });
  const assistant = new ReviewAssistant(repos, runtimes, join(config.userData, 'review-tmp'), () => sessions.sandbox, () => ({ ...process.env, ADE_FAKE_STATE_DIR: paths.fakeAgentState }));
  const reasoning = new ReasoningService(repos, sessions, runtimes, join(config.userData, 'reasoning-tmp'), () => sessions.sandbox, () => ({ ...process.env, ADE_FAKE_STATE_DIR: paths.fakeAgentState }));
  void reasoning.recover();
  // GN-01: a session that has ended needs no answer any more, and its helper agents hold slots others wait for.
  bus.on('session.changed', ({ session }) => {
    if (isTerminal(session.state)) reasoning.cancel(session.id);
  });
  // GN-01: a raised limit on background agents for reasoning methods applies to steps already waiting.
  bus.on('settings.changed', ({ key }) => {
    if (key === REASONING_AGENTS_SETTING) reasoning.limitChanged();
    if (key === 'concurrencyCap') sessions.capChanged();
  });
  // SR-12: side questions to a session's own agent, read-only, in temporary worktrees outside every repository.
  const asides = new AsideService({
    repos,
    sessions,
    runtimes,
    bus,
    tmpRoot: join(config.userData, 'aside-tmp'),
    baseEnv: () => ({ ...process.env, ADE_FAKE_STATE_DIR: paths.fakeAgentState }),
    sandbox: () => sessions.sandbox,
    extraWritable: [paths.fakeAgentState],
  });
  void asides.recover();
  // PL-06: how ready sessions fit together, trial merges in the object database, and landing in order.
  mkdirSync(join(config.userData, 'integrate-tmp'), { recursive: true });
  const integrate = new IntegrateService({
    repos,
    bus,
    sessions,
    review,
    checks,
    resolveCommand,
    sandbox: () => sessions.sandbox,
    receiptItems: (sessionId) => receipts.open(sessionId).map((i) => `Turn ${i.turnIndex + 1}: ${i.text}`),
    tmpRoot: join(config.userData, 'integrate-tmp'),
  });
  void integrate.recover();
  // RV-20: checks at the session's base commit in temporary worktrees; results are `baseline.checked` events.
  mkdirSync(join(config.userData, 'baseline-tmp'), { recursive: true });
  const baseline = new BaselineService({
    repos,
    bus,
    checks,
    changes: (sessionId) => review.changes(sessionId, null),
    record: (sessionId, event) => sessions.record(sessionId, event),
    resolveCommand,
    sandbox: () => sessions.sandbox,
    tmpRoot: join(config.userData, 'baseline-tmp'),
  });
  void baseline.recover();
  // RV-25: coverage of the session's added lines, run in temporary worktrees; results are `coverage.measured` events.
  mkdirSync(join(config.userData, 'coverage-tmp'), { recursive: true });
  const coverage = new CoverageService({
    repos,
    bus,
    checks,
    record: (sessionId, event) => sessions.record(sessionId, event),
    allTurnsRange: (sessionId) => review.allTurnsRange(sessionId),
    traceMany: (sessionId, paths, at) => trace.traceMany(sessionId, paths, at),
    resolveCommand,
    sandbox: () => sessions.sandbox,
    tmpRoot: join(config.userData, 'coverage-tmp'),
  });
  review.coverageWarnings = (sessionId) => coverage.landWarning(sessionId);
  // RV-27: the review tour, built on demand from the trace, events, sensitive changes and coverage; only `tour.reviewed` is stored.
  const tour = new TourService({
    repos,
    files: (sessionId) => trace.tourFiles(sessionId),
    sensitive: (sessionId) => sensitive.list(sessionId),
    coverage: (sessionId) => coverage.get(sessionId),
    record: (sessionId, event) => sessions.record(sessionId, event),
  });
  // RV-28: what landed and where each line came from, kept in ADE for blame after landing.
  const landedBlame = new LandedBlameService(repos, (sessionId, paths, at) => trace.traceMany(sessionId, paths, at));
  review.landedBlame = (session, land) => landedBlame.record(session, land);
  void coverage.recover();
  // RV-22: Landings. Try without runs checks in temporary detached worktrees, removed after every run and at start-up.
  mkdirSync(join(config.userData, 'landings-tmp'), { recursive: true });
  const landings = new LandingsService({ repos, bus, checks, resolveCommand, sandbox: () => sessions.sandbox, tmpRoot: join(config.userData, 'landings-tmp'), trialGuard: (workspaceId) => trial.guardCheckout(workspaceId) });
  void landings.recover();
  // HI-16: Bench. Attempts are ordinary sessions; checks and isolated copies live in `<userData>/bench-tmp`.
  mkdirSync(join(config.userData, 'bench-tmp'), { recursive: true });
  const bench = new BenchService({
    repos,
    bus,
    sessions,
    checks,
    resolveCommand,
    sandbox: () => sessions.sandbox,
    agents: () => agents.status(false),
    sandboxStatus: () => containment.status(),
    discard: (sessionId) => review.discard(sessionId),
    receiptsOpen: (sessionId) => receipts.open(sessionId).length,
    sensitiveCount: async (sessionId) => (await sensitive.list(sessionId)).findings.length,
    tmpRoot: join(config.userData, 'bench-tmp'),
    caseInsensitive: process.platform === 'win32',
  });
  sessions.benchRefuses = (s) => (s.benchRunId ? (bench.get(s.benchRunId)?.options.refuseUnanswered ?? false) : false);
  sessions.onAgentStarted = (s, advertised) => bench.noteAdvertised(s.agentId, advertised);
  void bench.recover();
  // PL-22: Loops. Not to be confused with `loops` above, the watch for an agent going round in circles (WA-10).
  const loopRuns = new LoopRunService({
    repos,
    bus,
    sessions,
    checks,
    lessons: () => lessons,
    resolveCommand,
    sandbox: () => sessions.sandbox,
    agents: () => agents.status(false),
    sandboxStatus: () => containment.status(),
    discard: (sessionId) => endSession(sessionId), // stops the agent, or a start underway, before the worktree goes
    caseInsensitive: process.platform === 'win32',
    ...config.loopRuns,
  });
  sessions.inboxSources.push(() => loopRuns.inbox());
  const loopsRecovered = loopRuns.recover();
  // CN-11: the Worktrees page. Slimming marks the session; its next prompt runs the workspace setup first.
  const worktrees = new WorktreesService({
    repos,
    probe: config.systemProbe ?? createProbe(),
    paths: { worktrees: paths.worktrees, baselineTmp: join(config.userData, 'baseline-tmp'), integrateTmp: join(config.userData, 'integrate-tmp'), patches: paths.patches, landingsTmp: join(config.userData, 'landings-tmp') },
    hasActiveTurn: (sessionId) => sessions.hasActiveTurn(sessionId),
    agentPids: (sessionId) => sessions.agentPids(sessionId),
    discard: (sessionId) => review.discard(sessionId),
    releaseTerminals: (sessionId) => sessions.releaseSessionProcesses(sessionId),
    record: (sessionId, event) => void sessions.record(sessionId, event),
    pullRequest: (sessionId) => repos.settings.get<Record<string, PullRequestRecord>>(PULL_REQUESTS_KEY, {})[sessionId]?.number ?? null,
    kill: (pid) => killTree(pid),
    emit: (workspaceId) => {
      if (!disposed) bus.emit('worktrees.changed', { workspaceId });
    },
    ownPids: [process.pid, process.ppid],
  });
  sessions.needsSetup = (sessionId) => worktrees.needsSetup(sessionId);
  sessions.setupDone = (sessionId) => worktrees.setupDone(sessionId);
  // RV-21: Find the turn, the check on the session's turn checkpoints in a temporary worktree; results are events.
  mkdirSync(join(config.userData, 'turn-search-tmp'), { recursive: true });
  const turnSearch = new TurnSearchService({
    repos,
    bus,
    checks,
    record: (sessionId, event) => sessions.record(sessionId, event),
    resolveCommand,
    sandbox: () => sessions.sandbox,
    tmpRoot: join(config.userData, 'turn-search-tmp'),
  });
  void turnSearch.recover();
  // CN-14: warm worktrees. Spares live in `<worktrees>/.warm`; a session's first start and ADE's own checks take one
  // when it is ready. They are made only while no agent starts or works and not on battery (main says which).
  const warm = new WarmWorktrees({
    repos,
    worktreesRoot: paths.worktrees,
    resolveCommand,
    sandbox: () => sessions.sandbox,
    busy: () => repos.sessions.inStates(['starting', 'working']).length > 0,
    emit: (workspaceId) => {
      if (!disposed) bus.emit('worktrees.changed', { workspaceId });
    },
    ...(config.warmTickMs ? { tickMs: config.warmTickMs } : {}),
  });
  sessions.warm = warm;
  const borrowWarm = (workspaceId: string, commit: string, path: string) => warm.borrow(workspaceId, commit, path);
  baseline.borrowWarm = borrowWarm;
  integrate.borrowWarm = borrowWarm;
  landings.borrowWarm = borrowWarm;
  turnSearch.borrowWarm = borrowWarm;
  bus.on('session.changed', () => warm.sessionsChanged());
  warm.start();
  // ChecksService holds one listener; the receipts and the baseline both hear every finished run of the checks.
  // PL-10: files each agent read that changed elsewhere; finds and Seen answers are `stale.*` session events.
  const staleReads = new StaleReadsService({
    repos,
    bus,
    record: (sessionId, event) => sessions.record(sessionId, event),
    caseInsensitive: process.platform === 'win32',
  });
  review.staleWarnings = (sessionId) => staleReads.landWarnings(sessionId);
  // PL-12: what live sessions added, compared with each other and the repository; finds and Intended are `drift.*` events.
  const drift = new DriftService({ repos, bus, record: (sessionId, event) => sessions.record(sessionId, event) });
  // PL-21: the review waiting per workspace; in Hold mode over the budget, new sessions the user starts wait as Queued.
  const reviewBudget = new ReviewBudgetService({
    repos,
    bus,
    dequeue: () => sessions.capChanged(),
    notice: (sessionId, text) => void sessions.record(sessionId, { type: 'notice', level: 'info', text }),
  });
  sessions.reviewHold = (workspaceId, sessionId) => reviewBudget.holdNew(workspaceId, sessionId);
  sessions.isReviewHeld = (sessionId) => reviewBudget.isHeld(sessionId);
  // PL12-T06: the land audit entry lists the session's open drift findings.
  review.driftWarnings = async (sessionId) =>
    (await drift.forSession(sessionId)).findings.filter((f) => f.state !== 'intended').map((f) => `${DRIFT_WORDS.kinds[f.kind]}: ${f.a.path}${f.b.path !== f.a.path ? ` and ${f.b.path}` : ''}${f.name ? ` (${f.name})` : ''}`);
  checks.onResults = (sessionId, results) => {
    void receipts.onChecks(sessionId, results).catch(() => undefined);
    baseline.onChecks(sessionId, results);
  };
  // PL-07: reading positions per session and the digest of what moved since.
  const catchUp = new CatchUpService(db);
  // GN-01: a session created with a reasoning method reasons about its first prompt once it is ready.
  sessions.firstReasoned = (sessionId, content, settings) => reasoning.prompt(sessionId, content, settings).catch((err: Error) => sessions.record(sessionId, { type: 'notice', level: 'error', text: `Reasoning could not start: ${err.message}` }));
  const telegram = new TelegramNotifier({
    fetch: ((url, init) => fetch(url, init)) as FetchLike,
    // Tests point this at a local stand-in for the Bot API.
    ...(process.env.ADE_TELEGRAM_API ? { base: process.env.ADE_TELEGRAM_API } : {}),
    secret: (key) => credentials.get(key),
    enabled: () => repos.settings.get<boolean>('telegram.enabled', false),
    setEnabled: (on) => repos.settings.set('telegram.enabled', on),
    onStatus: (status) => bus.emit('telegram.status', status),
  });
  bus.on('notify.deliver', ({ sessionId, title, body }) => {
    // A watch can still report while the host shuts down, after the database is closed.
    if (disposed) return;
    const session = repos.sessions.get(sessionId);
    const ws = session ? repos.workspaces.get(session.workspaceId) : null;
    void telegram.notify(title, [body, ws ? `Workspace: ${ws.name}` : ''].filter(Boolean).join('\n'));
  });
  // A test home leaves CODEX_HOME out, so tests never read the real Codex folder.
  const skills = new SkillService(join(config.userData, 'skills'), config.homeDir ?? homedir(), config.homeDir ? null : process.env.CODEX_HOME || null);
  sessions.installSkills = async (repoRoot, worktree, agentId, names) =>
    skills.install(worktree, agentId, await skills.resolve(repoRoot, names));
  const rootOrNull = (workspaceId: string | null) => (workspaceId ? workspaceRoot(workspaceId) : null);
  const startedAt = new Date().toISOString();

  // AP-09: rule suggestions and rehearsal over the stored permission events.
  const ruleAdvice = new RuleAdviceService({
    decisions: (workspaceId) => repos.events.forWorkspace(workspaceId, ['permission.requested', 'permission.decided'], RULE_HISTORY_EVENTS),
    sessionMeta: (sessionId) => {
      const s = repos.sessions.get(sessionId);
      return s ? { title: givenTitle(s), agentId: s.agentId } : null;
    },
    rules: (workspaceId) => sessions.rules(workspaceId),
    saveRules: (workspaceId, rules) => repos.settings.set(rulesKey(workspaceId), rules),
    settings: repos.settings,
    audit: (entry) => repos.audit.append(entry),
    now: () => Date.now(),
  });

  const workspaceRoot = (workspaceId: string) => {
    const ws = repos.workspaces.get(workspaceId);
    if (!ws) throw new RpcError('not_found', 'Unknown workspace');
    return ws.rootPath;
  };
  /** CR-16: a detected configuration is known by its name, command and folder, since its id changes on every detection. */
  const runConfigKey = (c: { name: string; command: string[]; cwd: string }) => JSON.stringify([c.name, c.command, c.cwd]);
  const hiddenRunConfigs = (workspaceId: string): string[] => {
    const v = repos.settings.raw(`runs.hiddenDetected.${workspaceId}`);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  };

  // ED-05: lessons from the user's corrections, delivered to every agent; the watch adds "not followed" notices.
  const lessons = new LessonService({
    bus,
    events: (workspaceId, types, limit) => repos.events.forWorkspace(workspaceId, types, limit),
    session: (sessionId) => repos.sessions.get(sessionId),
    workspaceRoot,
    settings: repos.settings,
    record: (sessionId, event, turnId) => sessions.record(sessionId, event, turnId),
    instructionStatus,
    audit: (entry) => repos.audit.append(entry),
    now: () => Date.now(),
  });
  sessions.lessonNotes = (workspaceId, ids) => lessons.notesFor(workspaceId, ids);

  // WA-13: the context gauge records what it reads from usage reports as session events, with the window closed too.
  const contextSettings = () => {
    const parsed = ContextSettings.safeParse(repos.settings.raw('context') ?? {});
    return parsed.success ? parsed.data : ContextSettings.parse({});
  };
  const context = new ContextWatch({
    bus,
    record: (sessionId, event, turnId) => sessions.record(sessionId, event, turnId ?? null),
    settings: contextSettings,
    session: (sessionId) => repos.sessions.get(sessionId),
    name: (s) => sessionName(repos, s),
    sessions: (workspaceId) => repos.sessions.list(workspaceId),
    events: (sessionId, types) => (types ? repos.events.listOfTypes(sessionId, types) : repos.events.list(sessionId)),
    changedFiles: async (sessionId) => {
      const s = repos.sessions.get(sessionId);
      if (!s?.worktreePath || !s.baseCommit) return [];
      const now = await snapshot(s.worktreePath, null, 'ADE fresh start', s.inPlace);
      return (await changedFiles(s.worktreePath, s.baseCommit, now)).map((f) => ({ path: f.path, additions: f.additions, deletions: f.deletions, status: f.status }));
    },
    lessons: (workspaceId) => lessons.forPrompts(workspaceId).map((l) => l.text),
  });

  // SR-11: usage limits the agents report become session events; armed resumes fire with the window closed too.
  const quotaSettings = () => {
    const parsed = QuotaSettings.safeParse(repos.settings.raw('quota') ?? {});
    return parsed.success ? parsed.data : QuotaSettings.parse({});
  };
  /** HI-17: the agents where a workspace's sessions run; without one, this computer's. */
  const agentsOf = (workspaceId: string | undefined, refresh: boolean) => {
    const workspace = workspaceId ? repos.workspaces.get(workspaceId) : null;
    return workspace?.remote ? remote.agents(workspace, [...runtimes.values()], refresh) : agents.status(refresh);
  };
  const quota = new QuotaWatch({
    bus,
    record: (sessionId, event, turnId) => sessions.record(sessionId, event, turnId ?? null),
    prompt: (sessionId, content, origin) => sessions.prompt(sessionId, content, origin),
    settings: quotaSettings,
    session: (sessionId) => repos.sessions.get(sessionId),
    events: (sessionId, types) => (types ? repos.events.listOfTypes(sessionId, types) : repos.events.list(sessionId)),
    sessionsWithType: (type) => repos.events.sessionsWithType(type),
    turnFiles: async (sessionId, turnId) => {
      const s = repos.sessions.get(sessionId);
      const turn = repos.turns.list(sessionId).find((t) => t.id === turnId);
      if (!s?.worktreePath || !turn?.startCheckpoint || !turn.endCheckpoint) return [];
      return (await changedFiles(s.worktreePath, turn.startCheckpoint, turn.endCheckpoint)).map((f) => f.path);
    },
    changedFiles: async (sessionId) => {
      const s = repos.sessions.get(sessionId);
      if (!s?.worktreePath || !s.baseCommit) return [];
      const now = await snapshot(s.worktreePath, null, 'ADE usage limit brief', s.inPlace);
      return (await changedFiles(s.worktreePath, s.baseCommit, now)).map((f) => ({ path: f.path, additions: f.additions, deletions: f.deletions, status: f.status }));
    },
    agents: (workspaceId) => agentsOf(workspaceId, false),
    refreshInbox: () => sessions.refreshInbox(),
    audit: (entry) => repos.audit.append(entry),
    ...(config.quotaClock ? { clock: config.quotaClock } : {}),
  });
  sessions.inboxSources.push(() => quota.inbox());
  // ST-09: each CLI's plan limits, asked of the CLI itself (Codex `/status`, Claude Code `/usage`).
  const cliLimits = new CliLimitsService(
    config.cliLimits ??
      new RealCliLimitsReader({
        adapterEntry: config.adapterEntry ?? defaultAdapterEntry,
        nodeCommand: () => (config.hideWindowsEntry ? { ...config.node, args: [...config.node.args, '--require', config.hideWindowsEntry] } : config.node),
        environment: (agent) => runtimes.get(agent)?.environment() ?? {},
        version: ADE_CLIENT_INFO.version,
      }),
  );
  // ST-08: usage per CLI from stored events and live reports, pushed at most twice a second.
  const usage = new UsageService({
    bus,
    db,
    record: (sessionId, event, turnId) => sessions.record(sessionId, event, turnId ?? null),
    session: (sessionId) => repos.sessions.get(sessionId),
    liveSessions: () => repos.sessions.inStates(['starting', 'working', 'waiting-on-user', 'ready']).filter((s) => sessions.isLive(s.id)),
    agents: async () => (await agents.status(false)).filter((a) => a.health !== 'not-installed').map((a) => a.id),
    limits: () => quota.agents(),
  });

  const sharing = new SharingService({
    settings: repos.settings,
    runs: repos.runs,
    workspaceRoot: (id) => workspaceRoot(id),
    listWorkflows: (root) => listWorkflows(root),
    loadWorkflowSource,
    saveWorkflow: (id, file, definition) => workflows.save(id, file, definition),
    audit: (e) => repos.audit.append(e),
    skills,
    owner: () => localOwner(),
    userData: config.userData,
    ...(config.homeDir ? { home: config.homeDir } : {}),
  });
  // HI-14: how each agent has done in this repository, read-only over stored events.
  const scorecard = new ScorecardService(db, (id) => repos.workspaces.get(id)?.rootPath ?? null);
  // PL-08: plans of tasks, each started as an ordinary session; states and evidence come from stored events.
  const plans = new PlanService({
    db,
    bus,
    settings: repos.settings,
    workspaceRoot,
    session: (sessionId) => repos.sessions.get(sessionId),
    turns: (sessionId) => repos.turns.list(sessionId),
    events: (sessionId, types) => repos.events.listOfTypes(sessionId, types),
    runConfigs: (workspaceId) => repos.runs.configs(workspaceId),
    createSession: (input) => sessions.create(input),
    setFence: (sessionId, globs) => fences.set(sessionId, globs, false),
    notice: (sessionId, text) => void sessions.record(sessionId, { type: 'notice', level: 'info', text }),
    audit: (entry) => void repos.audit.append(entry),
    receiptItems: (sessionId) => receipts.open(sessionId).map((i) => `Turn ${i.turnIndex + 1}: ${i.text}`),
    scorecardCells: (workspaceId) => scorecard.get(workspaceId, null).cells,
    agents: () => [...runtimes.keys()],
    ask: async (agentId, cwd, prompt) => {
      const runtime = runtimes.get(agentId);
      if (!runtime) throw new RpcError('agent_unavailable', `Agent ${agentId} is not available`);
      return askOnce(runtime, {
        cwd,
        prompt,
        baseEnv: { ...process.env, ADE_FAKE_STATE_DIR: paths.fakeAgentState },
        timeoutMs: 5 * 60_000,
        timeoutMessage: 'The agent did not draft a plan in time.',
      });
    },
    git: {
      trackedFiles: async (root) => (await git(['ls-files', '-z'], { cwd: root })).split(' ').filter(Boolean),
      tree: async (root, commit) => (await git(['rev-parse', `${commit}^{tree}`], { cwd: root })).trim(),
    },
    caseInsensitive: process.platform === 'win32',
  });

  // PL-15: who works where in the checkout. Read only.
  const territory = new TerritoryService({
    bus,
    caseInsensitive: process.platform === 'win32',
    workspaceRoot: (workspaceId) => repos.workspaces.get(workspaceId)?.rootPath ?? null,
    workspaceOf: (sessionId) => repos.sessions.get(sessionId)?.workspaceId ?? null,
    sessions: (workspaceId) => repos.sessions.list(workspaceId),
    turns: (sessionId) => repos.turns.list(sessionId),
    touched: (sessionId) => sessions.touchedFiles(sessionId),
    fence: (sessionId) => fences.globsOf(sessionId),
    reads: (sessionId) => staleReads.reads(sessionId),
    pendingTasks: (workspaceId) => plans.pendingTasks(workspaceId),
    landings: (workspaceId) => landings.view(workspaceId),
    git: { revParse, treeSizes, changedFiles },
  });

  /** WA-12: Claude Code transcripts are read only for a folder ADE works in: an open workspace or a session's worktree. */
  const knownFolder = (cwd: string) => {
    const same = (p: string | null) => !!p && relPath(p, cwd) === '';
    const known = repos.workspaces.list().some((w) => same(w.rootPath) || repos.sessions.list(w.id).some((s) => same(s.worktreePath)));
    if (!known) throw new RpcError('invalid', 'ADE reads Claude Code transcripts only for its own workspaces and worktrees.');
  };
  /**
   * Discards a session, from its card (PL-13) or from Review (RV-08). A turn that still runs is stopped first: a
   * working session cannot become discarded, and its worktree would already be gone when that is refused.
   */
  const endSession = async (sessionId: string): Promise<{ patchPath: string | null }> => {
    const s = repos.sessions.require(sessionId);
    if (s.state === 'landed' || s.state === 'discarded') throw new RpcError('invalid_state', 'The session has already ended.');
    // RV-26: refused before anything stops, so a tried session keeps its agent and queued messages.
    trial.guardSession(sessionId);
    reasoning.cancel(sessionId);
    if (await sessions.stopForClose(sessionId)) return { patchPath: null };
    return { patchPath: await review.discard(sessionId) };
  };

  /** SM-23: agents that said they do not list their conversations; asking again would start them for nothing. */
  const listsNone = new Set<AgentId>();
  const conversationsKept = async (agentId: AgentId, cwd: string) => {
    if (listsNone.has(agentId)) return null;
    const runtime = runtimes.get(agentId);
    if (!runtime) throw new RpcError('agent_unavailable', `${AGENT_LABELS[agentId]} is not available.`);
    const kept = await runtime.listSessions(cwd, { ...process.env, ADE_FAKE_STATE_DIR: paths.fakeAgentState });
    if (!kept) listsNone.add(agentId);
    return kept;
  };

  const folders = new FolderService({ repos, workspaces, remote, trust: gitTrust, homeDir: config.homeDir }); // ST-13
  const handlers: Handlers<HostApi> = {
    'app.ping': () => ({ pid: process.pid, startedAt }),
    // HI-17: remote workspaces over SSH.
    'remote.hosts': () => remote.hosts(),
    'remote.test': ({ host, path, forNew }) => remote.test(host, path, forNew),
    'remote.browse': ({ host, path }) => remote.browse(host, path),
    'remote.open': ({ host, path }) => remote.open(host, path),
    'remote.status': () => remote.status(),
    'git.untrusted': ({ workspaceId }) => gitTrust.list(workspaceId),
    'git.answerUntrusted': ({ workspaceId, ids, how }) => gitTrust.answer(workspaceId, ids, how),
    'remote.retry': ({ host }) => remote.retry(host),
    'remote.connect': ({ host }) => remote.connect(host),
    'remote.disconnect': ({ host }) => remote.disconnect(host),
    'remote.reconnect': ({ host }) => remote.reconnect(host),
    'remote.check': ({ host }) => remote.check(host),
    'remote.terminalFolder': ({ host }) => remote.terminalFolder(host),
    'remote.prompts': () => remote.signInPrompts(),
    'remote.answer': ({ id, answer }) => remote.answer(id, answer),
    'workspace.list': () => workspaces.list(),
    'folder.look': ({ host, path }) => folders.look(host, path),
    'folder.check': ({ host, parent, name }) => folders.check(host, parent, name),
    'folder.create': ({ host, parent, name }) => folders.create(host, parent, name),
    'folder.makeRepository': ({ host, path, commitFiles }) => folders.makeRepository(host, path, commitFiles),
    'workspace.open': ({ path }) => workspaces.open(path),
    'workspace.relocate': ({ workspaceId, path }) => workspaces.relocate(workspaceId, path),
    'workspace.remove': ({ workspaceId }) => {
      workspaces.remove(workspaceId);
      remote.forgetUnused(); // hunt 7: the connection of a host no workspace uses any more ends
      sessions.refreshInbox();
      return { ok: true };
    },
    'workspace.setupFile': async ({ workspaceId }) => {
      const res = await readWorkspaceConfig(workspaceRoot(workspaceId));
      return { exists: res.exists, content: res.raw };
    },
    'settings.get': ({ key }) => ({ value: repos.settings.raw(key) }),
    'settings.set': ({ key, value }) => {
      if (/^(rules|commands|checks|sync|board|mcp|envsets|lessons|sensitive|baseline|turnSearch|bulk|landings|bench|reviewBudget)\./.test(key) || key === 'pullRequests' || key === REVIEW_SESSIONS_KEY) throw new RpcError('invalid', 'This setting has its own request (rules.save or commands.save).');
      // PL-16: the stay-awake setting is checked like every IPC payload; main re-decides the hold at once.
      if (key === STAY_AWAKE_SETTING) {
        const parsed = StayAwakeSettings.safeParse(value);
        if (!parsed.success) throw new RpcError('invalid', 'The stay-awake setting is not valid.');
        repos.settings.set(key, parsed.data);
        bus.emit('awake.setting', parsed.data);
        return { ok: true };
      }
      // HI-05: settings the host reads and trusts are checked against their schema (limits, toggles, ...).
      const checked = parseSetting(key, value);
      if (!checked.ok) throw new RpcError('invalid_payload', `The setting ${key} was not saved: ${checked.message}`);
      repos.settings.set(key, checked.value);
      if (key === KEEP_COMMAND_OUTPUT_SETTING && checked.value === false) repos.history.forgetOutput(); // SM-11: off means none is kept
      bus.emit('settings.changed', { key });
      if (key.startsWith('sandbox.')) void containment.status(true);
      if (key.startsWith('remote.')) remote.settingsChanged(); // HI-17: a shorter maximum wait applies now
      if (key === GITHUB_CHECK_SETTING) reviewRequests.settingsChanged(); // AP-16: the new check period applies now
      if (key === ATTENTION_WINDOW_SETTING) attention.settingChanged(); // AP-17: off delivers what is held; a new period times from now
      return { ok: true };
    },
    'agents.status': ({ refresh, workspaceId }) => agentsOf(workspaceId, refresh),
    'agents.installPlans': () => installer.plans(),
    'agents.install': ({ agentId }) => installer.install(agentId),
    'agents.installStates': () => installer.list(),
    'containment.status': ({ refresh }) => containment.status(refresh),
    'rules.list': ({ workspaceId }) => {
      workspaceRoot(workspaceId);
      return sessions.rules(workspaceId);
    },
    'rules.save': ({ workspaceId, rules }) => {
      workspaceRoot(workspaceId);
      const previous = sessions.rules(workspaceId);
      repos.settings.set(rulesKey(workspaceId), rules);
      ruleAdvice.stamp(workspaceId, previous, rules);
      repos.audit.append({ workspaceId, sessionId: null, actor: 'user', action: 'rules.saved', detail: { rules } });
      return { ok: true };
    },
    'rules.advice': ({ workspaceId }) => {
      workspaceRoot(workspaceId);
      return ruleAdvice.advice(workspaceId);
    },
    'rules.rehearse': ({ workspaceId, rule }) => {
      workspaceRoot(workspaceId);
      return ruleAdvice.rehearse(workspaceId, rule);
    },
    'rules.adopt': ({ workspaceId, key, rule }) => {
      workspaceRoot(workspaceId);
      ruleAdvice.adopt(workspaceId, key, rule);
      return { ok: true };
    },
    'rules.dismissSuggestion': ({ workspaceId, key, forever }) => {
      workspaceRoot(workspaceId);
      ruleAdvice.dismiss(workspaceId, key, forever);
      return { ok: true };
    },
    'lessons.list': ({ workspaceId }) => {
      if (workspaceId) workspaceRoot(workspaceId);
      return lessons.list(workspaceId);
    },
    'lessons.save': ({ workspaceId, lessons: list }) => {
      if (workspaceId) workspaceRoot(workspaceId);
      lessons.save(workspaceId, list);
      return { ok: true };
    },
    'lessons.advice': ({ workspaceId }) => {
      workspaceRoot(workspaceId);
      return lessons.advice(workspaceId);
    },
    'lessons.adopt': ({ workspaceId, key, lesson }) => {
      if (workspaceId) workspaceRoot(workspaceId);
      return lessons.adopt(workspaceId, key, lesson);
    },
    'lessons.dismiss': ({ workspaceId, key, forever }) => {
      workspaceRoot(workspaceId);
      lessons.dismiss(workspaceId, key, forever);
      return { ok: true };
    },
    'lessons.rehearse': ({ workspaceId, pattern }) => {
      workspaceRoot(workspaceId);
      return lessons.rehearse(workspaceId, pattern);
    },
    'lessons.writeFiles': ({ workspaceId, alsoClaude }) => lessons.writeFiles(workspaceId, alsoClaude),
    'sessions.list': ({ workspaceId }) => repos.sessions.list(workspaceId),
    'sessions.get': ({ sessionId }) => ({
      session: repos.sessions.require(sessionId),
      turns: repos.turns.list(sessionId),
      events: repos.events.list(sessionId),
      queued: sessions.queued(sessionId),
      queueHeld: sessions.queueHeld(sessionId),
      connecting: sessions.connectingSince(sessionId),
    }),
    'sessions.brief': ({ sessionId }) => ({ session: repos.sessions.require(sessionId), turns: repos.turns.list(sessionId), queued: sessions.queued(sessionId), queueHeld: sessions.queueHeld(sessionId), connecting: sessions.connectingSince(sessionId) }),
    'sessions.open': ({ sessionId }) => {
      const session = repos.sessions.require(sessionId);
      let opened = conversations.open(sessionId, sessions.streaming(sessionId));
      // WA-12: no agent process, so nothing it started still runs: an end nobody saw (ADE was closed) is recorded now.
      const running = subagentCounts(opened.view.subagents).running + backgroundCounts(opened.view.background).running;
      if (running && !sessions.isLive(sessionId) && !sessions.connectingSince(sessionId) && backgroundWatch.settle(sessionId)) {
        opened = conversations.open(sessionId, sessions.streaming(sessionId));
      }
      return { session, turns: repos.turns.list(sessionId), queued: sessions.queued(sessionId), queueHeld: sessions.queueHeld(sessionId), connecting: sessions.connectingSince(sessionId), opened };
    },
    'sessions.items': ({ sessionId, keys }) => (repos.sessions.require(sessionId), conversations.items(sessionId, keys)),
    'observe.recent': ({ workspaceId }) => recentStream(repos.events, workspaceId),
    'sessions.deleteEnded': async ({ workspaceId, sessionIds }) => {
      const workspace = repos.workspaces.get(workspaceId);
      if (!workspace) throw new RpcError('not_found', 'Unknown workspace');
      const deleted = repos.sessions.deleteEnded(workspaceId, sessionIds);
      // ADE's own refs for those sessions (turn checkpoints, in-place snapshots). The audit log keeps its record.
      for (const id of deleted) {
        const refs = await git(['for-each-ref', '--format=%(refname)', `refs/ade/checkpoints/${id}/`, `refs/ade/snapshots/${id}`], { cwd: workspace.rootPath }).catch(() => '');
        for (const ref of refs.split(/\s+/).filter(Boolean)) await git(['update-ref', '-d', ref], { cwd: workspace.rootPath }).catch(() => undefined);
      }
      if (deleted.length) repos.audit.append({ workspaceId, sessionId: null, actor: 'user', action: 'sessions.deleted', detail: { count: deleted.length } });
      return { deleted };
    },
    'sessions.cliList': async ({ workspaceId }) => {
      const workspace = repos.workspaces.get(workspaceId);
      if (!workspace) throw new RpcError('not_found', 'Unknown workspace');
      // SR-10: conversations started in each agent's own CLI in this repository. Ones ADE already continued are left out.
      const known = new Set(repos.sessions.list(workspaceId).flatMap((s) => sessions.agentSessions(s.id)));
      const baseEnv = { ...process.env, ADE_FAKE_STATE_DIR: paths.fakeAgentState };
      // HI-17: in a remote workspace the agents are asked on that machine, through its connection.
      const wrapper = workspace.remote ? (await remote.ready(workspace), remote.paths(workspace)) : undefined;
      const real = wrapper ? (p: string) => p : realPath;
      // A conversation in a subfolder or another worktree of the repository belongs to it too (ADE's own are known).
      // Paths are compared as the workspace's machine compares them: a remote one is not Windows (HI-17).
      const platform = wrapper ? remote.platform(workspace) : process.platform;
      const worktrees = worktreePaths(await git(['worktree', 'list', '--porcelain'], { cwd: workspace.rootPath }).catch(() => ''))
        .map((p) => (wrapper ? wrapper.toHostPath(p) : p))
        .map(real);
      const results = await Promise.all(
        [...runtimes.values()].map(async (rt) => {
          try {
            if (wrapper && rt.id !== 'fake') await remote.checkAgent(workspace, rt);
            const listed = await rt.listSessions(workspace.rootPath, baseEnv, wrapper && (await remote.wrapper(workspace, rt)));
            // Rule 6: an installed agent that does not advertise `session/list` (Gemini CLI) is named as not supported.
            if (listed === null && (await rt.launchable()).ok) return { sessions: [], problem: { agentId: rt.id, message: 'Not supported: it does not list its conversations over ACP.' } };
            const sessions = (listed ?? []).flatMap((x) => {
              if (known.has(x.sessionId)) return [];
              const where = placeIn(real(x.cwd), real(workspace.rootPath), worktrees, platform);
              return [{ agentId: rt.id, ...x, ...(where ? { where } : {}), ...(where === undefined ? { outside: true, where: wrapper ? wrapper.toAgentPath(x.cwd) : x.cwd } : {}) }];
            });
            return { sessions, problem: null };
          } catch (err) {
            return { sessions: [], problem: { agentId: rt.id, message: (err as Error).message.slice(0, 300) } };
          }
        }),
      );
      const all = results.flatMap((r) => r.sessions).sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
      return { sessions: all, problems: results.flatMap((r) => (r.problem ? [r.problem] : [])) };
    },
    'sessions.create': async (input) => {
      const session = await sessions.create(input, { reviewHold: true }); // PL-21: the review budget may hold it
      // PL-15: Territory's "Start session here" fences the new session to the forecast's patterns.
      if (input.fence?.length) await fences.set(session.id, input.fence, false);
      // The composer keeps the method the session started with.
      if (input.reasoning) repos.settings.set(`composer.${session.id}`, { mode: 'chat', reasoning: input.reasoning });
      if (input.reviewOf) reviewStart.started(input.reviewOf, session.id);
      return session;
    },
    'sessions.prompt': async ({ sessionId, content, origin }) => {
      loopRuns.guardPrompt(sessionId);
      await sessions.prompt(sessionId, content, origin);
      return { ok: true };
    },
    'sessions.promptReasoned': async ({ sessionId, content, settings }) => {
      loopRuns.guardPrompt(sessionId);
      return reasoning.prompt(sessionId, content, settings);
    },
    'sessions.queue': async ({ sessionId, content, origin }) => ({
      id: (await sessions.prompt(sessionId, content, origin)).id,
    }),
    'sessions.unqueue': ({ sessionId, id }) => {
      sessions.unqueue(sessionId, id);
      return { ok: true };
    },
    'sessions.editQueued': ({ sessionId, id, content }) => {
      sessions.editQueued(sessionId, id, content);
      return { ok: true };
    },
    'sessions.killCommand': async ({ sessionId, terminalId }) => ({ killed: await sessions.killCommand(sessionId, terminalId) }),
    'sessions.sendQueued': async ({ sessionId }) => {
      await sessions.sendQueued(sessionId);
      return { ok: true };
    },
    'sessions.cancel': async ({ sessionId }) => {
      // Cancelling stops a reasoning run too; nothing it was preparing is sent.
      reasoning.cancel(sessionId);
      await sessions.cancelAndHold(sessionId);
      return { ok: true };
    },
    'sessions.dismissLoop': ({ sessionId }) => {
      loops.dismiss(sessionId);
      return { ok: true };
    },
    'sessions.acknowledgeReceipt': ({ sessionId, turnId }) => {
      receipts.acknowledge(sessionId, turnId);
      return { ok: true };
    },
    'sessions.interrupt': async ({ sessionId, content }) => {
      loopRuns.guardPrompt(sessionId);
      await sessions.interrupt(sessionId, content);
      return { ok: true };
    },
    'sessions.answerQuestion': ({ sessionId, requestId, answers, skip }) => {
      sessions.questions.answer(sessionId, requestId, answers, skip);
      return { ok: true };
    },
    'sessions.setAutoAnswers': ({ sessionId, enabled }) => {
      repos.sessions.require(sessionId);
      sessions.questions.setAutoAnswers(sessionId, enabled);
      return { ok: true };
    },
    'sessions.answerPermission': ({ sessionId, requestId, optionId, note, fullAccess }) => {
      sessions.answerPermission(sessionId, requestId, optionId, note, fullAccess);
      return { ok: true };
    },
    'sessions.sendPlanComments': ({ sessionId, requestId, comments }) => {
      sessions.sendPlanComments(sessionId, requestId, comments);
      return { ok: true };
    },
    'sessions.setMode': async ({ sessionId, modeId }) => {
      await sessions.setMode(sessionId, modeId);
      return { ok: true };
    },
    'sessions.setOption': async ({ sessionId, optionId, value }) => {
      await sessions.setOption(sessionId, optionId, value);
      return { ok: true };
    },
    'sessions.setIdentity': async (input) => sessions.setIdentity(input),
    'sessions.changes': ({ sessionId, turnIndex, repo }) => {
      if (repo === undefined) return review.changes(sessionId, turnIndex);
      if (turnIndex !== null) throw new RpcError('invalid', 'A linked repository is reviewed across all turns.');
      return linked.changes(sessionId, repo);
    },
    'subagents.cliTranscript': ({ cwd }) => {
      knownFolder(cwd);
      return readCliTranscript(cwd);
    },
    'background.output': (input) => {
      // The path is the one the agent reported for this task, never one the renderer sends.
      let events;
      let worktree: string | null;
      if (input.source === 'session') {
        events = repos.events.listOfTypes(input.sessionId, ['tool.call', 'tool.update', 'background.task']);
        worktree = repos.sessions.get(input.sessionId)?.worktreePath ?? null;
      } else {
        knownFolder(input.cwd);
        const t = readCliTranscript(input.cwd);
        events = t.status === 'found' ? t.events : [];
        worktree = input.cwd;
      }
      const task = deriveBackground(events).byId[input.toolCallId];
      if (!task) return { status: 'none' as const, reason: 'ADE does not know this background task.' };
      if (!task.outputPath) return { status: 'none' as const, reason: 'The agent did not say where this task writes its output.' };
      if (!outputReadable(task.outputPath, worktree)) return { status: 'none' as const, reason: 'The output file is outside the temp folder and the worktree, so ADE does not read it.' };
      return readTaskOutput(task.outputPath);
    },
    'sessions.diff': ({ sessionId, path, turnIndex, repo }) => {
      if (repo === undefined) return review.diff(sessionId, path, turnIndex);
      if (turnIndex !== null) throw new RpcError('invalid', 'A linked repository is reviewed across all turns.');
      return linked.diff(sessionId, repo, path);
    },
    'sessions.undoTurn': async ({ sessionId, turnIndex }) => {
      await review.undoTurn(sessionId, turnIndex);
      return { ok: true };
    },
    'sessions.land': async ({ sessionId, mode, files: selected, message, repo }) => {
      const how = repo === undefined ? await review.land(sessionId, mode, selected, message) : await linked.land(sessionId, repo, mode, selected, message);
      return { ok: true, how };
    },
    'sessions.discard': ({ sessionId }) => endSession(sessionId),
    'sessions.links': ({ sessionId }) => linked.view(sessionId),
    'sessions.landAllCheck': ({ sessionId, mode }) => linked.check(sessionId, mode),
    'sessions.landAll': ({ sessionId, mode, message }) => linked.landAll(sessionId, mode, message),
    'sessions.close': ({ sessionId }) => endSession(sessionId),
    'sessions.protocol': ({ sessionId }) => sessions.protocol(sessionId),
    'sessions.compare': (input) => sessions.compare(input),
    'sessions.handOff': async ({ sessionId, agentId, note }) => {
      const handed = await sessions.handOff(sessionId, agentId, note);
      quota.handedOff(sessionId);
      return handed;
    },
    'sessions.detach': ({ sessionId }) => sessions.detach(sessionId),
    // SM-23
    'sessions.fromTerminal': (from) =>
      continueFromTerminal(from, { repos, sessions, list: conversationsKept }),
    'sessions.checkFromTerminal': async (from) => {
      await checkFromTerminal(from, { repos, list: conversationsKept });
      return { ok: true };
    },
    'sessions.retryStart': ({ sessionId }) => sessions.retryStart(sessionId),
    'sessions.slots': () => sessions.slots(),
    'sessions.overlaps': ({ workspaceId }) => sessions.overlaps(workspaceId),
    'sessions.baseStatus': ({ sessionId }) => branches.baseStatus(sessionId),
    'sessions.rebase': ({ sessionId, askAgent }) => branches.rebase(sessionId, askAgent),
    'sessions.pullRequest': ({ sessionId, ...input }) => pullRequests.open(sessionId, input),
    'sessions.pullRequestStatus': ({ sessionId }) => pullRequests.status(sessionId),
    'sessions.pushUpdate': async ({ sessionId, message }) => {
      await pullRequests.pushUpdate(sessionId, message);
      return { ok: true };
    },
    'sessions.sendReviewComments': ({ sessionId }) => pullRequests.sendReviewComments(sessionId),
    'sessions.sendFailedChecks': ({ sessionId }) => pullRequests.sendFailedChecks(sessionId),
    'pullRequests.board': ({ workspaceId, refresh }) => {
      workspaceRoot(workspaceId);
      return pullRequestBoard.board(workspaceId, refresh);
    },
    'pullRequests.checksPreview': ({ sessionId }) => pullRequestBoard.checksPreview(sessionId),
    'pullRequests.sendChecks': ({ sessionId, head, names, prompt }) => pullRequestBoard.sendChecks(sessionId, head, names, prompt),
    'pullRequests.commentsPreview': ({ sessionId }) => pullRequestBoard.commentsPreview(sessionId),
    'pullRequests.sendComments': ({ sessionId, ids, prompt }) => pullRequestBoard.sendComments(sessionId, ids, prompt),
    'pullRequests.remoteCommits': ({ sessionId }) => pullRequestBoard.remoteCommits(sessionId),
    'pullRequests.bringIn': ({ sessionId }) => pullRequestBoard.bringIn(sessionId),
    'pullRequests.markReady': async ({ sessionId }) => {
      await pullRequestBoard.markReady(sessionId);
      return { ok: true };
    },
    'pullRequests.mergePreview': ({ sessionId }) => pullRequestBoard.mergePreview(sessionId),
    'pullRequests.merge': async ({ sessionId, method, head }) => {
      sentinel.refuseMerge(pullRequestBoard.urlOf(sessionId), sessionId); // CO-17
      await pullRequestBoard.merge(sessionId, method, head);
      return { ok: true };
    },
    'sync.settings': ({ workspaceId }) => {
      workspaceRoot(workspaceId);
      return sync.settings(workspaceId);
    },
    'sync.save': ({ workspaceId, settings }) => {
      workspaceRoot(workspaceId);
      sync.save(workspaceId, settings);
      repos.audit.append({ workspaceId, sessionId: null, actor: 'user', action: 'sync.saved', detail: { settings } });
      return { ok: true };
    },
    'connectors.shortcutStates': async () => {
      if (!config.shortcut && !credentials.get('shortcut')) throw new RpcError('not_connected', 'Connect Shortcut first.');
      return (await shortcutActions.workflowStates()).map(({ id, name, type }) => ({ id, name, type }));
    },
    'board.settings': ({ workspaceId }) => {
      workspaceRoot(workspaceId);
      return sync.boardSettings(workspaceId);
    },
    'board.save': ({ workspaceId, settings }) => {
      workspaceRoot(workspaceId);
      sync.saveBoard(workspaceId, settings);
      return { ok: true };
    },
    'board.get': ({ workspaceId }) => {
      workspaceRoot(workspaceId);
      return sync.board(workspaceId);
    },
    'board.repositories': ({ workspaceId }) => sync.boardRepositories(workspaceRoot(workspaceId)),
    'board.projects': ({ repo }) => sync.boardProjects(repo),
    'mcp.personal': () => ({ yaml: mcp.personalYaml() }),
    'mcp.savePersonal': async ({ yaml }) => {
      mcp.savePersonalYaml(yaml);
      return { ok: true };
    },
    'mcp.list': ({ workspaceId }) => mcp.list(workspaceId),
    'mcp.save': async ({ original, server }) => {
      mcp.save(original, server);
      return { ok: true };
    },
    'mcp.remove': async ({ name }) => {
      mcp.remove(name);
      return { ok: true };
    },
    'mcp.setEnabled': async ({ workspaceId, source, name, enabled }) => {
      mcp.setEnabled(workspaceId, source, name, enabled);
      return { ok: true };
    },
    'mcp.check': ({ workspaceId, source, name }) => mcp.check(workspaceId, source, name),
    'sessions.draftCommitMessage': async ({ sessionId, hint }) => {
      const reply = await sessions.ask(
        sessionId,
        [
          'Write a commit message for the changes in this worktree: a subject line of at most 72 characters in the imperative mood, a blank line, then a short body saying why. Reply with the message only. Do not change any files.',
          hint?.trim() ?? '',
        ]
          .filter(Boolean)
          .join('\n\n'),
      );
      return { message: cleanCommitMessage(reply) };
    },
    'sessions.reviewAssist': ({ sessionId, agentId, focus }) => assistant.run(sessionId, agentId, focus),
    'sessions.reviewAssessment': ({ sessionId }) => assistant.assessment(sessionId),
    'sessions.reviewProgress': ({ sessionId }) => review.progress(sessionId),
    'sessions.markReviewed': ({ sessionId, files }) => review.markReviewed(sessionId, files),
    'sessions.unmarkReviewed': ({ sessionId, paths }) => review.unmarkReviewed(sessionId, paths),
    'sessions.diffSinceReviewed': ({ sessionId, path }) => review.diffSinceReviewed(sessionId, path),
    'sessions.trace': ({ sessionId, path }) => trace.trace(sessionId, path),
    'sessions.traceDetail': ({ sessionId, turnIndex, toolCallId }) => trace.detail(sessionId, turnIndex, toolCallId),
    'sessions.changesByPrompt': ({ sessionId }) => trace.changesByPrompt(sessionId),
    // HI-21
    'sessions.digest': ({ sessionId }) => sessionDigest({ repos, trace, userData: config.userData }, sessionId),
    'checks.settings': ({ workspaceId }) => {
      workspaceRoot(workspaceId);
      return checks.settings(workspaceId);
    },
    'checks.saveSettings': ({ workspaceId, settings }) => {
      workspaceRoot(workspaceId);
      checks.save(workspaceId, settings);
      return { ok: true };
    },
    'checks.run': ({ sessionId }) => checks.run(sessionId),
    'instructions.status': ({ workspaceId }) => instructionStatus(workspaceRoot(workspaceId)),
    'history.sessions': ({ workspaceId, query }) => searchSessions(repos, query, workspaceId),
    'audit.export': ({ workspaceId }) => {
      const ws = repos.workspaces.get(workspaceId);
      if (!ws) throw new RpcError('not_found', 'Unknown workspace');
      const worktrees = repos.sessions.list(workspaceId).map((s) => s.worktreePath).filter((p): p is string => !!p && p !== ws.rootPath);
      repos.audit.append({ workspaceId, sessionId: null, actor: 'user', action: 'audit.exported', detail: {} });
      return {
        fileName: `ade-audit-${ws.name.replace(/[^\w.-]+/g, '-')}-${new Date().toISOString().slice(0, 10)}.json`,
        content: exportAudit(repos.audit.exportAll(workspaceId), { workspace: ws.rootPath, userData: config.userData, worktrees }),
      };
    },
    'lsp.open': ({ path, text }) => lsp.open(path, text),
    'lsp.change': ({ path, text }) => {
      lsp.change(path, text);
      return { ok: true };
    },
    'lsp.close': ({ path }) => {
      lsp.close(path);
      return { ok: true };
    },
    'lsp.diagnostics': ({ path }) => lsp.diagnostics(path),
    'lsp.hover': ({ path, line, character }) => lsp.hover(path, line, character),
    'lsp.definition': ({ path, line, character }) => lsp.definition(path, line, character),
    'screenshots.read': async ({ file }) => ({ dataUrl: `data:image/png;base64,${(await readFile(join(screenshotsDir, file))).toString('base64')}` }),
    'scratch.prepare': ({ language, code }) => scratch.prepare(language, code),
    'scratch.write': ({ extension, content }) => scratch.write(extension, content),
    'envSets.list': ({ workspaceId }) => {
      workspaceRoot(workspaceId);
      return repos.settings.get(`envsets.${workspaceId}`, []);
    },
    'envSets.save': ({ workspaceId, sets }) => {
      workspaceRoot(workspaceId);
      // Secret values never reach the host: only names and plain values are stored here.
      repos.settings.set(`envsets.${workspaceId}`, sets.map((s) => ({ ...s, vars: s.vars.map((v) => (v.secret ? { ...v, value: '' } : v)) })));
      return { ok: true };
    },
    'history.record': (command) => {
      repos.history.record(command, readSetting(KEEP_COMMAND_OUTPUT_SETTING, repos.settings.raw(KEEP_COMMAND_OUTPUT_SETTING), true));
      return { ok: true };
    },
    'history.search': async (input) => {
      const { found: commands, more: commandsMore } = repos.history.byCommand(input);
      const { found: outputs, more: outputsMore } = repos.history.byOutput(input);
      // SM-11: then the shells' saved history (what was typed before ADE or outside it), which knows no terminal or exit code.
      const known = new Set(commands.map((e) => e.command));
      const saved = input.terminalId || input.failed ? [] : (await shellHistory.search(input.query).catch(() => [])).filter((e) => !known.has(e.command) && (known.add(e.command), true));
      return { commands, commandsMore, outputs, outputsMore, saved };
    },
    'history.output': ({ id }) => repos.history.output(id),
    'history.forgetOutput': ({ terminalId }) => {
      repos.history.forgetOutput(terminalId);
      return { ok: true };
    },
    'history.clear': ({ workspaceId, commands }) => ({ deleted: repos.history.clear(workspaceId, commands) }),
    'problems.record': ({ workspaceId, sessionId, commandKey, exitCode, turnCount, cut, problems }) => {
      const previous = repos.problems.latest(workspaceId, sessionId, commandKey);
      const checkout = sessionId ? repos.problems.latest(workspaceId, null, commandKey) : null;
      // A command that never had a problem (ls, git status) leaves no rows.
      if (problems.length || previous) repos.problems.record({ workspaceId, sessionId, commandKey, exitCode, turnCount, cut, problems });
      return { previous, checkout };
    },
    'terminal.draftCommand': async ({ agentId, question, cwd, shell }) => {
      const where = files.assertAllowed(cwd);
      const runtime = runtimes.get(agentId);
      if (!runtime) throw new RpcError('agent_unavailable', `Agent ${agentId} is not available`);
      // A session worktree keeps its sandbox; the drafting agent runs read-only either way.
      const session = repos.workspaces.list().flatMap((w) => repos.sessions.list(w.id)).find((s) => s.worktreePath === cwd && s.containment !== 'none');
      const ws = session ? repos.workspaces.get(session.workspaceId) : null;
      const wrapper = session && ws ? await sessions.sandbox?.wrapperFor(session, ws.rootPath) : null;
      const lang = /pwsh|powershell/i.test(shell) ? 'powershell' : 'bash';
      const reply = await askOnce(runtime, {
        cwd: where,
        prompt: [
          `Reply with exactly one ${shell} command for ${process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'macOS' : 'Linux'} that does what the request below asks, in a \`\`\`${lang} code block, then one sentence on what it does. Do not run it and do not change any file.`,
          question,
        ].join('\n\n'),
        baseEnv: { ...process.env, ADE_FAKE_STATE_DIR: paths.fakeAgentState },
        wrapper: wrapper ?? null,
        timeoutMs: 3 * 60_000,
        timeoutMessage: 'The agent did not draft a command in time.',
      });
      return { command: draftedCommand(reply), reply: reply.trim() };
    },
    'files.readImage': ({ path }) => files.readImage(path),
    'composer.get': ({ sessionId }) => {
      repos.sessions.require(sessionId);
      const parsed = ComposerState.safeParse(repos.settings.raw(`composer.${sessionId}`));
      return parsed.success ? parsed.data : null;
    },
    'composer.save': ({ sessionId, state }) => {
      repos.sessions.require(sessionId);
      repos.settings.set(`composer.${sessionId}`, state);
      return { ok: true };
    },
    'git.graph': ({ workspaceId, limit, remotes }) => gitGraph(workspaceRoot(workspaceId), repos.sessions.list(workspaceId), { limit, remotes }),
    'git.commit': ({ workspaceId, hash }) => commitDetail(workspaceRoot(workspaceId), hash),
    'git.commitDiff': ({ workspaceId, hash, path, oldPath }) => commitDiff(workspaceRoot(workspaceId), hash, path, oldPath),
    // HI-18
    'git.state': ({ workspaceId, worktree }) => gitOps.state(workspaceId, worktree),
    'git.run': ({ workspaceId, worktree, op }) => gitOps.run(workspaceId, worktree, op),
    'git.cancel': async ({ workspaceId }) => gitOps.cancel(workspaceId),
    'git.undo': ({ workspaceId, worktree, id }) => gitOps.undo(workspaceId, worktree, id),
    'git.history': async ({ workspaceId }) => gitOps.listHistory(workspaceId),
    'git.workingDiff': ({ workspaceId, worktree, path, oldPath, staged }) => gitOps.workingDiff(workspaceId, worktree, path, oldPath, staged),
    'git.forecast': ({ workspaceId, worktree, action, rev }) => gitOps.forecast(workspaceId, worktree, action, rev),
    'git.rebasePlan': ({ workspaceId, worktree, from }) => gitOps.rebasePlan(workspaceId, worktree, from),
    'git.reflog': ({ workspaceId, worktree, ref }) => gitOps.reflog(workspaceId, worktree, ref),
    'git.search': ({ workspaceId, worktree, text, by }) => gitOps.search(workspaceId, worktree, text, by),
    'git.compare': ({ workspaceId, worktree, from, to }) => gitOps.compare(workspaceId, worktree, from, to),
    'git.rangeDiff': ({ workspaceId, worktree, from, to, path, oldPath }) => gitOps.rangeDiff(workspaceId, worktree, from, to, path, oldPath),
    'git.blame': ({ workspaceId, worktree, rev, path }) => gitOps.blame(workspaceId, worktree, rev, path),
    'git.patch': ({ workspaceId, worktree, hash }) => gitOps.patch(workspaceId, worktree, hash),
    'telegram.status': () => telegram.status(),
    'telegram.setEnabled': ({ enabled }) => {
      const st = telegram.status();
      if (enabled && (!st.tokenStored || !st.passwordSet)) throw new RpcError('not_configured', 'Save the bot token and a password first.');
      return telegram.setEnabled(enabled);
    },
    'telegram.test': async () => {
      const st = telegram.status();
      if (!st.enabled) throw new RpcError('disabled', 'Turn Telegram notifications on first.');
      if (!st.chats) throw new RpcError('no_chats', 'No chat is signed in. Send /auth and the password to the bot first.');
      return { sent: await telegram.notify('Test notification', 'Telegram notifications from ADE work.') };
    },
    // SM-22: an agent CLI in a smart terminal finished. Like every CO-12 notification, nothing is sent while Telegram is off.
    'telegram.terminalAlert': async (a) => {
      if (!telegram.status().enabled) return { sent: 0 };
      const session = a.sessionId ? repos.sessions.get(a.sessionId) : null;
      const workspaceId = a.workspaceId ?? session?.workspaceId ?? null;
      const ws = workspaceId ? repos.workspaces.get(workspaceId) : null;
      const { title, body } = terminalAlertText({ cliLabel: AGENT_LABELS[a.cli], outcome: a.outcome, exitCode: a.exitCode, durationMs: a.durationMs, terminalTitle: a.terminalTitle, workspace: ws?.name ?? null, session: maybeTitle(session) ?? null });
      return { sent: await telegram.notify(title, body) };
    },
    'promptBoard.get': ({ workspaceId }) => {
      workspaceRoot(workspaceId);
      const stored = PromptBoxes.safeParse(repos.settings.raw(`promptBoard.${workspaceId}`));
      if (stored.success) return stored.data;
      // Boards used to belong to one session: the newest session that had boxes seeds the workspace's board.
      for (const s of [...repos.sessions.list(workspaceId)].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
        const old = PromptBoxes.safeParse((repos.settings.raw(`composer.${s.id}`) as { boxes?: unknown } | null)?.boxes);
        if (old.success && old.data.length) return old.data;
      }
      return [];
    },
    'promptBoard.save': ({ workspaceId, boxes }) => {
      workspaceRoot(workspaceId);
      repos.settings.set(`promptBoard.${workspaceId}`, boxes);
      return { ok: true };
    },
    'layout.get': async ({ workspaceId }) => {
      workspaceRoot(workspaceId);
      try {
        const parsed = TerminalLayout.safeParse(JSON.parse(await readFile(join(config.userData, 'layouts', `${workspaceId}.json`), 'utf8')));
        return parsed.success ? parsed.data : null;
      } catch {
        return null;
      }
    },
    'layout.save': async ({ workspaceId, layout }) => {
      workspaceRoot(workspaceId);
      await mkdir(join(config.userData, 'layouts'), { recursive: true });
      // Hunt 7: scrollback holds whatever was typed and printed (an exported token, a password on a command line); it is
      // kept on disk, so secrets are masked here, for every writer of the layout.
      const masked = { ...layout, terminals: layout.terminals.map((t) => ({ ...t, scrollback: redactCommand(t.scrollback) })) };
      await writeFile(join(config.userData, 'layouts', `${workspaceId}.json`), JSON.stringify(masked));
      return { ok: true };
    },
    'checks.results': ({ sessionId }) => checks.last(sessionId),
    'commands.list': ({ workspaceId }) => {
      workspaceRoot(workspaceId);
      return repos.settings.get(`commands.${workspaceId}`, []);
    },
    'commands.save': ({ workspaceId, commands }) => {
      workspaceRoot(workspaceId);
      repos.settings.set(`commands.${workspaceId}`, commands);
      return { ok: true };
    },
    'inbox.list': () => sessions.inbox(),
    'inbox.dismissAll': () => ({ dismissed: sessions.dismissInbox() }),
    'github.squashMerge': async ({ url }) => {
      sentinel.refuseMerge(url); // CO-17
      await reviewRequests.squashMerge(url);
      return { ok: true };
    },
    'github.watchStatus': async ({ recheck }) => {
      if (recheck) await reviewRequests.poll();
      return reviewRequests.status();
    },
    'github.dismissReview': ({ url }) => {
      reviewRequests.dismiss(url);
      return { ok: true };
    },
    // CO-17
    'sentinel.view': () => sentinel.view(),
    'sentinel.repos': () => sentinel.repos(),
    'sentinel.projects': () => sentinel.projects(),
    'sentinel.items': (from) => sentinel.items(from),
    'sentinel.lookup': ({ url }) => sentinel.lookup(url),
    'sentinel.homes': ({ repo }) => sentinel.homes(repo),
    'sentinel.watch': ({ item, workspaceId }) => sentinel.watch(item, workspaceId),
    'sentinel.unwatch': async ({ id, now }) => {
      const stopping = await sentinel.unwatch(id, now);
      return { stopping };
    },
    'sentinel.poll': async ({ id }) => {
      await sentinel.poll(id);
      return sentinel.view();
    },
    'sentinel.held': async ({ id, action }) => {
      await sentinel.held(id, action);
      return { ok: true };
    },
    'sentinel.push': ({ id, message }) => sentinel.push(id, message),
    'sentinel.activity': (query) => sentinel.activity(query),
    // AP-15
    'notices.list': () => notices.list(),
    'notices.delete': ({ ids }) => {
      notices.remove(ids);
      noticesChanged();
      return { ok: true as const };
    },
    'notices.seen': ({ ids }) => {
      notices.seen(ids);
      noticesChanged();
      return { ok: true as const };
    },
    // AP-17
    'attention.status': () => attention.status(),
    'attention.deliver': () => attention.deliverNow(),
    'sessions.connect': ({ sessionId }) => {
      sessions.connect(sessionId);
      return { ok: true as const };
    },
    'sessions.viewing': ({ sessionIds }) => {
      viewing = new Set(sessionIds);
      return { ok: true as const };
    },
    'github.reviewPull': ({ url }) => reviewStart.pull(url),
    'github.prepareReview': ({ url, workspaceId, headSha, base }) => reviewStart.prepare(url, workspaceId, headSha, base),
    'files.list': ({ root }) => files.list(root),
    'files.attachable': ({ sessionId, scope }) => files.attachable(sessionId, scope),
    'files.attachment': ({ path, pictures }) => files.attachment(path, pictures),
    'files.read': ({ path }) => files.read(path),
    'files.write': ({ path, content, expectedMtimeMs, sessionId }) =>
      files.write(path, content, expectedMtimeMs, sessionId),
    'runs.configs': async ({ workspaceId }) => {
      // CR-16: detected configurations the user deleted stay hidden; detection would otherwise bring them back.
      const hidden = new Set(hiddenRunConfigs(workspaceId));
      const detected = (await detectRunConfigs(workspaceRoot(workspaceId))).filter((c) => !hidden.has(runConfigKey(c)));
      repos.runs.replaceDetected(workspaceId, detected);
      return repos.runs.configs(workspaceId);
    },
    'runs.deleteConfig': async ({ workspaceId, id }) => {
      const config = repos.runs.config(workspaceId, id);
      if (!config) throw new RpcError('not_found', 'That configuration no longer exists.');
      repos.runs.deleteConfig(workspaceId, id);
      if (config.source === 'user') return { removed: 'deleted' as const };
      repos.settings.set(`runs.hiddenDetected.${workspaceId}`, [...new Set([...hiddenRunConfigs(workspaceId), runConfigKey(config)])]);
      return { removed: 'hidden' as const };
    },
    'runs.hiddenConfigs': ({ workspaceId }) => ({ count: hiddenRunConfigs(workspaceId).length }),
    'runs.restoreConfigs': ({ workspaceId }) => {
      const restored = hiddenRunConfigs(workspaceId).length;
      repos.settings.set(`runs.hiddenDetected.${workspaceId}`, []);
      return { restored };
    },
    'runs.saveConfig': (c) => repos.runs.saveUser(c),
    'runs.record': ({ workspaceId, ...run }) => {
      const ws =
        workspaceId ??
        (run.sessionId
          ? repos.sessions.get(run.sessionId)?.workspaceId
          : repos.workspaces.list().find((w) => run.worktreePath.startsWith(w.rootPath))?.id);
      const saved = repos.runs.record(run, ws ?? null);
      workflows.onRunRecorded(run, ws ?? null);
      if (run.sessionId)
        sessions.record(run.sessionId, { type: 'run.finished', runId: saved.id, exitCode: run.exitCode });
      return saved;
    },
    'runs.history': ({ workspaceId }) => repos.runs.history(workspaceId),
    'runs.delete': ({ workspaceId, runIds }) => ({ deleted: repos.runs.delete(workspaceId, runIds) }),
    'audit.list': ({ workspaceId }) => repos.audit.list(workspaceId),
    'workflows.list': ({ workspaceId }) => listWorkflows(workspaceId ? workspaceRoot(workspaceId) : null),
    'workflows.start': (input) => workflows.start(input),
    'workflows.runs': ({ workspaceId }) => workflows.list(workspaceId),
    'workflows.deleteRuns': ({ workspaceId, runIds }) => ({ deleted: repos.workflowRuns.deleteFinished(workspaceId, runIds) }),
    'workflows.get': ({ workspaceId, workflowId }) => workflows.detail(workspaceId, workflowId),
    'workflows.save': ({ workspaceId, file, definition }) => workflows.save(workspaceId, file, definition),
    'workflows.testNode': (input) => workflows.testNode(input),
    'workflows.decideGate': ({ runId, nodeId, approved }) => workflows.decideGate(runId, nodeId, approved),
    'workflows.resume': ({ runId, costLimitUsd }) => workflows.resume(runId, costLimitUsd),
    'workflows.retryFrom': ({ runId, nodeId }) => workflows.retryFrom(runId, nodeId),
    'workflows.cancel': ({ runId }) => workflows.cancel(runId),
    'skills.list': ({ workspaceId }) => skills.list(rootOrNull(workspaceId)),
    'skills.read': ({ workspaceId, id }) => skills.read(rootOrNull(workspaceId), id),
    'skills.save': ({ workspaceId, ...input }) => skills.save(rootOrNull(workspaceId), input),
    'skills.sync': ({ workspaceId, id, enabled }) => skills.sync(rootOrNull(workspaceId), id, enabled),
    'skills.draft': ({ workspaceId, agentId, name, description, fromSessionId }) => {
      // SK-04: an ordinary session drafts the skill into .ade/skills, so it is reviewed and landed like any change.
      const transcript = fromSessionId
        ? repos.events
            .list(fromSessionId)
            .flatMap((e) =>
              e.type === 'agent.message'
                ? [`Agent: ${e.text}`]
                : e.type === 'user.message'
                  ? [`User: ${e.content.map((b) => ('text' in b ? b.text : '')).join(' ')}`]
                  : [],
            )
            .join('\n\n')
            .slice(-20_000)
        : '';
      const prompt = [
        `Write an Agent Skill called ${name}.`,
        `Create the file .ade/skills/${name}/SKILL.md. Start it with YAML frontmatter that has exactly "name: ${name}" and a one-sentence "description:" saying when to use the skill, then write clear, step-by-step instructions. Put long reference material or scripts in files next to SKILL.md and link them.`,
        `What the skill is for: ${description}`,
        transcript ? `Base it on how this past session went:\n\n${transcript}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');
      return sessions.create({
        workspaceId,
        agentId,
        title: `Draft skill: ${name}`,
        prompt: [{ type: 'text', text: prompt }],
        permissionProfile: 'auto-edit',
      });
    },
    'workItems.sources': () => workItems.sources(),
    'connectors.status': ({ workspaceId }) => connectionStatus.status(rootOrNull(workspaceId)),
    'workItems.list': ({ source, query, role }) => workItems.list(source, query, role),
    'integrate.overview': ({ workspaceId }) => integrate.overview(workspaceId),
    'integrate.trial': ({ workspaceId, order, runChecks }) => integrate.trial(workspaceId, order, runChecks),
    'integrate.get': ({ trialId }) => integrate.get(trialId),
    'integrate.current': ({ workspaceId }) => integrate.current(workspaceId),
    'integrate.cancel': async ({ trialId }) => {
      await integrate.cancel(trialId);
      return { ok: true };
    },
    'integrate.resolvePrompt': ({ trialId, sessionId }) => integrate.resolvePrompt(trialId, sessionId),
    'integrate.resolve': async ({ trialId, sessionId, prompt }) => {
      await integrate.resolve(trialId, sessionId, prompt);
      return { ok: true };
    },
    'integrate.landPreview': ({ trialId }) => integrate.landPreview(trialId),
    'integrate.land': ({ trialId }) => integrate.land(trialId),
    // HI-15: sharing by export and import.
    'sharing.counts': ({ workspaceId }) => sharing.counts(workspaceId),
    'sharing.export': ({ workspaceId, kinds, workflowIds, skillIds }) =>
      sharing.export(workspaceId, kinds, { ...(workflowIds ? { workflowIds } : {}), ...(skillIds ? { skillIds } : {}) }),
    'sharing.preview': ({ workspaceId, content }) => sharing.preview(workspaceId, content),
    'sharing.import': ({ workspaceId, content, decisions }) => sharing.import(workspaceId, content, decisions),
    'fence.get': ({ sessionId, draft }) => fences.get(sessionId, draft),
    'fence.suggest': ({ sessionId }) => fences.suggest(sessionId),
    'fence.set': ({ sessionId, globs, tellAgent }) => fences.set(sessionId, globs, tellAgent),
    'fence.restore': ({ sessionId, turnId, paths }) => fences.restore(sessionId, turnId, paths),
    'baseline.get': ({ sessionId }) => baseline.get(sessionId),
    'baseline.run': ({ sessionId, configIds, force }) => baseline.run(sessionId, configIds, force),
    'baseline.cancel': async ({ sessionId }) => {
      await baseline.cancel(sessionId);
      return { ok: true as const };
    },
    'baseline.rerunHere': ({ sessionId, configId }) => baseline.rerunHere(sessionId, configId),
    'baseline.prompt': ({ sessionId }) => baseline.prompt(sessionId),
    'baseline.settings.get': ({ workspaceId }) => baseline.settings(workspaceId),
    'baseline.settings.set': ({ workspaceId, settings }) => baseline.saveSettings(workspaceId, settings),
    'worktrees.view': async ({ workspaceId, terminals }) => ({ ...(await worktrees.view(workspaceId, terminals)), warm: await warm.view(workspaceId).catch(() => null) }),
    'worktrees.warm.set': ({ workspaceId, count }) => warm.set(workspaceId, count),
    'worktrees.warm.remove': async ({ workspaceId, id }) => {
      await warm.remove(workspaceId, id);
      return { ok: true as const };
    },
    'worktrees.live': ({ workspaceId, terminals }) => worktrees.live(workspaceId, terminals),
    'worktrees.attention': async ({ workspaceId }) => ({ attention: await worktrees.attention(workspaceId) }),
    'worktrees.measure': ({ workspaceId, paths: targets }) => {
      worktrees.measure(workspaceId, targets);
      return { ok: true as const };
    },
    'worktrees.cancelMeasure': ({ workspaceId }) => {
      worktrees.cancelMeasure(workspaceId);
      return { ok: true as const };
    },
    'worktrees.slimPreview': ({ workspaceId, sessionIds, terminals }) => worktrees.slimPreview(workspaceId, sessionIds, terminals),
    'worktrees.slim': ({ workspaceId, items, terminals }) => worktrees.slim(workspaceId, items, terminals),
    'worktrees.remove': ({ workspaceId, sessionId, terminals }) => worktrees.remove(workspaceId, sessionId, terminals),
    'worktrees.stopProcess': ({ workspaceId, path, processes, terminals }) => worktrees.stopProcess(workspaceId, path, processes, terminals),
    'worktrees.removeLeftover': async ({ workspaceId, path }) => {
      await worktrees.removeLeftover(workspaceId, path);
      return { ok: true as const };
    },
    'worktrees.prune': ({ workspaceId }) => worktrees.prune(workspaceId),
    'worktrees.settings.get': () => worktrees.settings(),
    'worktrees.settings.set': ({ settings }) => worktrees.saveSettings(settings),
    'turnSearch.get': ({ sessionId, configId }) => turnSearch.get(sessionId, configId),
    'turnSearch.estimate': ({ sessionId, configId }) => turnSearch.get(sessionId, configId),
    'turnSearch.start': ({ sessionId, configId }) => turnSearch.start(sessionId, configId),
    'turnSearch.cancel': async ({ sessionId, configId }) => {
      await turnSearch.cancel(sessionId, configId);
      return { ok: true as const };
    },
    'turnSearch.card': ({ sessionId, configId, placement }) => turnSearch.card(sessionId, configId, placement),
    'turnSearch.prompt': ({ sessionId, configId, placement }) => turnSearch.prompt(sessionId, configId, placement),
    'turnSearch.settings.get': ({ workspaceId }) => turnSearch.settings(workspaceId),
    'turnSearch.settings.set': ({ workspaceId, settings }) => turnSearch.saveSettings(workspaceId, settings),
    'staleReads.get': ({ sessionId, refresh }) => staleReads.get(sessionId, refresh),
    'staleReads.diff': ({ sessionId, path }) => staleReads.diff(sessionId, path),
    'staleReads.seen': ({ sessionId, paths }) => staleReads.seen(sessionId, paths),
    'staleReads.prompt': ({ sessionId }) => staleReads.prompt(sessionId),
    'bulk.start': (input) => bulk.start(input),
    'bulk.list': ({ workspaceId }) => bulk.list(workspaceId),
    'bulk.retry': ({ runId, key }) => bulk.retry(runId, key),
    'bulk.cancelQueued': ({ runId, keys }) => bulk.cancelQueued(runId, keys),
    // RV-22: Landings.
    'landings.view': ({ workspaceId }) => landings.view(workspaceId),
    'landings.patch': ({ workspaceId, landingId, path }) => landings.patch(workspaceId, landingId, path),
    'landings.takeBackPreview': ({ workspaceId, landingId, direction }) => landings.takeBackPreview(workspaceId, landingId, direction),
    'landings.takeBack': ({ workspaceId, landingId, paths }) => landings.apply(workspaceId, landingId, paths, 'back'),
    'landings.landAgain': ({ workspaceId, landingId, paths }) => landings.apply(workspaceId, landingId, paths, 'again'),
    'landings.tryWithout': ({ workspaceId, landingIds, configIds }) => landings.tryWithout(workspaceId, landingIds, configIds),
    'landings.findCulprit': ({ workspaceId, configIds }) => landings.findCulprit(workspaceId, configIds),
    'landings.cancel': async ({ workspaceId }) => {
      await landings.cancel(workspaceId);
      return { ok: true as const };
    },
    'landings.settings.get': ({ workspaceId }) => landings.settings(workspaceId),
    'landings.settings.set': ({ workspaceId, settings }) => landings.saveSettings(workspaceId, settings),
    'landings.blame': ({ workspaceId, path }) => landedBlame.blame(workspaceId, path),
    // HI-16: Bench.
    'territory.view': ({ workspaceId }) => territory.view(workspaceId), // PL-15
    // RV-26: Try in checkout
    'trial.get': ({ workspaceId }) => trial.view(workspaceId),
    'trial.offer': ({ sessionId, turnIndex }) => trial.offer(sessionId, turnIndex),
    'trial.preflight': ({ sessionId, turnIndex }) => trial.preflight(sessionId, turnIndex),
    'trial.start': ({ sessionId, turnIndex }) => trial.start(sessionId, turnIndex),
    'trial.update': ({ workspaceId }) => trial.update(workspaceId),
    'trial.stop': ({ workspaceId, choice, seen }) => trial.stop(workspaceId, choice, seen),
    // PL-22, PL-23
    'loops.choices': ({ workspaceId }) => loopRuns.choices(workspaceId),
    'loops.list': async ({ workspaceId }) => {
      await loopsRecovered;
      return loopRuns.list(workspaceId);
    },
    'loops.start': (input) => loopRuns.start(input),
    'loops.pause': ({ runId, now }) => loopRuns.pause(runId, now),
    'loops.resume': async (input) => {
      await loopsRecovered;
      return loopRuns.resume(input);
    },
    'loops.change': ({ runId, steps }) => loopRuns.change(runId, steps),
    'loops.finish': ({ runId }) => loopRuns.finish(runId),
    'loops.stop': ({ runId }) => loopRuns.stop(runId),
    'loops.steer': async ({ runId, text }) => loopRuns.steer(runId, text),
    'loops.goBack': ({ runId, round }) => loopRuns.goBack(runId, round),
    'loops.notes': async ({ runId, notes }) => loopRuns.notes(runId, notes),
    'loops.addLesson': async (input) => loopRuns.addLesson(input),
    'loops.delete': async ({ runId }) => {
      await loopRuns.remove(runId);
      return { ok: true as const };
    },
    'bench.choices': ({ workspaceId }) => bench.choices(workspaceId),
    'bench.list': ({ workspaceId }) => bench.list(workspaceId),
    'bench.start': (input) => bench.start(input),
    'bench.runAgain': ({ runId }) => bench.runAgain(runId),
    'bench.stop': ({ runId }) => bench.stop(runId),
    'bench.delete': async ({ runId }) => {
      await bench.remove(runId);
      return { ok: true as const };
    },
    'bench.compare': ({ runId, attemptId }) => bench.compare(runId, attemptId),
    'bench.fork': ({ runId, attemptId, prompt }) => bench.fork(runId, attemptId, prompt),
    'bulk.dismiss': ({ runId }) => {
      bulk.dismiss(runId);
      return { ok: true };
    },
    'sensitive.list': ({ sessionId }) => sensitive.list(sessionId),
    'sensitive.seen': ({ sessionId, ids }) => sensitive.seen(sessionId, ids),
    'sensitive.settings.get': ({ workspaceId }) => sensitive.settings(workspaceId),
    'sensitive.settings.set': ({ workspaceId, settings }) => sensitive.saveSettings(workspaceId, settings),
    'sensitive.lookupPreview': ({ sessionId, name }) => sensitive.lookupPreview(sessionId, name),
    'sensitive.lookup': ({ sessionId, name }) => sensitive.lookup(sessionId, name),
    'scorecard.get': ({ workspaceId, days }) => scorecard.get(workspaceId, days),
    'catchUp.list': ({ workspaceId }) => catchUp.list(workspaceId),
    'catchUp.seen': ({ sessionId, seq }) => {
      catchUp.seen(sessionId, seq);
      return { ok: true };
    },
    'catchUp.seenAll': ({ workspaceId }) => {
      catchUp.seenAll(workspaceId);
      return { ok: true };
    },
    'plans.list': ({ workspaceId }) => plans.list(workspaceId),
    'plans.get': ({ workspaceId, path }) => plans.get(workspaceId, path),
    'plans.forecast': ({ workspaceId, path, plan }) => plans.view(workspaceId, path, plan),
    'plans.save': ({ workspaceId, path, plan, create, expectedHash }) => plans.save(workspaceId, path, plan, create, expectedHash ?? null),
    'plans.delete': async ({ workspaceId, path }) => {
      await plans.remove(workspaceId, path);
      return { ok: true };
    },
    'plans.startPreview': ({ workspaceId, path, taskIds }) => plans.startPreview(workspaceId, path, taskIds),
    'plans.start': ({ workspaceId, path, tasks }) => plans.start(workspaceId, path, tasks),
    'plans.link': async ({ workspaceId, path, taskId, sessionId }) => {
      await plans.link(workspaceId, path, taskId, sessionId);
      return { ok: true };
    },
    'plans.unlink': ({ sessionId }) => {
      plans.unlink(sessionId);
      return { ok: true };
    },
    'plans.draft': ({ workspaceId, agentId, goal }) => plans.draft(workspaceId, agentId, goal),
    'plans.markDone': ({ workspaceId, path, taskId, expectedHash }) => plans.markDone(workspaceId, path, taskId, expectedHash ?? null),
    'context.get': ({ sessionId }) => context.get(sessionId),
    'context.briefPreview': ({ sessionId, sections }) => context.briefPreview(sessionId, sections),
    'context.reminderPreview': ({ sessionId }) => context.reminderPreview(sessionId),
    'context.freshStart': async ({ sessionId, text, sections }) => {
      const before = context.get(sessionId);
      await sessions.freshStart(sessionId, text, { sections, usedBefore: before.used, sizeBefore: before.size });
      return { ok: true };
    },
    'context.dismissCompaction': ({ sessionId, seq }) => {
      context.dismissCompaction(sessionId, seq);
      return { ok: true };
    },
    'context.handoverNote': async ({ sessionId }) => ({ text: await sessions.ask(sessionId, HANDOVER_REQUEST, 10 * 60_000, 'fresh-start') }),
    'context.nearlyFull': ({ workspaceId }) => context.nearlyFull(workspaceId),
    'quota.get': ({ sessionId }) => quota.get(sessionId),
    'quota.agents': () => quota.agents(),
    'usage.get': () => usage.get(),
    'clis.limits': ({ maxAgeSeconds }) => cliLimits.get([...runtimes.keys()], maxAgeSeconds),
    'quota.armed': () => quota.armed(),
    'quota.arm': ({ sessionId, at, message, retries }) => {
      quota.arm(sessionId, at, message, retries);
      return { ok: true };
    },
    'quota.armAll': ({ agentId, at }) => ({ sessionIds: quota.armAll(agentId, at) }),
    'quota.cancel': ({ sessionId }) => {
      quota.cancel(sessionId);
      return { ok: true };
    },
    'quota.resumeNow': async ({ sessionId, message }) => {
      await quota.resumeNow(sessionId, message);
      return { ok: true };
    },
    'quota.mark': ({ sessionId, kind, resetAt }) => {
      quota.mark(sessionId, kind, resetAt);
      return { ok: true };
    },
    'quota.dismiss': ({ sessionId }) => {
      quota.dismiss(sessionId);
      return { ok: true };
    },
    'quota.switchPreview': ({ sessionId }) => quota.switchPreview(sessionId),
    'quota.settings.get': () => quotaSettings(),
    'quota.settings.set': (value) => {
      repos.settings.set('quota', value);
      return quotaSettings();
    },
    // RV-23
    'repeats.get': ({ sessionId }) => repeats.get(sessionId),
    'repeats.leftBehind': ({ sessionId, groupId }) => repeats.leftBehind(sessionId, groupId),
    'repeats.mark': ({ sessionId, groupId, placeIds, on }) => repeats.mark(sessionId, groupId, placeIds, on),
    // PL-12
    'drift.get': ({ workspaceId, refresh }) => drift.get(workspaceId, refresh),
    'drift.forSession': ({ sessionId }) => drift.forSession(sessionId),
    'drift.pieces': ({ findingId }) => drift.pieces(findingId),
    'drift.prompt': ({ findingId, sessionId }) => drift.prompt(findingId, sessionId),
    'drift.intended': ({ findingId, sessionId }) => drift.intended(findingId, sessionId),
    // SR-12
    'aside.ask': ({ sessionId, question, followUpOf }) => asides.ask(sessionId, question, followUpOf),
    'aside.list': ({ sessionId }) => asides.list(sessionId),
    'aside.cancel': ({ asideId }) => {
      asides.cancel(asideId);
      return { ok: true as const };
    },
    'aside.delete': async ({ sessionId, asideId }) => {
      await asides.remove(sessionId, asideId);
      return { ok: true as const };
    },
    'aside.pin': ({ sessionId, asideId, on }) => {
      asides.pin(sessionId, asideId, on);
      return { ok: true as const };
    },
    // RV-24
    'acceptance.get': ({ sessionId }) => acceptance.get(sessionId),
    'acceptance.set': ({ sessionId, criteria }) => acceptance.set(sessionId, criteria),
    'acceptance.check': ({ sessionId, number, on, note }) => acceptance.check(sessionId, number, on, note),
    'acceptance.runCited': ({ sessionId }) => acceptance.runCited(sessionId),
    // RV-25
    'coverage.get': ({ sessionId }) => coverage.get(sessionId),
    'coverage.run': ({ sessionId, mode }) => coverage.run(sessionId, mode),
    'coverage.cancel': ({ sessionId }) => coverage.cancel(sessionId),
    'coverage.prompt': ({ sessionId }) => coverage.prompt(sessionId),
    'tour.get': ({ sessionId }) => tour.get(sessionId), // RV-27
    'tour.mark': ({ sessionId, keys, on }) => tour.mark(sessionId, keys, on),
    // CO-16
    'crosstalk.deliver': ({ noteId, text }) => crosstalk.deliver(noteId, text),
    // PL-21
    'reviewBudget.get': ({ workspaceId }) => reviewBudget.get(workspaceId),
    'reviewBudget.reading': ({ sessionId, seconds, start }) => reviewBudget.readingReport(sessionId, seconds, start),
    'reviewBudget.startAnyway': ({ sessionId }) => reviewBudget.startAnyway(sessionId),
    'crosstalk.drop': ({ noteId }) => {
      crosstalk.drop(noteId);
      return { ok: true as const };
    },
  };

  // CO-04: connectors are passed to agents as MCP servers only when the user opted in, because the agent then
  // holds the connector token. Off by default.
  sessions.mcpServersFor = async (workspaceId, sessionId) => {
    const servers: McpServerSpec[] = [];
    // ST-05: the workspace's shared servers from .ade/workspace.yaml.
    const ws = repos.workspaces.get(workspaceId);
    const chosen = await mcp.forSession(workspaceId);
    if (ws) {
      const resolved = chosen.workspace;
      servers.push(...resolved.servers);
      for (const s of resolved.skipped) {
        sessions.record(sessionId, { type: 'notice', level: 'warning', text: `MCP server "${s.name}" was not passed to the agent: ${s.missing.join(', ')} is not set.` });
      }
      if (resolved.servers.length) {
        sessions.record(sessionId, { type: 'notice', level: 'info', text: `Shared MCP servers: ${resolved.servers.map((s) => s.name).join(', ')}.` });
      }
    }
    // CR-08: the runner tools, with this workspace's configurations, running inside the session's worktree.
    const session = repos.sessions.get(sessionId);
    if (config.runnerMcpEntry && ws && session?.worktreePath && repos.settings.get<boolean>('runner.forAgents', true)) {
      const configs = repos.runs.configs(workspaceId).map((c) => ({ name: c.name, command: c.command, cwd: c.cwd === '.' ? '.' : relPath(ws.rootPath, c.cwd) || '.' }));
      if (configs.length) {
        servers.push({
          name: 'ade-runner',
          command: config.node.command,
          args: [...config.node.args, config.runnerMcpEntry],
          env: { ...config.nodeEnv, ADE_RUNNER_CONFIG: JSON.stringify(configs), ADE_RUNNER_ROOT: session.worktreePath, ADE_RUNNER_LOG: runnerLog(sessionId) },
        });
      }
    }
    // HI-08: the preview tools, when ADE can drive a preview window (agents without HTTP MCP do not get them).
    if (previewDriver && repos.settings.get<boolean>('preview.forAgents', true)) servers.push(await preview.specFor(sessionId));
    // CO-16: crosstalk, when switched on for this workspace (agents without HTTP MCP do not get it).
    if (crosstalk.enabled(workspaceId)) servers.push(await crosstalk.mcp.specFor(sessionId));
    // CO-17: a Sentinel session gets neither the user's personal servers nor the connectors, so no tool of theirs (a
    // GitHub MCP server, say) can merge or push around ADE's guard.
    if (session?.startedBy === 'sentinel') return servers;
    // CO-10: the user's personal servers, for every workspace.
    const personal = chosen.personal;
    servers.push(...personal.servers);
    for (const s of personal.skipped) {
      sessions.record(sessionId, { type: 'notice', level: 'warning', text: `Personal MCP server "${s.name}" was not passed to the agent: ${s.missing.join(', ')} is not set.` });
    }
    // Only a stored true shares the token, as the Settings checkbox shows it.
    if (readSetting('connectors.shareWithAgents', repos.settings.raw('connectors.shareWithAgents'), false)) {
      const token = credentials.get('shortcut');
      if (token) servers.push({ name: 'shortcut', url: ShortcutMcpProvider.URL, headers: { Authorization: `Bearer ${token}` } });
    }
    return servers;
  };

  gateRemote(handlers, {
    workspace: (id) => repos.workspaces.get(id),
    session: (id) => repos.sessions.get(id),
  });

  sessions.recover();
  sessions.backfillIdentities();
  workflows.recover();
  void review.prunePatches();
  void sweepTrash(paths.worktrees); // PL-13: worktrees moved aside when ADE quit mid-delete

  return {
    handlers,
    bus,
    repos,
    sessions,
    review,
    containment,
    sync,
    pullRequests,
    pullRequestBoard,
    workItems,
    workflows,
    skills,
    integrate,
    baseline,
    worktrees,
    warm, // CN-14
    turnSearch,
    staleReads,
    bulk,
    landings, // RV-22
    trial, // RV-26
    bench, // HI-16
    loopRuns, // PL-22
    territory, // PL-15
    // PL-12
    drift,
    reviewBudget, // PL-21
    asides, // SR-12
    fences,
    crosstalk, // CO-16
    sentinel, // CO-17
    catchUp,
    plans,
    paths,
    /** Main hands over decrypted connector tokens; they stay in memory only. */
    setCredentials(values: Partial<Record<ConnectorSecret, string>>) {
      credentials.set(values);
      void shortcut.reset();
      telegram.configure();
      // AP-07, AP-08: a round under way may have used the old GitHub token; check again with the new one.
      reviewRequests.credentialsChanged();
      sentinel.credentialsChanged(); // CO-17
    },
    /** HI-08: main hands over the preview driver once its window code is ready. */
    setPreviewDriver(driver: PreviewDriver | null) {
      previewDriver = driver;
    },
    /** TM-06: main hands over how to end a session's terminals (they live in the pty process). */
    setTerminalKiller(killer: TerminalKiller | null) {
      terminalKiller = killer;
    },
    async dispose() {
      disposed = true;
      // The agents first: when ADE is ended before all of this is done, none of them may stay behind. Workflows and
      // reasoning are told before, so a stopped agent does not read as a failed step.
      const ending = [workflows.dispose(), reasoning.dispose(), loopRuns.dispose()]; // GN-01, PL-22
      await sessions.shutdown();
      await Promise.all(ending);
      await warm.dispose(); // CN-14
      clearInterval(mergeTimer);
      backgroundWatch.dispose();
      conversations.dispose(); // WA-01
      clearInterval(noticePrune); // AP-15
      attention.dispose(); // AP-17
      reviewRequests.dispose();
      await sentinel.dispose(); // CO-17
      await installer.dispose();
      loops.dispose();
      context.dispose();
      quota.dispose();
      usage.dispose();
      lessons.dispose();
      receipts.dispose();
      acceptance.dispose();
      fences.dispose();
      staleReads.dispose();
      bulk.dispose();
      // PL-12
      drift.dispose();
      reviewBudget.dispose(); // PL-21
      await asides.dispose(); // SR-12
      plans.dispose();
      territory.dispose(); // PL-15
      telegram.dispose();
      await lsp.dispose();
      await preview.dispose();
      await crosstalk.dispose(); // CO-16
      await integrate.dispose();
      await baseline.dispose();
      await coverage.dispose(); // RV-25
      worktrees.dispose();
      gitOps.dispose(); // HI-18
      checks.dispose();
      await turnSearch.dispose();
      await landings.dispose(); // RV-22
      await bench.dispose(); // HI-16
      await remote.dispose(); // HI-17: after the sessions, so their remote processes end first
      gitTrust.dispose();
      db.close();
    },
  };
}

export type Host = ReturnType<typeof createHost>;

/**
 * HI-17: features that run programs or read files on this machine, and so cannot work on a remote workspace yet.
 * Their requests fail with one sentence instead of failing in some other, confusing way.
 */
export const REMOTE_GATES: [RegExp, string][] = [
  [/^worktrees\./, 'The Worktrees page'],
  [/^bench\./, 'Bench'],
  [/^loops\./, 'Loops'], // PL-22
  [/^baseline\./, 'Baselines'],
  [/^coverage\./, 'Untested changes'],
  [/^checks\./, 'Checks'],
  [/^lsp\./, 'Language servers'],
  [/^pullRequests\./, 'Pull requests'],
  [/^integrate\./, 'Integrate'],
  [/^workflows\.(start|testNode)$/, 'Running workflows'],
  [/^plans\.(start|startPreview)$/, 'Starting sessions from a plan'],
  [/^aside\.ask$/, 'Ask aside'],
  [/^terminal\.draftCommand$/, 'Asking for a command'], // SM-10
  [/^trial\.(preflight|start|update)$/, 'Try in checkout'], // RV-26
  [/^sessions\.(pullRequest|pullRequestStatus|pushUpdate|sendReviewComments|sendFailedChecks)$/, 'Pull requests'],
  [/^sessions\.(draftCommitMessage|reviewAssist|reviewAssessment)$/, 'The review assistant'],
  [/^lessons\.writeFiles$/, 'Writing instruction files'],
  [/^instructions\.status$/, 'Instruction files'],
];

/** Wraps the gated handlers: a request about a remote workspace (by id, session or path) is refused in words. */
function gateRemote(
  handlers: Handlers<HostApi>,
  lookup: { workspace(id: string): { remote: unknown } | null; session(id: string): { workspaceId: string } | null },
): void {
  const table = handlers as unknown as Record<string, (params: Record<string, unknown>) => unknown>;
  for (const key of Object.keys(table)) {
    const gate = REMOTE_GATES.find(([re]) => re.test(key));
    if (!gate) continue;
    const inner = table[key]!;
    table[key] = (params) => {
      const p = (params ?? {}) as Record<string, unknown>;
      const workspaceId = typeof p.workspaceId === 'string' ? p.workspaceId : typeof p.sessionId === 'string' ? lookup.session(p.sessionId)?.workspaceId : undefined;
      const onRemote = (workspaceId && !!lookup.workspace(workspaceId)?.remote) || ['path', 'root', 'cwd'].some((k) => typeof p[k] === 'string' && !!remoteFor(p[k] as string));
      if (onRemote) throw new RpcError('remote_unsupported', `${gate[1]}: ${REMOTE_UNSUPPORTED.toLowerCase()}.`);
      return inner(params);
    };
  }
}

/** SM-10: the command in a drafted reply: the first fenced block, else the first non-empty line. Pure. */
export function draftedCommand(reply: string): string | null {
  const block = /```[\w-]*[^\n]*\n([\s\S]*?)```/.exec(reply)?.[1]?.trim();
  if (block) return block.replace(/^\s*(?:PS [^>]*>|PS>|\$)\s?/gm, '').trim();
  return reply.split(/\r?\n/).map((l) => l.trim().replace(/^`+|`+$/g, '')).find(Boolean) ?? null;
}

/** WA-13: the one visible turn "Ask the agent for a hand-over note first" sends before a fresh start. */
export const HANDOVER_REQUEST =
  'Before a fresh start of this conversation, write a short hand-over note for the next one: what is done, what is left, the decisions made and anything the files do not show. Do not change any files.';

/** RV-13: strips code fences and quotes an agent may wrap the message in. Pure. */
export function cleanCommitMessage(reply: string): string {
  return reply
    .trim()
    .replace(/^```[a-z]*\s*\n?/i, '')
    .replace(/\n?```\s*$/, '')
    .replace(/^(["'])([\s\S]*)\1$/, '$2')
    .trim();
}

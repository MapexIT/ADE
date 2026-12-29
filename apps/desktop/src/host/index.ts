/**
 * Host utility process entry. Main hands it one MessagePort per renderer; requests and streams flow over that
 * port directly (they bypass main). Notifications go to main through the parent port.
 */
import type { MessagePortMain } from 'electron';
import { AgentId, NOTIFICATIONS_MUTED_SETTING, createPublisher, emitterPort, hostApi, hostTopics, serveApi, type ConnectorSecret, type SessionUsage } from '@ade/contracts';
import { UserPath } from '@ade/acp-client';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { FileCliLimitsReader } from './cli-limits.ts';
import { createHost, defaultAdapterEntry, TERMINAL_KILL_TIMEOUT_MS, type Host } from './app.ts';
import { localNodeTransport } from '@ade/remote';
import { runFile, type Runner } from './connectors.ts';
import { runSmokeChecks } from './smoke.ts';
import { DatabaseError } from './db.ts';
import { FileProbe } from './system-probe.ts';
import { TransientBatcher } from './transient-batcher.ts';
import { UsageThrottle } from './usage-throttle.ts';
import { ALWAYS_ON_SETTING } from '@ade/contracts'; // PL-18
import { KEEP_RUNNING_SETTING } from '../main/background.ts';
import { ErrorRelay, isUnexpected, toErrorReport } from '@ade/contracts'; // HI-20
import { guardProcess } from '../main/process-guard.ts'; // HI-20
import { AwakeAuditMessage, BatteryMessage, PowerEventMessage, STAY_AWAKE_SETTING, StayAwakeSettings } from '@ade/contracts'; // PL-16
import { SLEEP_RECORD_STATES } from '@ade/session-core'; // PL-16

const parent = process.parentPort;

// HI-20: first of all, so an error while starting is reported too. Started, the host goes on; before that it ends, and
// main starts it again.
let started = false;
const errors = new ErrorRelay((report) => parent.postMessage({ type: 'app-error', report }));
guardProcess({ source: 'host', report: (r) => errors.push(r), starting: () => void (started || setTimeout(() => process.exit(1), 100)) });

const userData = process.env.ADE_USER_DATA;
if (!userData) throw new Error('ADE_USER_DATA is not set');

// RV-19: end-to-end runs replace `gh` with a scripted stand-in (e2e/fixtures/fake-gh.mjs), started with this Node.
const fakeGh = process.env.ADE_FAKE_GH_ENTRY;
const fakeGhRun: Runner = (file, args, env, cwd) =>
  file === process.execPath && fakeGh ? runFile(process.execPath, [fakeGh, ...args], { ...env, ELECTRON_RUN_AS_NODE: '1' }, cwd) : runFile(file, args, env, cwd);

/**
 * A host that cannot start (its database is not a database, or another program holds it locked) says why before it
 * exits; main shows that sentence while it keeps restarting the host, instead of "Reconnecting" with no reason.
 */
function startHost(config: Parameters<typeof createHost>[0]): Host {
  try {
    return createHost(config);
  } catch (err) {
    console.error('[host] could not start', err);
    parent.postMessage({ type: 'start-failed', reason: String((err as Error)?.message ?? err).slice(0, 1000), damaged: err instanceof DatabaseError && err.damaged });
    // The throw stops the rest of this module; the guard above ends the process once the message has left.
    throw err;
  }
}

// ST-01: before anything looks for a program. End-to-end runs keep the PATH they were given and ask no shell.
const userPath = process.env.ADE_ENABLE_FAKE_AGENT === '1' ? null : new UserPath();
void userPath?.ready();
/** Check again, or a CLI just installed: the terminals get the PATH found here too (relayed by main). */
const sharedPath: Pick<UserPath, 'ready'> | null = userPath && {
  ready: async (refresh) => {
    await userPath.ready(refresh);
    if (refresh) parent.postMessage({ type: 'user-path', path: process.env.PATH ?? '' });
  },
};

const host = startHost({
  ...(sharedPath ? { userPath: sharedPath } : {}),
  userData,
  node: { command: process.execPath, args: [] },
  nodeEnv: { ELECTRON_RUN_AS_NODE: '1' },
  ...(process.platform === 'win32' && existsSync(process.env.ADE_HIDE_WINDOWS_ENTRY ?? '') ? { hideWindowsEntry: process.env.ADE_HIDE_WINDOWS_ENTRY! } : {}),
  ...(process.env.ADE_FAKE_AGENT_ENTRY ? { fakeAgentEntry: process.env.ADE_FAKE_AGENT_ENTRY } : {}),
  // SR-11 end-to-end: the fake agent stands in for real agents named here (only when the fake agent is enabled).
  ...(process.env.ADE_FAKE_AGENT_ENTRY && process.env.ADE_FAKE_STAND_INS ? { fakeStandIns: fakeStandIns(process.env.ADE_FAKE_STAND_INS) } : {}),
  runnerMcpEntry: join(__dirname, 'runner-mcp.js'),
  remoteAdaptersDir: join(__dirname, '..', 'remote'),
  // AP-07: end-to-end runs must not reach the user's real GitHub account. They set ADE_ENABLE_FAKE_AGENT=1; an unpacked
  // build (`pnpm dev`) also offers the fake agent, but is the user's own app and checks pull requests from start-up.
  reviewRequests: process.env.ADE_ENABLE_FAKE_AGENT !== '1',
  sentinel: true, // CO-17: only asks for what is watched, and end-to-end runs watch things on the scripted `gh`
  ...(fakeGh ? { github: { gh: process.execPath, run: fakeGhRun } } : {}),
  // CN-11: end-to-end runs describe processes and ports in a file (only with the fake agent, as the fake `gh`).
  ...(process.env.ADE_FAKE_AGENT_ENTRY && process.env.ADE_FAKE_PROBE ? { systemProbe: new FileProbe(process.env.ADE_FAKE_PROBE) } : {}),
  // ST-09: end-to-end runs never ask the real CLIs for their limits; the answers come from a file when the test gives one.
  ...(process.env.ADE_ENABLE_FAKE_AGENT === '1' ? { cliLimits: new FileCliLimitsReader(process.env.ADE_FAKE_CLI_LIMITS ?? null) } : {}),
  // HI-17: they never start a real Claude Code or Codex through a remote workspace either.
  ...(process.env.ADE_ENABLE_FAKE_AGENT === '1' ? { remoteAdapter: () => null } : {}),
  // HI-17: end-to-end runs reach "remote" hosts by running ADE's helper with this Node (no ssh, this machine stands in
  // for the remote one, ADE_REMOTE_TEST_HOME is its home folder). Only with the fake agent, like the other test hooks.
  ...(process.env.ADE_ENABLE_FAKE_AGENT === '1' && process.env.ADE_REMOTE_TEST_HOME
    ? { remoteTransport: () => localNodeTransport({ node: process.execPath, nodeEnv: { ELECTRON_RUN_AS_NODE: '1' }, home: process.env.ADE_REMOTE_TEST_HOME! }) }
    : {}),
  // HI-17: end-to-end runs of sign-in replace `ssh` with a scripted stand-in (packages/remote/test/fixtures/fake-ssh.cjs)
  // that asks through ADE's askpass like OpenSSH, then runs the helper here. Only with the fake agent.
  ...(process.env.ADE_ENABLE_FAKE_AGENT === '1' && process.env.ADE_FAKE_SSH_ENTRY && !process.env.ADE_REMOTE_TEST_HOME
    ? { remoteSsh: { command: process.execPath, prefix: [process.env.ADE_FAKE_SSH_ENTRY], env: { ELECTRON_RUN_AS_NODE: '1' } } }
    : {}),
});

type Publish = ReturnType<typeof createPublisher<typeof hostTopics>>;
const publishers = new Set<Publish>();
const broadcast: Publish = (topic, payload) => {
  for (const p of publishers) {
    try {
      p(topic, payload);
    } catch (err) {
      console.error('[host] publish failed', err);
    }
  }
};

// OB-T00: chunks and command output are merged per 50 ms per session on their way to the renderer; host
// subscribers still see every chunk on the bus.
const batcher = new TransientBatcher((e) => broadcast('session.event', e));
host.bus.on('session.event', (e) => batcher.push(e));
// WA-14: live usage (context and cost) during a turn, at most once a second per session.
const usage = new UsageThrottle<SessionUsage>((u) => broadcast('session.usage', u));
host.bus.on('context.usage', (u) => usage.push({ sessionId: u.sessionId, used: u.used, size: u.size, costUsd: u.costUsd, at: new Date().toISOString() }));
host.bus.on('session.changed', (e) => {
  broadcast('session.changed', e);
  reportBackground();
});
// PL-05: switching "Keep sessions running when the window is closed" takes effect at once, not at the next change.
host.bus.on('settings.changed', ({ key }) => {
  if (key === KEEP_RUNNING_SETTING || key === ALWAYS_ON_SETTING || key === NOTIFICATIONS_MUTED_SETTING) reportBackground();
});

/** PL-05: main keeps the app running in the background while sessions are live. */
function reportBackground() {
  const live = host.repos.sessions.inStates(['starting', 'working', 'waiting-on-user']).length;
  // PL-16: main decides the stay-awake hold from the same report.
  const states = host.repos.sessions.inStates([...SLEEP_RECORD_STATES]).map((s) => s.state);
  const saved = StayAwakeSettings.safeParse(host.repos.settings.raw(STAY_AWAKE_SETTING) ?? {});
  const settings = saved.success ? saved.data : StayAwakeSettings.parse({});
  parent.postMessage({ type: 'background', live, keepRunning: host.repos.settings.get<boolean>(KEEP_RUNNING_SETTING, true), alwaysOn: host.repos.settings.get<boolean>(ALWAYS_ON_SETTING, false) === true, muted: host.repos.settings.get<boolean>(NOTIFICATIONS_MUTED_SETTING, false) === true, awake: { states, settings } });
}
host.bus.on('awake.setting', () => reportBackground());
host.bus.on('inbox.changed', (e) => broadcast('inbox.changed', e));
host.bus.on('notices.changed', (e) => broadcast('notices.changed', e)); // AP-15
host.bus.on('github.watchStatus', (e) => broadcast('github.watchStatus', e));
host.bus.on('workflow.run', (e) => broadcast('workflow.run', e));
host.bus.on('telegram.status', (e) => broadcast('telegram.status', e));
host.bus.on('agents.install', (e) => broadcast('agents.install', e));
host.bus.on('agents.changed', (e) => broadcast('agents.changed', e));
host.bus.on('integrate.changed', (e) => broadcast('integrate.changed', e));
host.bus.on('plans.changed', (e) => broadcast('plans.changed', e));
host.bus.on('pullRequests.changed', (e) => broadcast('pullRequests.changed', e));
host.bus.on('quota.changed', (e) => broadcast('quota.changed', e));
host.bus.on('baseline.changed', (e) => broadcast('baseline.changed', e));
host.bus.on('coverage.changed', (e) => broadcast('coverage.changed', e)); // RV-25
host.bus.on('worktrees.changed', (e) => broadcast('worktrees.changed', e));
host.bus.on('git.changed', (e) => broadcast('git.changed', e)); // HI-18
host.bus.on('gitTrust.changed', (e) => broadcast('gitTrust.changed', e)); // CN-13
host.bus.on('turnSearch.changed', (e) => broadcast('turnSearch.changed', e));
host.bus.on('remote.status', (e) => broadcast('remote.status', e)); // HI-17: the connection control and banner follow it
host.bus.on('remote.prompt', (e) => broadcast('remote.prompt', e)); // HI-17: the sign-in dialog
host.bus.on('remote.promptClosed', (e) => broadcast('remote.promptClosed', e));
host.bus.on('staleReads.changed', (e) => broadcast('staleReads.changed', e));
host.bus.on('bulk.changed', (e) => broadcast('bulk.changed', e));
host.bus.on('landings.changed', (e) => broadcast('landings.changed', e)); // RV-22
host.bus.on('trial.changed', (e) => broadcast('trial.changed', e)); // RV-26
host.bus.on('loops.changed', (e) => broadcast('loops.changed', e)); // PL-22
host.bus.on('bench.changed', (e) => broadcast('bench.changed', e)); // HI-16
host.bus.on('territory.changed', (e) => broadcast('territory.changed', e)); // PL-15
// PL-12
host.bus.on('sentinel.changed', (e) => broadcast('sentinel.changed', e)); // CO-17
host.bus.on('drift.changed', (e) => broadcast('drift.changed', e));
host.bus.on('reviewBudget.changed', (e) => broadcast('reviewBudget.changed', e)); // PL-21
host.bus.on('aside.chunk', (e) => broadcast('aside.chunk', e)); // SR-12
host.bus.on('usage.changed', (e) => broadcast('usage.changed', e));
host.bus.on('session.connecting', (e) => broadcast('session.connecting', e)); // WA-14
host.bus.on('attention.changed', (e) => broadcast('attention.changed', e)); // AP-17
// AP-17: what the attention window let through (at once, or a summary at its boundary).
host.bus.on('notify.deliver', (e) => {
  broadcast('notify', e);
  // AP-12: muted, nothing reaches the desktop; Needs you still lists it.
  if (host.repos.settings.get<boolean>(NOTIFICATIONS_MUTED_SETTING, false) !== true) parent.postMessage({ type: 'notify', ...e });
});

// HI-08: the preview window lives in main; the agent's tools reach it through these requests.
let previewSeq = 0;
const previewWaiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
const previewCall = (action: string, args: Record<string, string>) =>
  new Promise<unknown>((resolve, reject) => {
    const id = ++previewSeq;
    const timer = setTimeout(() => {
      previewWaiting.delete(id);
      reject(new Error('The preview did not answer in time.'));
    }, 30_000);
    previewWaiting.set(id, {
      resolve: (v) => (clearTimeout(timer), resolve(v)),
      reject: (e) => (clearTimeout(timer), reject(e)),
    });
    parent.postMessage({ type: 'preview-request', id, action, args });
  });
host.setPreviewDriver({
  open: async (sessionId, url) => void (await previewCall('open', { sessionId, url })),
  screenshot: async (sessionId) => Buffer.from(String(await previewCall('screenshot', { sessionId })), 'base64'),
  click: async (sessionId, selector) => void (await previewCall('click', { sessionId, selector })),
  type: async (sessionId, selector, text) => void (await previewCall('type', { sessionId, selector, text })),
  text: async (sessionId) => String(await previewCall('text', { sessionId })),
});

// TM-06: a session's terminals live in the pty process; main relays this request there and the answer back.
let killSeq = 0;
const killWaiting = new Map<number, () => void>();
host.setTerminalKiller(
  (sessionId, path) =>
    new Promise<void>((resolve) => {
      const id = ++killSeq;
      // The pty process waits up to 5 s per terminal; never hold a discard up for longer than this.
      const timer = setTimeout(() => {
        killWaiting.delete(id);
        resolve();
      }, TERMINAL_KILL_TIMEOUT_MS);
      killWaiting.set(id, () => {
        clearTimeout(timer);
        resolve();
      });
      parent.postMessage({ type: 'kill-terminals', id, sessionId, path });
    }),
);

parent.on('message', (event: { data: unknown; ports: MessagePortMain[] }) => {
  const msg = event.data as { type?: string } | null;
  if (msg?.type === 'kill-terminals-done') {
    const id = (msg as { id?: number }).id;
    if (typeof id === 'number') {
      killWaiting.get(id)?.();
      killWaiting.delete(id);
    }
    return;
  }
  if (msg?.type === 'preview-response') {
    const r = msg as { id: number; ok: boolean; result?: unknown; error?: string };
    const w = previewWaiting.get(r.id);
    previewWaiting.delete(r.id);
    if (r.ok) w?.resolve(r.result);
    else w?.reject(new Error(r.error ?? 'The preview failed.'));
    return;
  }
  if (msg?.type === 'renderer-port' && event.ports[0]) {
    const raw = event.ports[0];
    const port = emitterPort(raw);
    // The answer has only the message: a mistake in ADE keeps its stack here. The window shows the message itself.
    const stop = serveApi(hostApi, host.handlers, port, (err, method) => {
      if (isUnexpected(err)) errors.push(toErrorReport(err, { source: 'host', where: `Answering ${method}`, quiet: true }));
    });
    const publish = createPublisher(hostTopics, port);
    publishers.add(publish);
    raw.on('close', () => {
      stop();
      publishers.delete(publish);
    });
  } else if (msg?.type === 'background-query') {
    reportBackground();
  } else if (msg?.type === 'power') {
    // PL-16: every live session records the suspend and the resume (validated: main is trusted, but rule 9 holds).
    const power = PowerEventMessage.safeParse(msg);
    if (power.success && power.data.event === 'suspend') host.sessions.systemSuspended(power.data.at);
    else if (power.success) host.sessions.systemResumed(power.data.at, power.data.sleptMs);
  } else if (msg?.type === 'battery') {
    // CN-14: warm worktrees are made only on mains power.
    const battery = BatteryMessage.safeParse(msg);
    if (battery.success) host.warm.setOnBattery(battery.data.onBattery);
  } else if (msg?.type === 'awake-audit') {
    // PL-16: hold start and end go to the local audit log only.
    const audit = AwakeAuditMessage.safeParse(msg);
    if (audit.success) host.repos.audit.append({ workspaceId: null, sessionId: null, actor: 'ade', action: audit.data.action, detail: { sessions: audit.data.sessions, reason: audit.data.reason } });
  } else if (msg?.type === 'credentials') {
    host.setCredentials((msg as { values?: Partial<Record<ConnectorSecret, string>> }).values ?? {});
  } else if (msg?.type === 'smoke') {
    // M5-T07: main asks for the install checks when ADE runs as a smoke test.
    void runSmokeChecks(host, { adapterEntry: defaultAdapterEntry, scratch: join(userData, 'smoke') })
      .catch((err: Error) => [{ name: 'host', ok: false, detail: err.message }])
      .then((checks) => parent.postMessage({ type: 'smoke-result', checks }));
  } else if (msg?.type === 'shutdown') {
    batcher.dispose();
    usage.dispose();
    void host.dispose().finally(() => process.exit(0));
  }
});

started = true;
parent.postMessage({ type: 'ready', pid: process.pid });
// HI-20: end-to-end runs check that an error nothing caught does not end this process (fake agent only).
if (process.env.ADE_ENABLE_FAKE_AGENT === '1' && process.env.ADE_TEST_THROW?.includes('host')) setTimeout(() => { throw new TypeError('Test error in the host'); }, 500);

function fakeStandIns(list: string): AgentId[] {
  return list.split(',').flatMap((id) => {
    const parsed = AgentId.safeParse(id.trim());
    return parsed.success && parsed.data !== 'fake' ? [parsed.data] : [];
  });
}

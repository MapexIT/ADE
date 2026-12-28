import type { EnvSet } from '@ade/contracts';
import { host, main, pty } from './bridge.ts';
import { secretKey } from './env-secrets.ts';
import { detectPreviewUrl, maskSecrets } from './runner.ts';
import { attempt, useStore } from './store.ts';
import { dropScrollback, forget, onRunFinished, subscribeData, useTerminals } from './terminals.ts';

export interface ActiveRun {
  runId: string;
  terminalId: string;
  startedAt: string;
  command: string[];
  cwd: string;
  sessionId: string | null;
  /** The repository it was started in, which may not be the open one. */
  workspaceId: string | null;
  configId: string | null;
  label: string;
  previewUrl: string | null;
  base?: string[];
  envSetId?: string;
  /** Set when the run has ended: its exit code (null when unknown, as after Stop). */
  ended?: { exitCode: number | null };
}

/** Ends the wait for a run that is still starting (by the token of its `startingRun`). */
const endWait = (token: string) => () => {
  if (useStore.getState().startingRun?.token === token) useStore.setState({ startingRun: null });
};
/** Waits still open per run, ended when the run finishes without printing anything. */
const waits = new Map<string, () => void>();

/** CR-02: listeners on a run's output (first data, preview address), removed when the run ends. */
const listeners = new Map<string, (() => void)[]>();
const dropListeners = (runId: string) => {
  for (const off of listeners.get(runId) ?? []) off();
  listeners.delete(runId);
};

/** Runs started from ADE that have not finished; their secrets are masked when the output is stored. */
const pending = new Map<string, { run: ActiveRun; secrets: string[]; workspaceId: string | null }>();

/** SM-13: true for the terminal of a run started from ADE that has not finished (it is a program, not a shell). */
export function isRunTerminal(terminalId: string): boolean {
  for (const { run } of pending.values()) if (run.terminalId === terminalId) return true;
  return false;
}

/** CR-11: an environment set's variables, with secret values read from the OS credential store. */
async function resolveEnv(workspaceId: string | null, envSetId: string | null): Promise<{ env: Record<string, string>; secrets: string[] }> {
  if (!workspaceId || !envSetId) return { env: {}, secrets: [] };
  const sets: EnvSet[] = await host.call('envSets.list', { workspaceId });
  const set = sets.find((s) => s.id === envSetId);
  if (!set) throw new Error('The environment set no longer exists. Choose another one, or None.');
  const keys = set.vars.filter((v) => v.secret).map((v) => secretKey(set.id, v.name));
  const secret = keys.length ? await main('main.envSecret.get', { keys }) : {};
  const env: Record<string, string> = {};
  const secrets: string[] = [];
  const without: string[] = [];
  for (const v of set.vars) {
    if (!v.secret) env[v.name] = v.value;
    else {
      const value = secret[secretKey(set.id, v.name)];
      if (value !== undefined) {
        env[v.name] = value;
        secrets.push(value);
      } else without.push(v.name);
    }
  }
  if (without.length) throw new Error(`The environment set ${set.name} has no value for ${without.join(', ')}. Set it under Environment sets.`);
  return { env, secrets };
}

/**
 * CR-02: shows the Run tab with a waiting animation straight away, before slow preparation (a scratch folder, a
 * sandbox, a first compile). Returns a function that ends the wait; `startRun` ends it when the program first
 * prints, exits or fails to start.
 */
export function beginStarting(label: string): () => void {
  const token = crypto.randomUUID();
  useStore.setState({ startingRun: { token, label }, tab: 'run' });
  return () => {
    if (useStore.getState().startingRun?.token === token) useStore.setState({ startingRun: null });
  };
}

/**
 * CR-02, CR-05 to CR-07: starts a program as a run (a pty terminal), shows it in the Run tab and records it in
 * the history when it ends. Used by the run bar, the editor and the scratchpad.
 */
export async function startRun(o: { command: string[]; cwd: string; sessionId: string | null; configId?: string | null; label: string; envSetId?: string | null; env?: Record<string, string>; /** CR-06: the command before it was narrowed to some tests. */ base?: string[] }) {
  const workspaceId = useStore.getState().workspaceId;
  const done = useStore.getState().startingRun?.label === o.label ? endWait(useStore.getState().startingRun!.token) : beginStarting(o.label);
  // Without its variables a program may well run, but against something else: so it does not start.
  const resolved = await attempt(() => resolveEnv(workspaceId, o.envSetId ?? null));
  if (!resolved) {
    done();
    return null;
  }
  const { env, secrets } = resolved;
  const runId = crypto.randomUUID();
  const res = await attempt(() => pty.call('pty.run', { command: o.command, cwd: o.cwd, sessionId: o.sessionId, runId, env: { ...(o.env ?? {}), ...env }, workspaceId }));
  if (!res) {
    done();
    return null;
  }
  waits.set(runId, done);
  const first = subscribeData(res.terminalId, () => {
    first();
    done();
  });
  const run: ActiveRun = { runId, terminalId: res.terminalId, startedAt: new Date().toISOString(), command: o.command, cwd: o.cwd, sessionId: o.sessionId, workspaceId, configId: o.configId ?? null, label: o.label, previewUrl: null, ...(o.base ? { base: o.base } : {}), ...(o.envSetId ? { envSetId: o.envSetId } : {}) };
  pending.set(runId, { run, secrets, workspaceId });
  // The run's terminal joins the terminal list, so it shows (and can be stopped) wherever the user is.
  useTerminals.setState((s) => (s.terminals[res.terminalId] ? {} : { terminals: { ...s.terminals, [res.terminalId]: { ...res.terminal, exited: false, exitCode: null } } }));
  const before = useStore.getState().activeRun;
  if (before?.ended) dropScrollback(before.terminalId);
  useStore.setState({ activeRun: run, tab: 'run' });
  // CR-10: a web run opens the preview once it prints a local address.
  let seen = '';
  const off = subscribeData(res.terminalId, (data) => {
    seen = (seen + data).slice(-20_000);
    const url = detectPreviewUrl(seen);
    if (!url) return;
    off();
    const current = useStore.getState().activeRun;
    if (current?.runId === runId) useStore.setState({ activeRun: { ...current, previewUrl: url } });
    void attempt(() => main('main.openPreview', { url }));
  });
  listeners.set(runId, [first, off]);
  return run;
}

let wired = false;
/** Records every finished run once, with secret values masked (CR-03, CR-11). */
export function wireRuns() {
  if (wired) return;
  wired = true;
  onRunFinished(async (r) => {
    waits.get(r.runId)?.();
    waits.delete(r.runId);
    dropListeners(r.runId);
    const p = pending.get(r.runId);
    if (!p) return;
    pending.delete(r.runId);
    // The Run page keeps the outcome and the output until the next run; the ended run leaves the terminal list.
    const current = useStore.getState().activeRun;
    if (current?.runId === r.runId) useStore.setState({ activeRun: { ...current, ended: { exitCode: r.exitCode } } });
    forget([p.run.terminalId], current?.runId === r.runId);
    await attempt(() =>
      host.call('runs.record', {
        ...(p.workspaceId ? { workspaceId: p.workspaceId } : {}),
        runConfigId: p.run.configId,
        sessionId: p.run.sessionId,
        worktreePath: p.run.cwd,
        command: p.run.command,
        ...(p.run.base ? { base: p.run.base } : {}),
        ...(p.run.envSetId ? { envSetId: p.run.envSetId } : {}),
        startedAt: p.run.startedAt,
        endedAt: new Date().toISOString(),
        exitCode: r.exitCode,
        output: maskSecrets(r.output, p.secrets),
      }),
    );
    useStore.setState((s) => ({ runsVersion: s.runsVersion + 1 }));
  });
}

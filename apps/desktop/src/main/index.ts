import { spawn } from 'node:child_process';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, Notification, powerMonitor, powerSaveBlocker, screen, session, shell, Tray, type NativeImage } from 'electron';
import { dropFakeAgent, fakeAgentAllowed } from './fake-agent.ts';
import { backgroundMessage, hideOnClose, type BackgroundState } from './background.ts';
import { safeToOpen } from './open-file.ts';
import { isLocalPreviewUrl } from './preview.ts';
import { SmokeRun, type SmokeCheck, type SmokeReport } from './smoke.ts';
import { EXPORT_MAX_BYTES, gitHubOpenUrl, mainApi, RpcError, type Handlers, type MainApi } from '@ade/contracts';
import { CredentialStore } from './credentials.ts';
import { setDatabaseAside } from './database-recovery.ts';
import { appMenu } from './app-menu.ts'; // PL-05
import { Updates, type Updater } from './updates.ts'; // PK-03
import { batchCommand, findOnPath, toSpawnable } from '@ade/acp-client/process';
import { ProcessSupervisor, type ProcessName } from './supervisor.ts';
// PL-16
import { AwakeInput } from '@ade/contracts';
import { awakeChipText } from '@ade/session-core';
import { StayAwake, TestPowerSource, type Blocker, type PowerSource } from './awake.ts';
import { userModelId, writeDevShortcut } from './windows-identity.ts';
// HI-20
import { errorText, isUnexpected, toErrorReport } from '@ade/contracts';
import { ErrorLog } from './error-log.ts';
import { guardProcess } from './process-guard.ts';

// Tests and screenshots can point ADE at a throwaway profile.
if (process.env.ADE_USER_DATA_DIR) app.setPath('userData', process.env.ADE_USER_DATA_DIR);
const userData = app.getPath('userData');
/** The save dialog's file type for each `main.saveText` format. */
const SAVE_FILTERS: Record<'json' | 'html' | 'markdown', { name: string; extensions: string[] }> = {
  json: { name: 'JSON', extensions: ['json'] },
  html: { name: 'Web page', extensions: ['html'] },
  markdown: { name: 'Markdown', extensions: ['md'] },
};

/**
 * HI-20: errors ADE caught in itself, from every process. Until the window is up (`started`), going on would leave a
 * program running that nobody can see, so then ADE says what happened and ends.
 */
let started = false;
const errors = new ErrorLog({ file: join(userData, 'errors.json'), onChange: (entries) => publish('errors.changed', entries) });
function cannotStart(error: unknown) {
  if (started) return;
  errors.flush();
  if (process.env.ADE_E2E_QUIET !== '1' && !process.env.ADE_SMOKE_TEST_RESULT) dialog.showErrorBox('ADE could not start', errorText(toErrorReport(error, { source: 'main', where: 'Starting ADE' }), { version: app.getVersion(), platform: process.platform }));
  app.exit(1);
}
guardProcess({ source: 'main', report: (r) => errors.add(r), starting: cannotStart });
/** For work nobody waits for: its failure is listed instead of lost. */
const caught = (where: string) => (error: unknown) => errors.add(toErrorReport(error, { source: 'main', where }));
/** A process that ended by itself (a native crash, out of memory); it is restarted. */
const crashed = (source: 'host' | 'terminals') => (code: number, output: string) =>
  errors.add(toErrorReport(`The ${source === 'host' ? 'host' : 'terminal'} process stopped unexpectedly (exit code ${code}). ADE restarted it.`, { source, where: 'Running', extra: output }));

// One ADE per profile: a second copy would open the same database and mark running sessions as interrupted. Electron
// keys the lock by the userData path, so it is taken after the override above (e2e runs use separate profiles).
const singleInstance = app.requestSingleInstanceLock();
if (!singleInstance) app.quit();
const resources = app.isPackaged ? process.resourcesPath : join(__dirname, '../../resources');

// PL-05: notifications and the tray carry the ADE icon. On Windows the toast belongs to the app's user model ID: the
// installer's shortcut uses the appId from electron-builder.yml; in development ADE has an ID and a shortcut of its own,
// because Electron's would show Electron's icon and name (windows-identity.ts).
const windows = process.platform === 'win32';
if (windows) app.setAppUserModelId(userModelId(app.isPackaged));
/** Windows picks the size it needs from the .ico, so the small icons stay sharp; Linux takes the PNG. */
const iconFile = join(resources, windows ? 'icon.ico' : 'icon.png');

let iconCache: NativeImage | null = null;
const appIcon = () => (iconCache ??= nativeImage.createFromPath(join(resources, 'icon.png')));

/** The ADE icon for the tray: the .ico on Windows, 22 px on Linux with a sharp 2x version for HiDPI screens. */
function trayIcon(): NativeImage | string {
  if (windows) return iconFile;
  const size = 22;
  const icon = appIcon();
  const image = nativeImage.createEmpty();
  for (const scaleFactor of [1, 2]) {
    image.addRepresentation({ scaleFactor, buffer: icon.resize({ width: size * scaleFactor, height: size * scaleFactor, quality: 'best' }).toPNG() });
  }
  return image;
}
const devFakeAgent = fakeAgentAllowed(app.isPackaged, process.env);
if (!devFakeAgent) dropFakeAgent(process.env);

let window: BrowserWindow | null = null;
/**
 * PL-05: what the window would lose if it were destroyed now (file names, plan titles), as the renderer last reported
 * it; `leaving` is set once the user chose Save all or Discard, so the close or quit then goes ahead.
 */
let unsaved: string[] = [];
let leaving = false;

/**
 * Holds a close or quit that would drop unsaved work and asks the window, which shows its own dialog and answers with
 * `main.unsaved.leave`. Returns whether it was held.
 */
function holdForUnsaved(action: 'close' | 'quit'): boolean {
  if (leaving || !unsaved.length || !window || window.isDestroyed() || window.webContents.isCrashed()) return false;
  showWindow();
  publish('unsaved.confirm', { action });
  return true;
}
let tray: Tray | null = null;
let background: BackgroundState = { live: 0, keepRunning: true };
const credentials = new CredentialStore(userData);

// M5-T07: `ADE_SMOKE_TEST_RESULT=<file>` makes ADE check its own installation, write the result and exit.
const smokeFile = process.env.ADE_SMOKE_TEST_RESULT;
let smoke: SmokeRun | null = null;
const smokeChecks = (m: unknown): SmokeCheck[] | null => {
  const msg = m as { type?: string; checks?: SmokeCheck[] } | null;
  return msg?.type === 'smoke-result' && Array.isArray(msg.checks) ? msg.checks : null;
};

const publish = (topic: 'process.status' | 'focus.session' | 'focus.inbox' | 'focus.notices' | 'awake.changed' | 'updates.changed' | 'unsaved.confirm' | 'errors.changed', payload: unknown) => {
  if (window && !window.isDestroyed()) window.webContents.send('ade:main-event', { topic, payload });
};

const shellScripts = app.isPackaged ? join(process.resourcesPath, 'shell-integration') : join(__dirname, '../../../../packages/shell-integration/scripts');

const supervisors: Record<ProcessName, ProcessSupervisor> = {
  host: new ProcessSupervisor({
    name: 'host',
    entry: join(__dirname, 'host.js'),
    env: { ADE_USER_DATA: userData, ADE_HIDE_WINDOWS_ENTRY: join(resources, 'hide-windows.cjs'), ...(devFakeAgent ? { ADE_FAKE_AGENT_ENTRY: join(__dirname, 'fake-agent.js') } : {}) },
    onStatus: (status, reason, damaged) => publish('process.status', { which: 'host', status, ...(reason ? { reason } : {}), ...(damaged ? { damaged } : {}) }),
    onReady: () => {
      void sendCredentials();
      sendBattery(true);
      supervisors.host.post({ type: 'background-query' });
      smoke?.markReady('host');
    },
    onCrash: crashed('host'),
    onMessage: (msg) => {
      if ((msg as { type?: string } | null)?.type === 'app-error') return errors.add((msg as { report?: unknown }).report);
      const checks = smokeChecks(msg);
      if (checks) return smoke?.add('host', checks);
      const m = msg as { type?: string; sessionId?: string; target?: string; reviewUrl?: string; openUrl?: string; title?: string; body?: string; live?: number; keepRunning?: boolean; alwaysOn?: boolean; muted?: boolean; id?: number; action?: string; args?: Record<string, string> };
      if (m.type === 'preview-request' && m.id !== undefined) {
        void drivePreview(m.action ?? '', m.args ?? {}).then(
          (result) => supervisors.host.post({ type: 'preview-response', id: m.id, ok: true, result }),
          (err: Error) => supervisors.host.post({ type: 'preview-response', id: m.id, ok: false, error: err.message }),
        );
      }
      // TM-06: the host ends a session's terminals before removing its worktree; with no pty process there are none.
      if (m.type === 'kill-terminals') {
        if (supervisors.pty.pid === undefined) supervisors.host.post({ type: 'kill-terminals-done', id: m.id, killed: [] });
        else supervisors.pty.post(msg);
      }
      if (m.type === 'user-path' && supervisors.pty.pid !== undefined) supervisors.pty.post(msg); // ST-01
      if (m.type === 'notify' && m.sessionId) notify(m.title ?? 'ADE', m.body ?? '', m.sessionId);
      else if (m.type === 'notify' && m.target === 'inbox') notify(m.title ?? 'ADE', m.body ?? '', undefined, true, m.reviewUrl, m.openUrl);
      else if (m.type === 'notify' && m.target === 'notices') notify(m.title ?? 'ADE', m.body ?? '', undefined, false, undefined, undefined, true); // AP-17
      if (m.type === 'background') {
        background = { live: m.live ?? 0, keepRunning: m.keepRunning !== false, alwaysOn: m.alwaysOn === true, muted: m.muted === true };
        const awakeInput = AwakeInput.safeParse((msg as { awake?: unknown }).awake);
        if (awakeInput.success) stayAwake.update(awakeInput.data);
        updateTray();
      }
    },
  }),
  pty: new ProcessSupervisor({
    name: 'pty',
    entry: join(__dirname, 'pty.js'),
    // HI-17: the pty process reads remote stand-in paths under the data folder.
    env: { ADE_SHELL_SCRIPTS: shellScripts, ADE_USER_DATA: userData },
    onStatus: (status) => publish('process.status', { which: 'pty', status }),
    onReady: () => smoke?.markReady('pty'),
    onCrash: crashed('terminals'),
    onMessage: (msg) => {
      if ((msg as { type?: string } | null)?.type === 'app-error') return errors.add((msg as { report?: unknown }).report);
      const checks = smokeChecks(msg);
      if (checks) smoke?.add('pty', checks);
      if ((msg as { type?: string })?.type === 'kill-terminals-done') supervisors.host.post(msg);
    },
  }),
};

/**
 * CN-14: the host makes warm worktrees only on mains power. Electron's powerMonitor gives `isOnBatteryPower()` on every
 * platform but sends `on-ac`/`on-battery` only on macOS and Windows, so the state is also polled every 30 s. Sent on
 * every host (re)start and on every change. End-to-end runs with `ADE_POWER_TEST=1` read the stand-in.
 */
let lastBattery: boolean | null = null;
let batteryWatched = false;
function sendBattery(always = false) {
  const onBattery = powerTest ? powerTest.onBattery() : powerMonitor.isOnBatteryPower();
  if (!always && onBattery === lastBattery) return;
  lastBattery = onBattery;
  supervisors.host.post({ type: 'battery', onBattery });
  if (batteryWatched) return;
  batteryWatched = true;
  const changed = () => sendBattery();
  if (powerTest) powerTest.on('battery', changed);
  else {
    powerMonitor.on('on-ac', changed);
    powerMonitor.on('on-battery', changed);
  }
  setInterval(changed, 30_000).unref();
}

/** Connector tokens go to the host in memory on every (re)start and after every change; never to disk unencrypted. */
async function sendCredentials() {
  const values: Record<string, string> = {};
  for (const key of ['shortcut', 'github', 'telegram', 'telegram-password'] as const) {
    try {
      const v = await credentials.get(key);
      if (v) values[key] = v;
    } catch {
      // unreadable entry: leave it out
    }
  }
  supervisors.host.post({ type: 'credentials', values });
}

/**
 * End-to-end tests set ADE_E2E_QUIET=1: windows open beyond the right edge of every screen, never take focus, stay out
 * of the taskbar, and no tray icon or desktop notification appears, so a test run does not get in the way of whoever
 * is using the machine. The windows still render normally, so tests see the real interface.
 */
const quiet = process.env.ADE_E2E_QUIET === '1';
function quietBounds(): { x: number; y: number; skipTaskbar: boolean } | Record<string, never> {
  if (!quiet) return {};
  const right = Math.max(...screen.getAllDisplays().map((d) => d.bounds.x + d.bounds.width));
  return { x: right + 200, y: 0, skipTaskbar: true };
}
function reveal(win: BrowserWindow) {
  if (quiet) win.showInactive();
  else {
    win.show();
    win.focus();
  }
}

function showWindow() {
  if (!window) createWindow();
  else {
    if (window.isMinimized()) window.restore();
    reveal(window);
  }
}

/** PL-05: the ADE icon sits in the tray while ADE runs (also in development); it reopens the window or quits. */
function updateTray() {
  if (smokeFile || quiet) return;
  if (!tray) {
    tray = new Tray(trayIcon());
    tray.on('click', showWindow);
  }
  tray.setToolTip(`ADE · ${background.live} running`);
  const awakeLine = stayAwake ? awakeChipText(stayAwake.status) : null; // PL-16
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `${background.live} session(s) running`, enabled: false },
      ...(awakeLine ? [{ label: awakeLine, enabled: false }] : []),
      { label: 'Open ADE', click: showWindow },
      { label: 'Quit ADE', click: () => app.quit() },
    ]),
  );
}

/**
 * AP-05: a desktop notification; clicking it focuses that session, or opens the inbox. With `openUrl` (AP-16) it opens
 * that page in the browser instead, and only a GitHub page.
 */
function notify(title: string, body: string, sessionId?: string, inbox = false, reviewUrl?: string, openUrl?: string, drawer = false) {
  // AP-12: muted, nothing reaches the desktop, whichever process says it (the window's notifications drawer shows it).
  // AP-15: unmuted, the desktop shows it even while ADE has focus: that is where the user looks for notifications.
  if (quiet || background.muted || !Notification.isSupported()) return;
  const n = new Notification({ title, body, silent: false, icon: appIcon() });
  const link = gitHubOpenUrl(openUrl);
  n.on('click', () => {
    if (link) return void shell.openExternal(link).catch(caught('Opening a link'));
    showWindow();
    if (sessionId) publish('focus.session', { sessionId });
    else if (inbox) publish('focus.inbox', reviewUrl ? { reviewUrl } : {});
    else if (drawer) publish('focus.notices', {}); // AP-17: an attention window's summary
  });
  n.show();
}

/**
 * PL-16: keep the computer from sleeping while agents work, with Electron's 'prevent-app-suspension' blocker. The
 * power source is Electron's powerMonitor; `on-battery` is macOS-only and `on-ac` macOS and Windows only, so the
 * battery state is also polled. End-to-end runs (`ADE_POWER_TEST=1`, fake agent only) drive a stand-in instead.
 */
const powerTest = process.env.ADE_POWER_TEST === '1' && process.env.ADE_ENABLE_FAKE_AGENT === '1' ? new TestPowerSource() : null;
const realBlocker: Blocker = {
  start: () => powerSaveBlocker.start('prevent-app-suspension'),
  stop: (id) => void powerSaveBlocker.stop(id),
  isStarted: (id) => powerSaveBlocker.isStarted(id),
};
function electronPower(): PowerSource {
  const battery: (() => void)[] = [];
  let last: boolean | null = null;
  const check = () => {
    const now = powerMonitor.isOnBatteryPower();
    if (now === last) return;
    last = now;
    for (const l of battery) l();
  };
  return {
    onBattery: () => powerMonitor.isOnBatteryPower(),
    on: (event: 'suspend' | 'resume' | 'battery', listener: (sleptMs?: number) => void) => {
      if (event === 'battery') {
        if (!battery.length) {
          powerMonitor.on('on-ac', check);
          powerMonitor.on('on-battery', check);
          setInterval(check, 30_000).unref();
        }
        battery.push(listener);
      } else if (event === 'suspend') powerMonitor.on('suspend', () => listener());
      else powerMonitor.on('resume', () => listener());
    },
  } as PowerSource;
}
/**
 * PK-03: Windows installs and AppImages update themselves. A .deb belongs to the package manager and macOS follows in
 * v1 (PK-04), so those hear about a new version and get a link. `ADE_UPDATE_FEED` points an unpackaged copy at a local
 * feed for the end-to-end test; an installed ADE ignores it.
 */
const testFeed = app.isPackaged ? undefined : process.env.ADE_UPDATE_FEED;
const updates = new Updates({
  current: app.getVersion(),
  enabled: app.isPackaged || !!testFeed,
  canInstall: process.platform === 'win32' || (process.platform === 'linux' && (!!process.env.APPIMAGE || !!testFeed)),
  load: async () => {
    const { autoUpdater } = (await import('electron-updater')).default;
    if (testFeed) {
      autoUpdater.forceDevUpdateConfig = true;
      autoUpdater.updateConfigPath = join(userData, 'update-feed.yml');
      autoUpdater.setFeedURL({ provider: 'generic', url: testFeed });
    }
    return autoUpdater as unknown as Updater;
  },
  onChange: (state) => publish('updates.changed', state),
});
let stayAwake: StayAwake;
function startStayAwake() {
  stayAwake = new StayAwake({
    blocker: powerTest ? powerTest.wrap(realBlocker) : realBlocker,
    power: powerTest ?? electronPower(),
    onStatus: (status) => {
      publish('awake.changed', status);
      updateTray();
    },
    onAudit: (message) => supervisors.host.post(message),
    onPower: (message) => supervisors.host.post(message),
    notify: (body) => notify('ADE no longer keeps this computer awake', body),
  });
  if (powerTest) (globalThis as { __adePowerTest?: unknown }).__adePowerTest = { source: powerTest, status: () => stayAwake.status };
}

const handlers: Handlers<MainApi> = {
  'main.pickDirectory': async ({ title }) => {
    const res = await dialog.showOpenDialog(window!, { title: title ?? 'Open a repository', properties: ['openDirectory'] });
    return { path: res.canceled ? null : (res.filePaths[0] ?? null) };
  },
  'main.copyText': ({ text }) => {
    clipboard.writeText(text);
    return { ok: true };
  },
  'main.openExternal': async ({ url }) => {
    await shell.openExternal(url);
    return { ok: true };
  },
  'main.openInEditor': async ({ path }) => {
    // ED-02: the configured editor command (argument array) or the system default.
    const editor = process.env.ADE_EDITOR?.trim();
    if (editor) {
      // `code` on Windows is a batch file on the PATH, which only cmd.exe runs.
      const found = isAbsolute(editor) ? editor : findOnPath(editor);
      if (!found) throw new RpcError('open_failed', `The editor ${editor} (ADE_EDITOR) was not found on your PATH.`);
      const direct = toSpawnable(found);
      // An agent may have named the file, and cmd.exe would read these characters as more commands.
      if (!direct && /[&|<>^%!"\r\n]/.test(path)) throw new RpcError('open_failed', `${editor} is a batch file, and this file's name holds characters that are not safe to give one. Set ADE_EDITOR to the editor's .exe instead.`);
      const cmd = direct ?? batchCommand(found);
      const child = spawn(cmd.command, [...cmd.args, path], { detached: true, stdio: 'ignore', shell: false, windowsHide: true });
      await new Promise<void>((done, fail) => {
        child.once('spawn', done);
        child.once('error', (err) => fail(new RpcError('open_failed', `The editor ${editor} could not start: ${err.message}`)));
      });
      child.unref();
    } else {
      // Without an editor of the user's choice the system decides, and for a script that means running it.
      if (!safeToOpen(path) && !(await stat(path).then((f) => f.isDirectory(), () => false))) {
        shell.showItemInFolder(path);
        throw new RpcError('open_failed', 'ADE shows this file in its folder instead: opening it could run it, not edit it. Set ADE_EDITOR to your editor to open files like this one.');
      }
      const err = await shell.openPath(path);
      if (err) throw new RpcError('open_failed', err);
    }
    return { ok: true };
  },
  'main.notify': ({ title, body, sessionId }) => {
    notify(title, body, sessionId);
    return { ok: true };
  },
  'main.credentials.status': async () => ({ available: await credentials.available(), backend: credentials.backend(), stored: credentials.stored() }),
  'main.credentials.set': async ({ key, secret }) => {
    await credentials.set(key, secret);
    await sendCredentials();
    return { ok: true };
  },
  'main.credentials.delete': async ({ key }) => {
    credentials.delete(key);
    await sendCredentials();
    return { ok: true };
  },
  'main.info': () => ({ version: app.getVersion(), platform: process.platform, userData, isPackaged: app.isPackaged }),
  'main.restartProcess': async ({ which }) => {
    await supervisors[which].restart();
    return { ok: true };
  },
  'main.startFresh': async () => {
    // Only for a database the host itself reported as broken; never for one that is merely locked.
    const check = () => {
      if (!supervisors.host.damaged) throw new RpcError('not_damaged', 'The database can be opened again, so nothing was moved.');
    };
    check();
    const file = await supervisors.host.whileStopped(() => {
      check();
      return setDatabaseAside(userData);
    });
    return { file };
  },
  'main.updates.state': () => updates.state,
  'main.updates.check': () => updates.check(),
  'main.updates.download': () => updates.download(),
  'main.updates.install': () => {
    if (!updates.want()) throw new RpcError('not_ready', 'The new version is not downloaded yet.');
    app.quit();
    return { ok: true };
  },
  // CR-11: secret values of environment sets. They go to the renderer only to start a run with them.
  'main.envSecret.set': async ({ key, value }) => {
    await credentials.set(key as `env:${string}`, value);
    return { ok: true };
  },
  'main.envSecret.delete': ({ key }) => {
    credentials.delete(key as `env:${string}`);
    return { ok: true };
  },
  'main.envSecret.get': async ({ keys }) => {
    const out: Record<string, string> = {};
    for (const k of keys) {
      const v = await credentials.get(k as `env:${string}`);
      if (v !== null) out[k] = v;
    }
    return out;
  },
  'main.saveText': async ({ title, defaultName, content, format }) => {
    const res = await dialog.showSaveDialog(window!, { title, defaultPath: defaultName, filters: [SAVE_FILTERS[format]] });
    if (res.canceled || !res.filePath) return { path: null };
    await writeFile(res.filePath, content, 'utf8');
    return { path: res.filePath };
  },
  // HI-15: reads a chosen .json file for import, refusing large files before reading them.
  'main.openText': async ({ title }) => {
    const res = await dialog.showOpenDialog(window!, { title, properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] });
    const path = res.canceled ? null : (res.filePaths[0] ?? null);
    if (!path) return { path: null, content: null };
    if ((await stat(path)).size > EXPORT_MAX_BYTES) throw new RpcError('too_large', `This file is larger than ${EXPORT_MAX_BYTES / 1024 / 1024} MB.`);
    return { path, content: await readFile(path, 'utf8') };
  },
  // HI-20
  'main.errors.list': () => errors.list(),
  'main.errors.report': (report) => {
    errors.add(report);
    return { ok: true };
  },
  'main.errors.seen': () => {
    errors.markSeen();
    return { ok: true };
  },
  'main.errors.clear': () => {
    errors.clear();
    return { ok: true };
  },
  'main.awake.status': () => stayAwake.status,
  'main.unsaved.set': ({ items }) => {
    unsaved = items;
    return { ok: true };
  },
  'main.unsaved.leave': ({ action }) => {
    // The user chose Save all or Discard: finish what was held, without asking again.
    leaving = true;
    if (action === 'quit') {
      updates.resumeInstall(); // PK-03
      app.quit();
    } else window?.close();
    return { ok: true };
  },
  'main.openPreview': ({ url }) => {
    if (!isLocalPreviewUrl(url)) throw new RpcError('not_local', 'Only local web apps (localhost) open in the preview.');
    openPreview(url);
    return { ok: true };
  },
};

ipcMain.handle('ade:main', async (event, raw: unknown) => {
  if (event.senderFrame?.url && !isAppUrl(event.senderFrame.url)) throw new Error('Refused: unexpected sender');
  const { method, input } = (raw ?? {}) as { method?: string; input?: unknown };
  if (!method || !Object.hasOwn(mainApi, method)) return { ok: false, error: { code: 'unknown_method', message: String(method) } };
  const def = mainApi[method as keyof MainApi];
  const parsed = def.input.safeParse(input);
  if (!parsed.success) return { ok: false, error: { code: 'invalid_payload', message: parsed.error.message } };
  try {
    const result = await (handlers[method as keyof MainApi] as (i: unknown) => unknown)(parsed.data);
    return { ok: true, result };
  } catch (err) {
    if (isUnexpected(err)) errors.add(toErrorReport(err, { source: 'main', where: `Answering ${method}`, quiet: true }));
    return { ok: false, error: { code: err instanceof RpcError ? err.code : 'handler_failed', message: (err as Error).message } };
  }
});

const devUrl = process.env.ELECTRON_RENDERER_URL;
const appIndex = resolve(__dirname, '../renderer/index.html');
const samePath = (a: string, b: string) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
/**
 * Rule 9: only the app page itself gets the bridge and the ports. In development that is the dev server's origin;
 * in a build it is exactly the bundled index.html, never another file:// page.
 */
function isAppUrl(url: string) {
  try {
    const u = new URL(url);
    if (devUrl) return u.origin === new URL(devUrl).origin;
    if (u.protocol !== 'file:') return false;
    u.hash = '';
    u.search = '';
    return samePath(resolve(fileURLToPath(u)), appIndex);
  } catch {
    return false;
  }
}

/**
 * CR-10, HI-08: a local web app in its own window. It has no preload and no Node, its own storage partition,
 * cannot open other windows and cannot navigate away from its origin (other links open in the browser).
 */
const previews = new Map<string, BrowserWindow>();
function openPreview(url: string) {
  const origin = new URL(url).origin;
  const existing = previews.get(origin);
  if (existing && !existing.isDestroyed()) {
    // A server that is not up shows the browser's own error page in the preview: nothing to report.
    void existing.loadURL(url).catch(() => undefined);
    reveal(existing);
    return;
  }
  const win = new BrowserWindow({
    width: 1100,
    height: 760,
    title: `Preview · ${origin}`,
    ...quietBounds(),
    backgroundColor: '#0F1318',
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, partition: 'preview' },
  });
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:\/\//.test(target)) void shell.openExternal(target);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, target) => {
    if (new URL(target).origin !== origin) {
      e.preventDefault();
      if (/^https?:\/\//.test(target)) void shell.openExternal(target);
    }
  });
  // A server redirect must not take the preview off this computer either.
  win.webContents.on('will-redirect', (e, target) => {
    if (!isLocalPreviewUrl(target)) e.preventDefault();
  });
  win.webContents.session.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  win.on('closed', () => previews.delete(origin));
  previews.set(origin, win);
  void win.loadURL(url).catch(() => undefined);
}

/** HI-08: each session's agent drives the preview window it opened itself, through the host's MCP server. */
const sessionPreviews = new Map<string, BrowserWindow>();
async function drivePreview(action: string, args: Record<string, string>): Promise<unknown> {
  const sessionId = args.sessionId ?? '';
  if (!sessionId) throw new Error('A preview request must name its session.');
  if (action === 'open') {
    if (!isLocalPreviewUrl(args.url ?? '')) throw new Error('Only local addresses can be opened.');
    openPreview(args.url!);
    const win = previews.get(new URL(args.url!).origin)!;
    sessionPreviews.set(sessionId, win);
    await new Promise<void>((resolve) => {
      if (!win.webContents.isLoading()) return resolve();
      win.webContents.once('did-stop-loading', () => resolve());
    });
    return null;
  }
  const win = sessionPreviews.get(sessionId);
  if (!win || win.isDestroyed()) {
    sessionPreviews.delete(sessionId);
    throw new Error('This session has no preview open. Open one with preview_open first.');
  }
  const sel = JSON.stringify(args.selector ?? '');
  switch (action) {
    case 'screenshot':
      return (await win.webContents.capturePage()).toPNG().toString('base64');
    case 'click':
      return win.webContents.executeJavaScript(`(() => { const el = document.querySelector(${sel}); if (!el) throw new Error('Nothing matches ' + ${sel}); el.click(); return null; })()`);
    case 'type':
      return win.webContents.executeJavaScript(
        `(() => { const el = document.querySelector(${sel}); if (!el) throw new Error('Nothing matches ' + ${sel}); el.focus(); el.value = ${JSON.stringify(args.text ?? '')}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return null; })()`,
      );
    case 'text':
      return win.webContents.executeJavaScript('document.body ? document.body.innerText : ""');
    default:
      throw new Error(`Unknown preview action ${action}.`);
  }
}

function createWindow() {
  window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    show: false,
    ...quietBounds(),
    backgroundColor: '#0F1318',
    title: 'ADE',
    autoHideMenuBar: true,
    icon: iconFile,
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });
  // The taskbar button takes its icon from here, also when ADE runs inside Electron's own program (development).
  if (windows) window.setAppDetails({ appId: userModelId(app.isPackaged), appIconPath: iconFile, appIconIndex: 0 });
  const wc = window.webContents;
  // No remote content, no new windows, no navigation away from the app (rule 9).
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url).catch(caught('Opening a link'));
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, url) => {
    if (!isAppUrl(url)) e.preventDefault();
  });
  wc.on('will-frame-navigate', (e) => {
    if (!isAppUrl(e.url)) e.preventDefault();
  });
  wc.on('will-redirect', (e, url) => {
    if (!isAppUrl(url)) e.preventDefault();
  });
  window.once('ready-to-show', () => window && (quiet ? window.showInactive() : window.show()));
  wc.on('did-finish-load', () => {
    if (!isAppUrl(wc.getURL())) return;
    supervisors.host.attach(wc);
    supervisors.pty.attach(wc);
    if (smoke) void checkWindow(wc).then((check) => smoke?.add('window', [check]));
  });
  void (devUrl ? window.loadURL(devUrl) : window.loadFile(appIndex)).catch(caught('Opening the window'));
  // PL-05: with sessions running, closing the window hides it; sessions go on and notifications still arrive. Hiding
  // keeps the renderer and its unsaved work, so only a close that destroys the window asks first.
  window.on('close', (e) => {
    if (hideOnClose(background, quitting)) {
      e.preventDefault();
      // Nothing was left behind, so the next close or quit asks about unsaved work again.
      leaving = false;
      window?.hide();
      updateTray();
      notify('ADE is still running', backgroundMessage(background.live));
      return;
    }
    if (holdForUnsaved('close')) e.preventDefault();
  });
  window.on('show', updateTray);
  updateTray();
  // A reloaded or crashed renderer has lost its state: nothing is left to ask about.
  wc.on('did-start-loading', () => (unsaved = []));
  wc.on('render-process-gone', (_e, details) => {
    unsaved = [];
    windowCrashed(wc, details);
  });
  wc.on('preload-error', (_e, _path, error) => caught('Opening the window')(error));
  window.on('closed', () => {
    window = null;
    unsaved = [];
    leaving = false;
  });
}

/**
 * HI-20: the window's own process crashed or ran out of memory. Sessions and terminals live in other processes and go
 * on, so the page is loaded again, slower each time when it keeps crashing.
 */
let windowCrashes: number[] = [];
function windowCrashed(wc: Electron.WebContents, details: Electron.RenderProcessGoneDetails) {
  if (quitting || details.reason === 'clean-exit') return;
  errors.add(toErrorReport(`The window's process stopped unexpectedly (${details.reason}, exit code ${details.exitCode}). ADE loaded the window again; sessions and terminals kept running.`, { source: 'window', where: 'Showing the window' }));
  const now = Date.now();
  windowCrashes = [...windowCrashes.filter((t) => now - t < 60_000), now];
  setTimeout(() => {
    if (!wc.isDestroyed()) wc.reload();
  }, Math.min(30_000, 250 * 4 ** (windowCrashes.length - 1)));
}
// The graphics and other helper processes: Electron restarts them itself. The host and terminals have a supervisor.
app.on('child-process-gone', (_e, d) => {
  if (quitting || d.type === 'Utility' || d.reason === 'clean-exit' || d.reason === 'killed') return;
  errors.add(toErrorReport(`The ${d.type} process stopped unexpectedly (${d.reason}, exit code ${d.exitCode}). Electron restarts it.`, { source: 'main', where: 'Running' }));
});

app.on('web-contents-created', (_e, contents) => {
  contents.on('will-attach-webview', (e) => e.preventDefault());
});

/** M5-T07: the renderer loaded under the CSP and drew the app (buttons exist once React has rendered). */
async function checkWindow(wc: Electron.WebContents): Promise<SmokeCheck> {
  for (let i = 0; i < 100; i++) {
    const buttons = Number(await wc.executeJavaScript('document.querySelectorAll("button").length').catch(() => 0));
    if (buttons > 0) return { name: 'window', ok: true, detail: `The window rendered ${buttons} buttons.` };
    await new Promise((r) => setTimeout(r, 200));
  }
  return { name: 'window', ok: false, detail: 'The window loaded but rendered nothing.' };
}

function finishSmoke(report: SmokeReport) {
  void writeFile(smokeFile!, JSON.stringify(report, null, 2))
    .catch((err: Error) => console.error(`[main] could not write the smoke test result: ${err.message}`))
    .finally(() => {
      console.log(`[main] smoke test ${report.ok ? 'passed' : 'failed'}`);
      for (const c of report.checks) console.log(`[main]   ${c.ok ? 'ok  ' : 'FAIL'} ${c.name}: ${c.detail}`);
      void Promise.all([supervisors.host.stop(), supervisors.pty.stop()]).finally(() => app.exit(report.ok ? 0 : 1));
    });
}

app.on('second-instance', () => showWindow());

void app.whenReady().then(() => {
  if (!singleInstance) return;
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  // Notifications and a pinned button read the icon from this shortcut; test runs leave the Start menu alone.
  if (windows && !app.isPackaged && !quiet && !smokeFile) {
    writeDevShortcut(shell, { appData: app.getPath('appData'), exe: process.execPath, appPath: app.getAppPath(), icon: iconFile });
  }
  if (smokeFile) {
    smoke = new SmokeRun({
      version: app.getVersion(),
      platform: `${process.platform}-${process.arch}`,
      timeoutMs: 120_000,
      request: () => {
        supervisors.host.post({ type: 'smoke' });
        supervisors.pty.post({ type: 'smoke' });
      },
      finish: finishSmoke,
    });
    smoke.markReady('window');
  }
  startStayAwake(); // PL-16: powerMonitor may only be used once the app is ready
  supervisors.host.start();
  supervisors.pty.start();
  // macOS keeps Electron's menu (its first menu is the app's own).
  if (process.platform !== 'darwin')
    Menu.setApplicationMenu(
      Menu.buildFromTemplate(
        appMenu((ignoringCache) => {
          const win = BrowserWindow.getFocusedWindow();
          if (!win || (win === window && unsaved.length)) return;
          if (ignoringCache) win.webContents.reloadIgnoringCache();
          else win.webContents.reload();
        }),
      ),
    );
  createWindow();
  started = true;
});

let quitting = false;
app.on('before-quit', (e) => {
  if (quitting) return;
  // PL-05: Quit from the tray, the menu (Ctrl Q on Linux) or the system waits while the window has unsaved work.
  if (holdForUnsaved('quit')) {
    updates.holdInstall(); // PK-03: until the user goes on
    e.preventDefault();
    return;
  }
  quitting = true;
  e.preventDefault();
  errors.flush(); // HI-20
  stayAwake?.dispose(); // PL-16
  void Promise.all([supervisors.host.stop(), supervisors.pty.stop()]).finally(() => {
    updates.finish(); // PK-03
    app.quit();
  });
});

// PK-04: on macOS an app stays open without windows and comes back from the Dock.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
app.on('activate', () => {
  if (!window) createWindow();
  else showWindow();
});

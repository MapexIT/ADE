import type { UpdateState } from '@ade/contracts';

/** What ADE uses of electron-updater's AppUpdater, so tests can stand in for it. */
export interface Updater {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  disableWebInstaller: boolean;
  requestHeaders: Record<string, unknown> | null;
  logger: unknown;
  checkForUpdates(): Promise<{ isUpdateAvailable: boolean; updateInfo: { version: string } } | null>;
  downloadUpdate(): Promise<string[]>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
  on(event: 'download-progress', listener: (info: { percent: number }) => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
}

export interface UpdatesOptions {
  current: string;
  /** False in development and for an unpacked copy: there is nothing to update. */
  enabled: boolean;
  canInstall: boolean;
  /** Loaded on the first check, so starting ADE does not pay for it. */
  load: () => Promise<Updater>;
  onChange: (state: UpdateState) => void;
}

/**
 * PK-03: checks, downloads and installs a new version, each only when asked. electron-updater's own automatic
 * download and install-on-quit are off.
 */
export class Updates {
  private updater: Promise<Updater> | null = null;
  private loaded: Updater | null = null;
  private installWanted = false;
  /** The wish to install while a quit waits for the unsaved-work dialog: it counts again only if the user goes on. */
  private installHeld = false;
  state: UpdateState;

  constructor(private readonly opts: UpdatesOptions) {
    this.state = { status: opts.enabled ? 'idle' : 'off', current: opts.current, version: null, percent: null, canInstall: opts.canInstall, message: null };
  }

  async check(): Promise<UpdateState> {
    // A running check or download goes on, and a version that is ready stays ready.
    if (['off', 'checking', 'downloading', 'ready'].includes(this.state.status)) return this.state;
    this.set({ status: 'checking', message: null });
    try {
      const found = await (await this.get()).checkForUpdates();
      if (!found) return this.set({ status: 'off', message: 'This copy of ADE was not installed, so it cannot look for updates.' });
      return found.isUpdateAvailable ? this.set({ status: 'available', version: found.updateInfo.version }) : this.set({ status: 'current', version: null });
    } catch (err) {
      return this.set({ status: 'failed', version: null, message: updateProblem(err as Error) });
    }
  }

  async download(): Promise<UpdateState> {
    if (this.state.status === 'downloading' || this.state.status === 'ready' || !this.state.version || !this.opts.canInstall) return this.state;
    this.set({ status: 'downloading', percent: 0, message: null });
    try {
      await (await this.get()).downloadUpdate();
      return this.set({ status: 'ready', percent: null });
    } catch (err) {
      // The version is still there to try again.
      return this.set({ status: 'failed', percent: null, message: updateProblem(err as Error) });
    }
  }

  /** The user chose to install: it happens in `finish`, once ADE has stopped everything and really quits. */
  want(): boolean {
    this.installWanted = this.state.status === 'ready';
    return this.installWanted;
  }

  /**
   * A quit waits for the user to answer about unsaved work. Cancel sends no answer, so the install is set aside until
   * the user goes on (`resumeInstall`); a later quit, without Install pressed again, installs nothing.
   */
  holdInstall(): void {
    this.installHeld = this.installWanted;
    this.installWanted = false;
  }

  /** The user went on with the held quit. */
  resumeInstall(): void {
    this.installWanted = this.installHeld && this.state.status === 'ready';
    this.installHeld = false;
  }

  /** Called when nothing holds the quit back any more. Starts the installer, which opens the new version. */
  finish(): void {
    if (!this.installWanted || !this.loaded) return;
    this.installWanted = false;
    this.loaded.quitAndInstall(true, true);
  }

  private get(): Promise<Updater> {
    this.updater ??= this.opts.load().then((u) => {
      u.autoDownload = false;
      u.autoInstallOnAppQuit = false;
      u.disableWebInstaller = true;
      u.logger = null;
      // Rule 8: electron-updater makes up an ID for each install and sends it with every request, for staged
      // rollouts. ADE has none, so every install sends the same zeros.
      u.requestHeaders = { 'x-user-staging-id': '00000000-0000-0000-0000-000000000000' };
      u.on('download-progress', ({ percent }) => {
        const whole = Math.min(100, Math.max(0, Math.floor(percent)));
        if (this.state.status === 'downloading' && whole !== this.state.percent) this.set({ percent: whole });
      });
      // The calls report the same failures; without a listener an 'error' event would end the process.
      u.on('error', () => undefined);
      this.loaded = u;
      return u;
    });
    this.updater.catch(() => (this.updater = null));
    return this.updater;
  }

  private set(patch: Partial<UpdateState>): UpdateState {
    this.state = { ...this.state, ...patch };
    this.opts.onChange(this.state);
    return this.state;
  }
}

/** electron-updater's failures as a sentence; its own messages carry whole feeds and stacks. */
export function updateProblem(err: Error & { code?: string }): string {
  const text = `${err.code ?? ''} ${err.message}`;
  if (/No published versions|production release exists|NO_PUBLISHED_VERSIONS/.test(text)) return 'There is no published version of ADE yet.';
  if (/CHANNEL_FILE_NOT_FOUND|ERR_UPDATER_ASSET_NOT_FOUND/.test(text)) return 'The latest version has no download for this system yet.';
  if (/INVALID_SIGNATURE/.test(text)) return 'The download is not signed by MapexIT, so ADE did not keep it.';
  if (/CHECKSUM|checksum mismatch/i.test(text)) return 'The download was damaged on its way, so ADE did not keep it. Try again.';
  if (/net::|ENOTFOUND|ECONN|ETIMEDOUT|EAI_AGAIN/.test(text)) return 'ADE could not reach GitHub. Check your connection and try again.';
  return `ADE could not update: ${err.message.split('\n')[0]!.slice(0, 200)}`;
}

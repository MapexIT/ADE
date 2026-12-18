import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { Updates, updateProblem, type Updater } from '../src/main/updates.ts';

const make = (over: Partial<Updater> = {}, opts: { enabled?: boolean; canInstall?: boolean } = {}) => {
  const updater = Object.assign(new EventEmitter(), {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    disableWebInstaller: false,
    requestHeaders: null,
    logger: console as unknown,
    checkForUpdates: vi.fn(async () => ({ isUpdateAvailable: true, updateInfo: { version: '2.0.0' } })),
    downloadUpdate: vi.fn(async () => ['file']),
    quitAndInstall: vi.fn(),
    ...over,
  }) as unknown as Updater & EventEmitter;
  const load = vi.fn(async () => updater);
  const seen: string[] = [];
  const updates = new Updates({ current: '1.0.0', enabled: true, canInstall: true, load, onChange: (s) => seen.push(`${s.status}${s.percent === null ? '' : ` ${s.percent}`}`), ...opts });
  return { updates, updater, load, seen };
};

describe('PK-03: updates', () => {
  it('does nothing by itself: no download after a check, no install on a plain quit, no ID sent', async () => {
    const { updates, updater, load } = make();
    expect(load).not.toHaveBeenCalled();
    expect(await updates.check()).toMatchObject({ status: 'available', version: '2.0.0' });
    expect(updater).toMatchObject({ autoDownload: false, autoInstallOnAppQuit: false, requestHeaders: { 'x-user-staging-id': '00000000-0000-0000-0000-000000000000' } });
    expect(updater.downloadUpdate).not.toHaveBeenCalled();
    await updates.download();
    updates.finish();
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
  });

  it('downloads with progress, then installs once ADE really quits', async () => {
    let done!: () => void;
    const { updates, updater, seen } = make({ downloadUpdate: () => new Promise((r) => (done = () => r(['file']))) });
    await updates.check();
    expect(updates.want()).toBe(false);
    const running = updates.download();
    await Promise.resolve();
    await vi.waitFor(() => expect(done).toBeTypeOf('function'));
    for (const percent of [10.2, 10.8, 55]) updater.emit('download-progress', { percent });
    expect(await updates.check()).toMatchObject({ status: 'downloading' });
    done();
    expect((await running).status).toBe('ready');
    expect(seen).toEqual(['checking', 'available', 'downloading 0', 'downloading 10', 'downloading 55', 'ready']);
    expect(updates.want()).toBe(true);
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    updates.finish();
    expect(updater.quitAndInstall).toHaveBeenCalledExactlyOnceWith(true, true);
  });

  it('installs nothing on a later quit when the quit Install started was cancelled at the unsaved-work dialog', async () => {
    const { updates, updater } = make();
    await updates.check();
    await updates.download();
    expect(updates.want()).toBe(true);
    updates.holdInstall(); // the quit waits for the dialog, whose Cancel sends nothing
    updates.finish(); // a later plain quit
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    expect(updates.want()).toBe(true);
    updates.holdInstall();
    updates.resumeInstall(); // Discard or Save all
    updates.finish();
    expect(updater.quitAndInstall).toHaveBeenCalledExactlyOnceWith(true, true);
  });

  it('only announces a version it cannot install, and stays off in development', async () => {
    const deb = make({}, { canInstall: false });
    await deb.updates.check();
    expect((await deb.updates.download()).status).toBe('available');
    expect(deb.updater.downloadUpdate).not.toHaveBeenCalled();
    const dev = make({}, { enabled: false });
    expect((await dev.updates.check()).status).toBe('off');
    expect(dev.load).not.toHaveBeenCalled();
  });

  it('says what went wrong, survives the error event, and can be tried again', async () => {
    const { updates, updater } = make({ downloadUpdate: vi.fn().mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'ERR_UPDATER_INVALID_SIGNATURE' })).mockResolvedValue(['file']) });
    await updates.check();
    updater.emit('error', new Error('x'));
    expect(await updates.download()).toMatchObject({ status: 'failed', version: '2.0.0', message: 'The download is not signed by MapexIT, so ADE did not keep it.' });
    expect((await updates.download()).status).toBe('ready');
  });

  it.each([
    ['Cannot parse releases feed: Error: Unable to find latest version on GitHub (url), please ensure a production release exists: x', 'no published version'],
    ['net::ERR_INTERNET_DISCONNECTED', 'could not reach GitHub'],
    ['sha512 checksum mismatch, expected a, got b', 'damaged'],
    ['something else\n  at stack', 'ADE could not update: something else'],
  ])('%s', (message, expected) => expect(updateProblem(new Error(message))).toContain(expected));
});

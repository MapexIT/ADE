import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

// PK-03: the real electron-updater against a feed on this machine. Nothing is installed.
let server: Server;
let requests: { path: string; id: string | undefined }[];
let feed: string;

test.beforeEach(async () => {
  requests = [];
  const file = Buffer.alloc(200_000, 'ADE');
  const name = process.platform === 'win32' ? 'ADE-Setup-999.0.0.exe' : 'ADE-999.0.0-x86_64.AppImage';
  const sha512 = createHash('sha512').update(file).digest('base64');
  const yml = `version: 999.0.0\nfiles:\n  - url: ${name}\n    sha512: ${sha512}\n    size: ${file.length}\npath: ${name}\nsha512: ${sha512}\nreleaseDate: '2026-12-16T00:00:00.000Z'\n`;
  server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    requests.push({ path, id: req.headers['x-user-staging-id'] as string | undefined });
    if (path.endsWith('.yml')) return res.end(yml);
    if (path === `/${name}`) return res.writeHead(200, { 'content-length': file.length }).end(file);
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  feed = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
test.afterEach(() => new Promise((r) => server.close(r)));

test('ADE asks for a new version only when told to, and downloads it only on a click', async () => {
  const data = userDataDir();
  writeFileSync(join(data, 'update-feed.yml'), `provider: generic\nurl: ${feed}\nupdaterCacheDirName: ${basename(data)}\n`);
  const { app, page } = await launch(data, { ADE_UPDATE_FEED: feed, LOCALAPPDATA: data, XDG_CACHE_HOME: data });
  await stubDirectoryPicker(app, makeRepo());
  await page.getByRole('button', { name: 'Open a repository' }).click();
  await page.getByRole('button', { name: 'Settings' }).click();
  const section = page.getByRole('region', { name: 'Updates' });
  await expect(section).toContainText('has not looked for a new version');
  expect(requests).toEqual([]);

  await section.getByRole('button', { name: 'Check for updates' }).click();
  await expect(section).toContainText('ADE 999.0.0 is available.');
  expect(requests.map((r) => r.path).filter((p) => !p.endsWith('.yml'))).toEqual([]);
  await section.getByRole('button', { name: 'Download' }).click();
  await expect(section).toContainText('ADE 999.0.0 is downloaded.', { timeout: 30_000 });
  await expect(section.getByRole('button', { name: 'Restart and install' })).toBeVisible();
  expect(new Set(requests.map((r) => r.id))).toEqual(new Set(['00000000-0000-0000-0000-000000000000']));
  await page.getByRole('button', { name: 'Close', exact: true }).last().click();
  await expect(page.getByTestId('update-bar')).toContainText('ADE 999.0.0 is downloaded.');
  await page.getByTestId('update-bar').getByRole('button', { name: 'Later' }).click();
  await expect(page.getByTestId('update-bar')).toBeHidden();
  await app.close();
});

test('A development build says that it does not update', async () => {
  const { app, page } = await launch(userDataDir());
  await stubDirectoryPicker(app, makeRepo());
  await page.getByRole('button', { name: 'Open a repository' }).click();
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('region', { name: 'Updates' })).toContainText('This is a development build.');
  await app.close();
});

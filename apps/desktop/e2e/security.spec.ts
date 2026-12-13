import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';
import { launch, userDataDir } from './helpers.ts';

test('Rule 9: the window refuses to navigate to another file:// page', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ade-e2e-page-'));
  const other = join(dir, 'index.html');
  writeFileSync(other, '<!doctype html><title>Other</title><p>Other page</p>');
  const otherUrl = pathToFileURL(other).href;

  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  const appUrl = page.url();

  await page.evaluate((url) => {
    window.location.href = url;
  }, otherUrl);
  await page.evaluate((url) => {
    const a = document.createElement('a');
    a.href = url;
    document.body.append(a);
    a.click();
    a.remove();
  }, otherUrl);
  // Give a navigation the time it would need, then ask the main process where the window is. (Playwright waits on
  // the cancelled navigation, so the page itself is not asked.)
  await new Promise((r) => setTimeout(r, 1500));
  const loaded = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.webContents.getURL()));
  expect(loaded).toEqual([appUrl]);
  await app.close();
});


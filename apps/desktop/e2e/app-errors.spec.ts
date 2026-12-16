import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { removeTemp } from '../test/cleanup.ts';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';
import { dirname } from 'node:path';

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Errors in ADE' });
const button = (page: Page) => page.getByRole('button', { name: /^Errors in ADE/ });

/** What ADE put on the clipboard, without touching the real one. */
async function watchClipboard(app: ElectronApplication) {
  await app.evaluate(({ clipboard }) => {
    const seen = globalThis as { copied?: string };
    clipboard.writeText = async (text: string) => {
      seen.copied = text;
    };
  });
  return () => app.evaluate(() => (globalThis as { copied?: string }).copied ?? '');
}

test('HI-20: errors in every process are kept, shown and copied, and ADE goes on', async () => {
  const data = userDataDir();
  const repo = makeRepo();
  // The host throws and the terminal process leaves a promise rejected, half a second after they start.
  const { app, page } = await launch(data, { ADE_TEST_THROW: 'host,terminals' });
  let closed = false;
  try {
    const copied = await watchClipboard(app);
    await page.getByRole('button', { name: 'Done' }).click();
    await expect(button(page)).toBeVisible();
    // The main process and the window itself.
    await app.evaluate(() => void setTimeout(() => { throw new Error('Test error in main'); }, 0));
    await page.evaluate(() => void setTimeout(() => { throw new Error('Test error in the window'); }, 0));
    await expect(button(page)).toHaveAccessibleName('Errors in ADE: 4 new');
    await expect(page.getByRole('alert').filter({ hasText: /ADE caught .+ and kept going/ }).first()).toBeVisible();

    await button(page).click();
    const rows = dialog(page).getByRole('listitem');
    await expect(rows).toHaveCount(4);
    for (const text of ['TypeError: Test error in the host', 'Test error in the terminals', 'Test error in main', 'Test error in the window']) await expect(rows.filter({ hasText: text })).toHaveCount(1);

    const row = rows.filter({ hasText: 'in the host' });
    await row.getByText('Details', { exact: true }).click();
    await expect(row.locator('pre')).toContainText('Where: An error nothing caught (Host process)');
    await row.getByRole('button', { name: /^Copy details/ }).click();
    await expect.poll(copied).toMatch(/^Error: TypeError: Test error in the host\nWhere: .*\nHappened: .*\nADE: .*\n\nTypeError: Test error in the host\n\s+at /);
    await dialog(page).getByRole('button', { name: 'Copy all' }).click();
    await expect.poll(copied).toContain('Test error in main');

    // Closing it marks them as seen; nothing restarted, and the host still answers.
    await page.keyboard.press('Escape');
    await expect(button(page)).toHaveAccessibleName('Errors in ADE: none new');
    await expect(page.getByText(/Reconnecting/)).toHaveCount(0);
    await stubDirectoryPicker(app, repo);
    await page.keyboard.press('Control+o');
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

    // They are still there after a restart, until cleared.
    closed = true;
    await app.close();
    const again = await launch(data);
    try {
      await button(again.page).click();
      await expect(dialog(again.page).getByRole('listitem')).toHaveCount(4);
      await dialog(again.page).getByRole('button', { name: 'Clear' }).click();
      await expect(dialog(again.page).getByText('No errors')).toBeVisible();
      await again.page.keyboard.press('Escape');
      await expect(button(again.page)).toHaveCount(0);
    } finally {
      await again.app.close();
    }
  } finally {
    if (!closed) await app.close();
    removeTemp(data);
    removeTemp(dirname(repo));
  }
});

test('HI-20: a crashed window comes back by itself and says so', async () => {
  const data = userDataDir();
  const { app, page } = await launch(data);
  try {
    await page.getByRole('button', { name: 'Done' }).click();
    const pid = await app.evaluate(({ BrowserWindow }) => {
      const wc = BrowserWindow.getAllWindows()[0]!.webContents;
      const before = wc.getOSProcessId();
      wc.forcefullyCrashRenderer();
      return before;
    });
    // Playwright loses a crashed page for good, so the new one is asked through the main process.
    const ask = (js: string) =>
      app.evaluate(async ({ BrowserWindow }, code) => {
        const wc = BrowserWindow.getAllWindows()[0]?.webContents;
        return wc && !wc.isCrashed() && !wc.isLoading() ? String(await wc.executeJavaScript(code).catch(() => '')) : '';
      }, js);
    await expect.poll(() => ask(`document.querySelector('[aria-label^="Errors in ADE"]')?.getAttribute('aria-label') ?? ''`), { timeout: 20_000 }).toBe('Errors in ADE: 1 new');
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.getOSProcessId())).not.toBe(pid);
  } finally {
    await app.close();
    removeTemp(data);
  }
});

test('HI-20: a failing page or dialog shows its error in its own place and can be tried again', async () => {
  const data = userDataDir();
  const repo = makeRepo();
  const { app, page } = await launch(data);
  try {
    const copied = await watchClipboard(app);
    await page.getByRole('button', { name: 'Done' }).click();
    await stubDirectoryPicker(app, repo);
    await page.keyboard.press('Control+o');
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

    // Class names are joined with Array.join: while this is on, drawing anything with `marker` among them fails.
    const breakDrawing = (on: boolean, marker: string) =>
      page.evaluate(([yes, text]) => {
        const w = window as unknown as { realJoin?: typeof Array.prototype.join };
        w.realJoin ??= Array.prototype.join;
        const real = w.realJoin;
        Array.prototype.join = yes ? function (this: unknown[], sep?: string) {
          const out = real.call(this, sep);
          if (out.includes(text as string)) throw new Error('Test error while drawing');
          return out;
        } : real;
      }, [on, marker] as const);

    await page.keyboard.press('Control+k');
    await expect(page.getByPlaceholder('Type a command')).toBeVisible();
    // `max-w-4xl` is a wide dialog's class, so only wide dialogs fail to draw (the palette is not one).
    await page.getByPlaceholder('Type a command').fill('Show errors in ADE');
    await breakDrawing(true, 'max-w-4xl');
    await page.keyboard.press('Enter');
    const card = page.getByRole('alert').filter({ hasText: 'Errors in ADE hit an error.' });
    await expect(card).toBeVisible();
    await expect(card).toContainText('Test error while drawing');
    await card.getByRole('button', { name: 'Copy details' }).click();
    await expect.poll(copied).toContain('Components:');
    await breakDrawing(false, '');
    await card.getByRole('button', { name: 'Close it' }).click();
    await expect(card).toHaveCount(0);
    // The rest of the window never stopped, and the dialog opens now.
    await button(page).click();
    await expect(dialog(page).getByText('Test error while drawing').first()).toBeVisible();
  } finally {
    await app.close();
    removeTemp(data);
    removeTemp(dirname(repo));
  }
});

test('HI-20: when the whole window cannot be drawn, it says so, can be copied and loads again', async () => {
  const data = userDataDir();
  const repo = makeRepo();
  const { app, page } = await launch(data);
  try {
    const copied = await watchClipboard(app);
    await page.getByRole('button', { name: 'Done' }).click();
    await stubDirectoryPicker(app, repo);
    await page.keyboard.press('Control+o');
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
    // The app itself sets the title when the page changes, outside every smaller boundary.
    await page.evaluate(() => Object.defineProperty(document, 'title', { configurable: true, get: () => '', set: () => { throw new Error('Test error in the app'); } }));
    await page.keyboard.press('Control+9');
    const alert = page.getByRole('alert').filter({ hasText: 'ADE hit an error and cannot draw its window.' });
    await expect(alert).toBeVisible();
    await alert.getByRole('button', { name: 'Copy details' }).click();
    await expect.poll(copied).toContain('Test error in the app');
    await alert.getByRole('button', { name: 'Load the window again' }).click();
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
    await expect(button(page)).toHaveAccessibleName('Errors in ADE: 1 new');
  } finally {
    await app.close();
    removeTemp(data);
    removeTemp(dirname(repo));
  }
});

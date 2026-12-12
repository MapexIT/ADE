import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { removeTemp } from '../test/cleanup.ts';
import { launch, makeRepo, stubDirectoryPicker, userDataDir, openPage } from './helpers.ts';

async function startSession(page: Page, title: string, prompt: string) {
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill(prompt);
  await page.getByLabel('Title (optional)').fill(title);
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
  await expect(page.getByText('Turn 1 · finished')).toBeVisible();
}

async function landNow(page: Page) {
  await page.keyboard.press('Control+7');
  await page.getByRole('button', { name: 'Apply to my checkout' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Apply to my checkout' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
}

/**
 * RV-22 gate. Runs against the production build; with ADE_E2E_DEV_URL set (a plain Vite server for the renderer, see
 * docs/DECISIONS.md) the same steps run against the development renderer, StrictMode included.
 */
test('RV-22: land two sessions, read the summary, take one back through the dialog and land it again', async () => {
  const repo = makeRepo();
  const root = dirname(repo);
  const data = userDataDir();
  const dev = process.env.ADE_E2E_DEV_URL;
  const { app, page } = await launch(data, dev ? { ELECTRON_RENDERER_URL: dev } : {});
  try {
    await page.getByRole('button', { name: 'Done' }).click();
    await stubDirectoryPicker(app, repo);
    await page.keyboard.press('Control+o');
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

    await startSession(page, 'Kestrel', 'edit kestrel.txt from Kestrel');
    await landNow(page);
    await expect.poll(() => existsSync(join(repo, 'kestrel.txt'))).toBe(true);
    await startSession(page, 'Heron', 'edit heron.txt from Heron');
    await landNow(page);
    await expect.poll(() => existsSync(join(repo, 'heron.txt'))).toBe(true);

    // The page opens with Ctrl Shift H and from the top bar's More menu; while it is open it is a tab too.
    const nav = page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /^Landings/ });
    await page.keyboard.press('Control+Shift+H');
    await expect(nav).toHaveAttribute('aria-current', 'page');
    await expect(nav).toHaveAttribute('aria-keyshortcuts', 'Control+Shift+H');
    await page.keyboard.press('Control+1');
    await expect(nav).toHaveCount(0);
    await openPage(page, /^Landings/);
    await expect(nav).toHaveAttribute('aria-current', 'page');
    const screen = page.getByRole('main', { name: 'Landings' });
    await expect(screen.getByTestId('landings-summary')).toContainText('2 changed files in your checkout: 2 as landed, 0 changed since, 0 from no session.');
    await expect(screen.getByTestId('landings-summary')).toContainText('On main');
    const ledger = screen.getByRole('list', { name: 'Landings' });
    await expect(ledger).toContainText('Not committed (2)');

    // Take back Kestrel's landing through the dialog.
    await ledger.getByRole('button', { name: /Kestrel/ }).click();
    const detail = screen.getByRole('region', { name: 'Kestrel' });
    await expect(detail.getByTestId('landing-detail-state')).toHaveText('In your checkout, not committed');
    await expect(detail).toContainText('Landed');
    await expect(detail).toContainText('Applied cleanly');
    await detail.getByRole('button', { name: 'Take back', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: "Take back Kestrel's landing?" });
    await expect(dialog).toContainText('Nothing is committed.');
    await expect(dialog.getByRole('checkbox', { name: /kestrel\.txt/ })).toBeChecked();
    await expect(dialog).toContainText('Clean');
    await dialog.getByRole('button', { name: 'Take back 1 file' }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(() => existsSync(join(repo, 'kestrel.txt'))).toBe(false);
    await expect(detail.getByTestId('landing-detail-state')).toHaveText('Taken back');
    await expect(ledger).toContainText('Taken back (1)');
    await expect(screen.getByTestId('landings-summary')).toContainText('1 changed file in your checkout: 1 as landed');
    expect(readFileSync(join(repo, 'heron.txt'), 'utf8')).toContain('from Heron');

    // Land it again.
    await detail.getByRole('button', { name: 'Land again' }).click();
    const again = page.getByRole('dialog', { name: "Land Kestrel's landing again?" });
    await again.getByRole('button', { name: 'Land 1 file again' }).click();
    await expect(again).toBeHidden();
    await expect.poll(() => existsSync(join(repo, 'kestrel.txt'))).toBe(true);
    await expect(detail.getByTestId('landing-detail-state')).toHaveText('In your checkout, not committed');
    await expect(ledger).toContainText('Not committed (2)');
  } finally {
    await app.close();
    removeTemp(root);
    removeTemp(data);
  }
});

import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { removeTemp } from '../test/cleanup.ts';
import { launch, makeRepo, stubDirectoryPicker, userDataDir, openPage } from './helpers.ts';

/**
 * HI-16 gate. Land one fake-agent session, open Bench with Ctrl Shift B and from its top bar button, start a bench of
 * that task on two configurations of the fake agent, and wait until both cells say how the attempt went. Runs against
 * the production build; with ADE_E2E_DEV_URL set the same steps run against the development renderer.
 */
test('HI-16: replay a landed session on two configurations and read both cells', async () => {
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

    // One landed session to replay.
    await page.keyboard.press('Control+n');
    await page.getByLabel('What should the agent do?').fill('edit kestrel.txt from Kestrel');
    await page.getByLabel('Title (optional)').fill('Kestrel');
    await page.getByRole('radio', { name: /Fake agent/ }).check();
    await page.getByRole('button', { name: 'Start session' }).click();
    await expect(page.getByText('Turn 1 · finished')).toBeVisible();
    await page.keyboard.press('Control+7');
    await page.getByRole('button', { name: 'Apply to my checkout' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Apply to my checkout' }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect.poll(() => existsSync(join(repo, 'kestrel.txt'))).toBe(true);

    // The page opens with Ctrl Shift B and from the top bar's More menu; while it is open it is a tab too.
    const nav = page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /^Bench/ });
    await page.keyboard.press('Control+Shift+B');
    await expect(nav).toHaveAttribute('aria-current', 'page');
    await expect(nav).toHaveAttribute('aria-keyshortcuts', 'Control+Shift+B');
    await page.keyboard.press('Control+1');
    await expect(nav).toHaveCount(0);
    await openPage(page, /^Bench/);
    await expect(nav).toHaveAttribute('aria-current', 'page');
    const screen = page.getByRole('main', { name: 'Bench' });
    await expect(screen.getByText('No bench yet')).toBeVisible();

    // New bench: the landed session, two configurations of the fake agent.
    await screen.getByRole('button', { name: 'New bench' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'New bench' });
    await dialog.getByRole('checkbox', { name: /Kestrel/ }).check();
    for (const n of [1, 2]) await dialog.getByRole('group', { name: `Configuration ${n}` }).getByLabel('Agent').selectOption('fake');
    await expect(dialog.getByTestId('bench-plan')).toContainText('2');
    const start = dialog.getByTestId('bench-start');
    await expect(start).toHaveText('Start 2 attempts');
    await start.click();
    await expect(dialog).toBeHidden();

    // Both cells reach a sentence; nothing lands from the bench.
    const cells = screen.getByTestId('bench-cell');
    await expect(cells).toHaveCount(2);
    await expect(screen.getByTestId('bench-summary')).toContainText('2 of 2 attempts done.', { timeout: 60_000 });
    for (const i of [0, 1]) await expect(cells.nth(i)).not.toHaveText(/Waiting for a slot|Running|Scoring/);
    await expect(screen.getByTestId('bench-summary')).toContainText('Few tasks');

    // The evidence panel opens from a cell, and Land is off with the reason.
    await cells.first().click();
    const evidence = screen.getByTestId('bench-evidence');
    await expect(evidence).toContainText('Closeness to what landed');
    await expect(evidence.getByRole('button', { name: 'Land', exact: true })).toBeDisabled();
    await expect(evidence).toContainText('Nothing lands from a bench');
    if (process.env.ADE_SHOTS) await page.screenshot({ path: `${process.env.ADE_SHOTS}/bench.png` });
  } finally {
    await app.close();
    removeTemp(root);
    removeTemp(data);
  }
});

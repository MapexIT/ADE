import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { removeTemp } from '../test/cleanup.ts';
import { launch, userDataDir } from './helpers.ts';

const PULL = 'https://github.com/acme/demo/pull/9';

test('AP-16: the GitHub check period is set in General, and a merged pull request of yours is a notification', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ade-pulse-'));
  const stateFile = join(dir, 'gh.json');
  const mine = { number: 9, title: 'Faster start', url: PULL };
  const write = (pulse: unknown) => writeFileSync(stateFile, JSON.stringify({ requested: [], pulse }));
  write({ open: [{ ...mine, checks: 'PENDING' }], done: [] });
  const data = userDataDir();
  let { app, page } = await launch(data, { ADE_FAKE_GH_ENTRY: resolve(__dirname, 'fixtures/fake-gh.mjs'), ADE_FAKE_GH_STATE: stateFile });
  try {
    await page.getByRole('button', { name: 'Done' }).click();

    // Settings, General: how often ADE checks GitHub, kept after saving.
    await page.keyboard.press('Control+,');
    const settings = page.getByRole('dialog', { name: 'Settings' });
    const period = settings.locator('#settings-general').getByLabel('Check GitHub for pull request updates');
    await expect(period).toHaveValue('3');
    await period.selectOption({ label: 'Every minute' });
    if (process.env.ADE_SHOTS) await page.screenshot({ path: join(process.env.ADE_SHOTS, 'github-check-setting.png') });
    await settings.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(settings).toBeHidden();
    await page.keyboard.press('Control+,');
    await expect(period).toHaveValue('1');
    await settings.getByRole('button', { name: 'Close', exact: true }).click();

    // Muted, so the notification comes into the drawer (AP-15).
    await page.getByRole('button', { name: /^Needs you/ }).click();
    await page.getByRole('dialog', { name: 'Needs you' }).getByRole('button', { name: 'Mute notifications' }).click();
    await page.keyboard.press('Escape');

    // The first check only remembers. The watch is off in end-to-end runs, so each check is asked for here.
    const check = async () => {
      await page.getByRole('button', { name: /Coding CLIs/ }).click();
      await page.getByRole('button', { name: /Check again/ }).first().click();
      await page.keyboard.press('Escape');
    };
    await check();
    const drawer = page.getByRole('complementary', { name: 'Notifications' });
    await page.waitForTimeout(1000);
    await expect(drawer).toBeHidden();

    // Merged on GitHub since: the next check says so.
    write({ open: [], done: [{ ...mine, state: 'MERGED' }] });
    await check();
    await expect(drawer).toBeVisible({ timeout: 15_000 });
    await expect(drawer.getByRole('heading', { name: 'Your pull request was merged' })).toBeVisible();
    await expect(drawer).toContainText('#9 Faster start (acme/demo)');
    if (process.env.ADE_SHOTS) await page.screenshot({ path: join(process.env.ADE_SHOTS, 'pull-merged.png') });
    await app.close();

    // The period is still one minute after a restart.
    ({ app, page } = await launch(data, { ADE_FAKE_GH_ENTRY: resolve(__dirname, 'fixtures/fake-gh.mjs'), ADE_FAKE_GH_STATE: stateFile }));
    await expect(page.getByRole('button', { name: /^Needs you/ })).toBeVisible();
    await page.keyboard.press('Control+,');
    await expect(page.getByRole('dialog', { name: 'Settings' }).getByLabel('Check GitHub for pull request updates')).toHaveValue('1');
  } finally {
    await app.close();
    removeTemp(dir);
  }
});

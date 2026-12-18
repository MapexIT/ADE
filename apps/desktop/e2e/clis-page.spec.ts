import { expect, test } from '@playwright/test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { launch, userDataDir } from './helpers.ts';

/** What the "CLIs" answer when asked for their limits (the stand-in for `codex app-server` and Claude Code's /usage). */
const limits = (codexUsed: number) => [
  { agent: 'codex', plan: 'plus', windows: [{ label: '5h limit', usedPercent: codexUsed, resetsAt: null }, { label: 'Weekly limit', usedPercent: 10, resetsAt: null }] },
  { agent: 'claude-code', state: 'signed-out', reason: 'Nobody is signed in to Claude Code. Sign in through Claude Code itself.', windows: [] },
];

test('ST-09: the CLIs page shows each CLI with what its own /status or /usage says is left, refreshed while in focus', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ade-clis-'));
  const file = join(dir, 'limits.json');
  writeFileSync(file, JSON.stringify(limits(40)));
  const dev = process.env.ADE_E2E_DEV_URL;
  const { app, page } = await launch(userDataDir(), { ADE_FAKE_CLI_LIMITS: file, ...(dev ? { ELECTRON_RENDERER_URL: dev } : {}) });
  try {
    await page.getByRole('button', { name: 'Done' }).click();

    // Settings, General: refresh every 10 seconds.
    await page.keyboard.press('Control+,');
    const settings = page.getByRole('dialog', { name: 'Settings' });
    const refresh = settings.locator('#settings-general').getByLabel('Refresh the CLIs page');
    await expect(refresh).toHaveValue('30');
    await refresh.selectOption({ label: 'Every 10 seconds' });
    await settings.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(settings).toBeHidden();

    // The window has focus as far as the page can tell, whatever the desktop the test runs on is doing.
    await page.evaluate(() => {
      Object.defineProperty(document, 'hasFocus', { value: () => true, configurable: true });
      window.dispatchEvent(new Event('focus'));
    });
    await page.keyboard.press('Control+Shift+Y');
    await expect(page.getByRole('heading', { name: 'CLIs', exact: true })).toBeVisible();

    const codex = page.getByTestId('clis-limits-codex');
    await expect(codex.getByTestId('clis-left').first()).toHaveText('60% left');
    await expect(codex).toContainText('plus plan');
    await expect(codex.getByRole('meter', { name: '5h limit: 60% left' })).toBeVisible();
    await expect(page.getByTestId('clis-tightest-codex')).toHaveText('60% left at most');
    await expect(page.getByTestId('clis-limits-at-codex')).toContainText('According to the CLI');
    await expect(page.getByTestId('clis-limits-claude-code')).toContainText('Nobody is signed in to Claude Code');
    await expect(page.getByTestId('clis-refresh')).toContainText('every 10 seconds');
    if (process.env.ADE_SHOTS) await page.screenshot({ path: `${process.env.ADE_SHOTS}/clis-page.png` });

    // The CLI's answer changes; the page shows it at its next refresh without anything pressed.
    writeFileSync(file, JSON.stringify(limits(75)));
    await expect(codex.getByTestId('clis-left').first()).toHaveText('25% left', { timeout: 20_000 });

    // Out of focus it asks nothing and says so.
    await page.evaluate(() => {
      Object.defineProperty(document, 'hasFocus', { value: () => false, configurable: true });
      window.dispatchEvent(new Event('blur'));
    });
    await expect(page.getByTestId('clis-refresh')).toContainText('Paused while ADE is not in focus');
    writeFileSync(file, JSON.stringify(limits(90)));
    await page.waitForTimeout(12_000);
    await expect(codex.getByTestId('clis-left').first()).toHaveText('25% left');

    // Back in focus: refreshed at once.
    await page.evaluate(() => {
      Object.defineProperty(document, 'hasFocus', { value: () => true, configurable: true });
      window.dispatchEvent(new Event('focus'));
    });
    await expect(codex.getByTestId('clis-left').first()).toHaveText('10% left');
  } finally {
    await app.close();
  }
});

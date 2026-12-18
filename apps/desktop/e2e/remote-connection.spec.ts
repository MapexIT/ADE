import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

const CONTROL_NAMES = ['Connect', 'Disconnect', 'Check connection', 'Reconnect now'];

/** None of the connection controls are on the page: not rendered at all, not merely disabled. */
async function expectNoControls(page: Page) {
  await expect(page.getByTestId('remote-connection')).toHaveCount(0);
  for (const name of CONTROL_NAMES) await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0);
}

/** Every page tab and top-bar control is on screen at this window width; nothing in the bar scrolls or overflows. */
async function expectBarFits(app: ElectronApplication, page: Page, width: number) {
  await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0]?.setSize(w, 800), width);
  await expect.poll(() => page.evaluate(() => window.outerWidth)).toBe(width);
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const header = document.querySelector('header')!;
          const nav = header.querySelector<HTMLElement>('nav[aria-label="Main"]')!;
          const out: string[] = [];
          if (nav.scrollWidth > nav.clientWidth + 1) out.push(`page tabs scroll (${nav.scrollWidth} > ${nav.clientWidth})`);
          if (header.scrollWidth > header.clientWidth + 1) out.push(`top bar overflows (${header.scrollWidth} > ${header.clientWidth})`);
          for (const el of header.querySelectorAll<HTMLElement>('button')) {
            const r = el.getBoundingClientRect();
            if (r.width === 0 && r.height === 0) continue;
            if (r.left < 0 || r.right > window.innerWidth + 0.5) out.push(`${el.getAttribute('aria-label') ?? el.textContent?.trim()} is off screen`);
          }
          return out;
        }),
      { message: `top bar at ${width} px` },
    )
    .toEqual([]);
}

/**
 * HI-17 connection controls: shown only while a remote workspace is the current one. ADE_REMOTE_TEST_HOME makes this
 * machine stand in for the remote one (ADE's helper runs with Electron's Node, and Check connection's probe too), so
 * no real ssh or network is used.
 */
test('HI-17: remote connection controls: check, disconnect, connect, reconnect now, hidden for a local workspace', async () => {
  const localRepo = makeRepo();
  const remoteRepo = makeRepo();
  const remoteHome = mkdtempSync(join(tmpdir(), 'ade-e2e-remote-home-'));
  const { app, page } = await launch(userDataDir(), { ADE_REMOTE_TEST_HOME: remoteHome });
  await page.getByRole('button', { name: 'Done' }).click();

  // A local workspace shows none of the controls.
  await stubDirectoryPicker(app, localRepo);
  const switcher = page.getByRole('button', { name: 'Switch workspace' });
  await switcher.click();
  await page.getByRole('menuitem', { name: /Open repository/ }).click();
  await expect(switcher).toContainText('demo-repo');
  await expectNoControls(page);

  // Add a remote workspace: the control appears in the top bar.
  await switcher.click();
  await page.getByRole('menuitem', { name: 'Add remote workspace…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add remote workspace' });
  await dialog.getByLabel('Host').fill('devbox');
  await dialog.getByLabel('Repository folder on the remote computer').fill(remoteRepo);
  await dialog.getByRole('button', { name: 'Test connection' }).click();
  await expect(dialog.getByRole('region', { name: 'Connection test' })).toContainText('Ready to add.');
  await dialog.getByRole('button', { name: 'Add workspace' }).click();
  await expect(dialog).toBeHidden();
  await expect(switcher).toContainText('on devbox');

  const chip = page.getByTestId('remote-connection');
  await expect(chip).toHaveAccessibleName(/^Remote connection: Connected to devbox · \d+ ms$/);
  // UI-R8: with the connection button in the bar, the page tabs still fill the width up to the right-hand group.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const header = document.querySelector('header')!;
        const nav = header.querySelector<HTMLElement>('nav[aria-label="Main"]')!;
        const gap = header.querySelector('[data-fit-right]')!.getBoundingClientRect().left - nav.getBoundingClientRect().right;
        return gap <= 13 && nav.scrollWidth <= nav.clientWidth + 1;
      }),
    )
    .toBe(true);
  // In a narrow window the connection button takes part in the top bar fit: every tab and control stays on screen,
  // and the button keeps its state in its name and tooltip when its words go.
  for (const width of [960, 1024, 1280]) await expectBarFits(app, page, width);
  await expect(chip).toHaveAccessibleName(/^Remote connection: Connected to devbox/);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1440, 900));
  await chip.click();
  const pop = page.getByRole('dialog', { name: 'Connection to devbox' });
  const state = pop.getByTestId('remote-connection-state');
  await expect(state).toHaveText(/^Connected to devbox · \d+ ms$/);
  for (const name of CONTROL_NAMES) {
    const button = pop.getByRole('button', { name, exact: true });
    await expect(button).toBeVisible();
    // At least 32 px targets.
    const box = await button.boundingBox();
    expect(box && box.height >= 32 && box.width >= 32).toBe(true);
  }
  await expect(pop).toContainText('Automatic reconnect is on; waits double up to 5 min.');

  // Check connection: a real round trip, the state unchanged.
  await pop.getByRole('button', { name: 'Check connection' }).click();
  await expect(pop.getByTestId('remote-connection-check')).toHaveText(/^Check passed\. Connected to devbox · \d+ ms round trip to ADE's helper\.$/);
  await expect(state).toHaveText(/^Connected to devbox/);

  // Disconnect: a deliberate state; no automatic reconnect.
  await pop.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect(state).toHaveText('Disconnected from devbox by you. ADE does not reconnect until you press Connect.');
  await expect(chip).toContainText('Disconnected by you');
  await expect(pop.getByRole('button', { name: 'Disconnect', exact: true })).toBeDisabled();
  await pop.getByRole('button', { name: 'Check connection' }).click();
  await expect(pop.getByTestId('remote-connection-check')).toHaveText(/^Check passed\. ssh reached devbox in \d+ ms\. ADE stays disconnected until you press Connect\.$/);
  await expect(state).toHaveText(/^Disconnected from devbox by you/);
  // The longest short state still fits a narrow window.
  await page.keyboard.press('Escape');
  await expectBarFits(app, page, 960);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1440, 900));
  await chip.click();
  await page.screenshot({ path: process.env.ADE_REMOTE_SHOTS ? join(process.env.ADE_REMOTE_SHOTS, 'remote-connection.png') : join(tmpdir(), 'ade-remote-connection.png') });

  // Connect, then Reconnect now drops and reopens the connection.
  await pop.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(state).toHaveText(/^Connected to devbox/);
  await expect(pop.getByRole('button', { name: 'Connect', exact: true })).toBeDisabled();
  await pop.getByRole('button', { name: 'Reconnect now' }).click();
  await expect(state).toHaveText(/^Connected to devbox/);
  await page.keyboard.press('Escape');

  // Back to the local workspace: the controls are gone again.
  await switcher.click();
  await page.getByRole('menuitem').filter({ hasText: 'demo-repo' }).filter({ hasNotText: /on devbox|from the list/ }).click();
  await expect(switcher).not.toContainText('on devbox');
  await expectNoControls(page);

  // The longest wait is a setting, checked before it is saved.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  const wait = settings.getByLabel('Longest wait between reconnect attempts (seconds)');
  await expect(wait).toHaveValue('300');
  await wait.fill('2');
  await expect(settings.getByRole('alert')).toContainText('The longest wait must be a whole number of seconds from 5 to 3600.');
  await wait.fill('60');
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(settings).toBeHidden();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Settings' }).getByLabel('Longest wait between reconnect attempts (seconds)')).toHaveValue('60');
  await app.close();
});

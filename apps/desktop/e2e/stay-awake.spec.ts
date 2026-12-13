import { expect, test, type ElectronApplication } from '@playwright/test';
import { launch, makeRepo, openPage, stubDirectoryPicker, userDataDir } from './helpers.ts';

interface PowerHook {
  source: { suspend(): void; resume(sleptMs?: number): void; setBattery(on: boolean): void };
  status(): { holding: boolean; reason: string; sessions: number };
}

/** The `ADE_POWER_TEST` stand-in in main (see `src/main/awake.ts`). */
const hold = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { __adePowerTest: PowerHook }).__adePowerTest.status());

test('PL-16: a working session keeps the computer awake, sleep is recorded on the timeline, and the hold ends with the turn', async () => {
  const repo = makeRepo();
  const { app, page } = await launch(userDataDir(), { ADE_POWER_TEST: '1' });
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  // Nothing is held, and nothing is shown, before a session works.
  expect(await hold(app)).toMatchObject({ holding: false, reason: 'idle' });
  const chip = page.getByTestId('stay-awake-chip');
  await expect(chip).toHaveCount(0);

  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('scenario hang');
  await page.getByLabel('Title (optional)').fill('Long task');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('button', { name: /Cancel turn/ })).toBeVisible();
  await expect(page.getByText('Starting a long task.').first()).toBeVisible();

  // The chip says what the OS really gives.
  await expect(chip).toHaveAccessibleName('Keeping this computer awake · 1 session');
  await expect.poll(async () => (await hold(app)).holding).toBe(true);

  // The computer sleeps anyway (the lid closed): suspend, then resume after 2 h 10 min.
  await app.evaluate((_electron, sleptMs) => {
    const hook = (globalThis as unknown as { __adePowerTest: PowerHook }).__adePowerTest;
    hook.source.suspend();
    hook.source.resume(sleptMs);
  }, 2 * 3_600_000 + 10 * 60_000);
  const session = page.getByRole('main', { name: 'Session' });
  await expect(session.getByText('The computer slept for 2 h 10 min')).toBeVisible();
  // Still held after waking: the session still works.
  expect(await hold(app)).toMatchObject({ holding: true, sessions: 1 });

  // Observe does not call the agent quiet: slept time is not silence.
  await openPage(page, 'Observe');
  await expect(page.getByText(/Quiet for \d+ min/)).toHaveCount(0);
  await expect(page.getByText(/quiet for \d+ min/)).toHaveCount(0);
  await page.keyboard.press('Control+1');

  // Cancelling the turn ends the hold, and the chip goes.
  await page.getByRole('button', { name: /Cancel turn/ }).click();
  await expect(chip).toHaveCount(0);
  await expect.poll(async () => (await hold(app)).holding).toBe(false);
  await app.close();
});

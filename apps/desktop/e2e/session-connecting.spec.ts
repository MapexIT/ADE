import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('WA-14: a session at rest connects while the user writes, and shows it until the agent is there', async () => {
  const dir = userDataDir();
  const first = await launch(dir);
  await first.page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(first.app, makeRepo());
  await first.page.keyboard.press('Control+o');
  await expect(first.page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  await first.page.keyboard.press('Control+n');
  await first.page.getByLabel('What should the agent do?').fill('say One.');
  await first.page.getByRole('radio', { name: /Fake agent/ }).check();
  await first.page.getByRole('button', { name: 'Start session' }).click();
  await expect(first.page.getByRole('main', { name: 'Session' }).getByText('Turn 1 · finished')).toBeVisible({ timeout: 20_000 });
  await first.app.close();

  // Opened again, no agent runs for the session, and this one takes its time to start.
  const { app, page } = await launch(dir, { ADE_FAKE_INIT_DELAY_MS: '4000' });
  const session = page.getByRole('main', { name: 'Session' });
  const composer = page.getByRole('textbox', { name: /^Message Fake agent/ });
  await expect(composer).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('now-connecting')).toHaveCount(0);

  await composer.pressSequentially('say Two.');
  await expect(page.getByTestId('now-line')).toContainText('Connecting to the agent');
  await expect(page.getByTestId('now-connecting')).toBeVisible();
  await expect(page.getByTestId('session-header').getByRole('img', { name: 'Agent starting' })).toBeVisible();
  const running = () => page.evaluate(() => document.getAnimations().some((a) => (a as CSSAnimation).animationName === 'ade-connecting'));
  expect(await running()).toBe(true);

  // Sent before the agent is there: the message stays in view, and goes out by itself.
  await composer.press('Enter');
  await expect(session.getByText('say Two.')).toBeVisible();
  await expect(session.getByText('Queued · sent when the agent is connected')).toBeVisible();
  await expect(session.getByRole('button', { name: 'Send it now' })).toHaveCount(0);
  if (process.env.ADE_SHOTS) await page.screenshot({ path: `${process.env.ADE_SHOTS}/connecting.png` });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await running()).toBe(false);
  await expect(session.getByText('Turn 2 · finished')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('now-connecting')).toHaveCount(0);
  await app.close();
});

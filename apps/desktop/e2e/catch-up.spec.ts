import { dirname } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { removeTemp } from '../test/cleanup.ts';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

async function startSession(page: Page, title: string, prompt: string) {
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill(prompt);
  await page.getByLabel('Title (optional)').fill(title);
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
  await expect(page.getByText('Turn 1 · finished')).toBeVisible({ timeout: 30_000 });
}

test('PL-07: a session that moved while another was on screen shows a dot and appears in Catch up', async () => {
  const data = userDataDir();
  const repo = makeRepo();
  const { app, page } = await launch(data);
  try {
    // The seen rule needs a focused window; a test runner's window may not have the OS focus.
    await page.evaluate(() => {
      document.hasFocus = () => true;
      window.dispatchEvent(new Event('focus'));
    });
    await page.getByRole('button', { name: 'Done' }).click();
    await stubDirectoryPicker(app, repo);
    await page.keyboard.press('Control+o');
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

    await page.keyboard.press('Control+1');
    await startSession(page, 'Session A', 'say done');
    await startSession(page, 'Session B', 'edit b.txt two');
    const list = page.getByRole('complementary', { name: 'Sessions' });
    const dotA = list.getByRole('button', { name: /Session A/ }).getByRole('img', { name: 'New since you last looked' });
    // Always shown, so Catch up is reachable without the shortcut; the count appears only with news.
    const catchUp = list.getByRole('button', { name: 'Catch up', exact: true });
    await expect(list.getByRole('button', { name: /^Catch up/ })).toBeVisible();

    // Session A gets a second turn that ends only after Session B is on screen again.
    await list.getByText('Session A', { exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Session A' })).toBeVisible();
    // On screen for more than 1.5 seconds: seen up to the end of its first turn.
    await page.waitForTimeout(2000);
    await page.getByLabel('Message Fake agent').fill('sleep 3000\nsay second');
    await page.getByRole('button', { name: /^Send to (?!agent$)/ }).click();
    await list.getByText('Session B', { exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Session B' })).toBeVisible();

    await expect(list.getByRole('button', { name: 'Catch up 1' })).toBeVisible({ timeout: 20_000 });
    await expect(dotA).toBeVisible();
    await page.keyboard.press('Control+Shift+J');
    const dialog = page.getByRole('dialog', { name: 'Catch up' });
    const sectionA = dialog.getByRole('region', { name: /^Session A/ });
    await expect(sectionA).toBeFocused();
    await expect(sectionA.getByText('Turn 2 finished.')).toBeVisible();
    await expect(sectionA.getByText('Agent: second')).toBeVisible();
    await expect(dialog.getByRole('region', { name: /^Session B/ })).toHaveCount(0);

    await page.keyboard.press('m');
    await expect(dialog.getByText('You are up to date.')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(dotA).toHaveCount(0);
    await expect(catchUp).toBeVisible();

    // A session on screen never shows news: Session B's own new turn does not raise the count.
    await page.getByLabel('Message Fake agent').fill('say third');
    await page.getByRole('button', { name: /^Send to (?!agent$)/ }).click();
    await expect(page.getByText('Turn 2 · finished')).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(3000);
    await expect(catchUp).toBeVisible();
    // And it was marked as seen, so it stays quiet after switching away.
    await list.getByText('Session A', { exact: true }).click();
    await page.waitForTimeout(2500);
    await expect(catchUp).toBeVisible();
    await expect(list.getByRole('img', { name: 'New since you last looked' })).toHaveCount(0);
    // The button opens the same dialog.
    await catchUp.click();
    await expect(dialog.getByText('You are up to date.')).toBeVisible();
  } finally {
    await app.close();
    removeTemp(data);
    removeTemp(dirname(repo));
  }
});

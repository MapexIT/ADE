import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('SR-02: the prompt of a session waiting for a free slot shows, can be edited, and is sent as edited', async () => {
  const repo = makeRepo();
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  // PL-02: one at once, so the second session waits as Queued.
  await page.keyboard.press('Control+,');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByLabel('Agents working at once (normal method)').fill('1');
  await settings.getByRole('button', { name: 'Save', exact: true }).last().click();
  await expect(page.getByText('Settings saved.')).toBeVisible();
  await page.keyboard.press('Escape');

  const start = async (prompt: string, title: string) => {
    await page.keyboard.press('Control+n');
    await page.getByLabel('What should the agent do?').fill(prompt);
    await page.getByLabel('Title (optional)').fill(title);
    await page.getByRole('radio', { name: /Fake agent/ }).check();
    await page.getByRole('button', { name: 'Start session' }).click();
  };
  await start('hang', 'Busy one');
  await expect(page.getByRole('button', { name: 'Cancel turn' })).toBeVisible();
  await start('say first words', 'Waiting one');

  // Before the fix the timeline showed only "The worktree is being prepared" and the prompt was nowhere.
  await expect(page.getByText('Waiting for a free slot')).toBeVisible();
  const queued = page.getByLabel('Queued messages');
  await expect(queued).toContainText('say first words');
  await queued.getByRole('button', { name: 'Edit' }).click();
  await queued.getByLabel('Edit queued message').fill('say edited words');
  await queued.getByRole('button', { name: 'Save' }).click();
  await expect(queued).toContainText('say edited words');

  // Free the slot: the waiting session starts and sends the edited prompt.
  const list = page.getByRole('complementary', { name: 'Sessions' });
  await list.getByText('Busy one', { exact: true }).click();
  await page.getByRole('button', { name: 'Cancel turn' }).click();
  await list.getByText('Waiting one', { exact: true }).click();
  await expect(page.getByRole('region', { name: 'Final answer' })).toContainText('edited words');
  await app.close();
});

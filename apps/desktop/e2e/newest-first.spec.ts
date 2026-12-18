import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('WA-01: a long conversation opens at its end after a restart, and older parts load when scrolled to', async () => {
  const repo = makeRepo();
  const data = userDataDir();
  let { app, page } = await launch(data);
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  // 150 long thoughts, each followed by a file read: 300 timeline items, more than are ever sent whole.
  const lines = Array.from({ length: 150 }, (_, i) => `think Thought number ${i} ${'detail '.repeat(70)}\nread f${i}.ts`);
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill([...lines, 'say The newest answer.'].join('\n'));
  await page.getByLabel('Title (optional)').fill('Long session');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByText('The newest answer.', { exact: true })).toBeVisible({ timeout: 60_000 });

  await app.close();
  ({ app, page } = await launch(data));
  await expect(page.getByRole('heading', { name: 'Long session' })).toBeVisible();
  // The end is in view without scrolling.
  await expect(page.getByText('The newest answer.', { exact: true })).toBeInViewport();

  // The first thought was sent without its text; scrolled to, its text comes.
  const timeline = page.locator('[data-index]').first().locator('xpath=ancestor::div[contains(@class,"overflow-auto")][1]');
  // The agent's work is folded into a line; unfolded, its steps show.
  await page.getByTestId('work-line').first().click();
  await timeline.evaluate((el) => (el.scrollTop = 0));
  const first = page.locator('details', { hasText: 'Thinking' }).first();
  await first.locator('summary').click();
  await expect(first).toContainText('Thought number 0', { timeout: 10_000 });
  await expect(first).not.toContainText('Loading…');
  await app.close();
});

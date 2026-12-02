import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('WA-17: a finished turn sets its final answer apart with a copy button', async () => {
  const repo = makeRepo();
  const data = userDataDir();
  const { app, page } = await launch(data);
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('think Looking around\nsay All done: the answer is 42.');
  await page.getByLabel('Title (optional)').fill('Answer task');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByText('Turn 1 · finished')).toBeVisible();

  const answer = page.getByRole('region', { name: 'Final answer' });
  await expect(answer).toContainText('All done: the answer is 42.');
  const copy = answer.getByRole('button', { name: 'Copy final answer' });
  await copy.click();
  await expect(answer.getByText('Copied', { exact: true })).toBeVisible();
  const clip = await app.evaluate(({ clipboard }) => clipboard.readText());
  expect(clip).toBe('All done: the answer is 42.');
  if (process.env.ADE_SHOTS) await page.screenshot({ path: `${process.env.ADE_SHOTS}/final-answer.png` });
  await app.close();
});

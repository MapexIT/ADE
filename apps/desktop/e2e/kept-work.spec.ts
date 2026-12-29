import { expect, test, type Page } from '@playwright/test';
import { launch, makeRepo, openPage, stubDirectoryPicker, userDataDir } from './helpers.ts';

async function startSession(page: Page, prompt: string) {
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill(prompt);
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await expect(page.getByRole('radio', { name: /Fake agent/ })).toBeChecked();
  await page.getByRole('button', { name: 'Start session' }).click();
}

test('RV-02, PL-11, AP-07: a review and a typed message outlast other pages, and Needs you answers across repositories', async () => {
  test.setTimeout(180_000);
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, makeRepo('first-repo'));
  await page.keyboard.press('Control+o');
  const repository = page.getByRole('button', { name: 'Switch workspace' });
  await expect(repository).toContainText('first-repo');
  await startSession(page, 'edit one.txt first\nedit two.txt second\nask npm test');
  await expect(page.getByTestId('session-header')).toContainText(/Waiting|Needs/i, { timeout: 60_000 });
  await page.getByLabel('Message Fake agent').fill('still thinking about this');

  // Another repository, without a session: the request is answered from there and nothing switches.
  await stubDirectoryPicker(app, makeRepo('second-repo'));
  await page.keyboard.press('Control+o');
  await expect(repository).toContainText('second-repo');
  await expect(page.getByText('No session selected')).toBeVisible();
  await page.getByRole('button', { name: /^Needs you/ }).first().click();
  const needsYou = page.getByRole('dialog', { name: 'Needs you' });
  await expect(needsYou.getByRole('option').first()).toBeVisible();
  await page.keyboard.press('a');
  await expect(needsYou.getByText(/npm test/)).toHaveCount(0, { timeout: 30_000 });
  await page.keyboard.press('Escape');
  await expect(repository).toContainText('second-repo');

  // Back: the typed message is there.
  await repository.click();
  await page.getByRole('menuitem', { name: /first-repo/ }).or(page.getByRole('option', { name: /first-repo/ })).first().click();
  await expect(page.getByLabel('Message Fake agent')).toHaveValue('still thinking about this');
  await expect(page.getByText('Turn 1 · finished')).toBeVisible({ timeout: 60_000 });

  // A review keeps its message and the file left out.
  await page.keyboard.press('Control+2');
  const files = page.getByRole('complementary', { name: 'Changed files' });
  await expect(files.getByRole('checkbox')).toHaveCount(2);
  await files.getByRole('checkbox').first().uncheck();
  await page.getByPlaceholder(/^Commit message/).fill('Only the second file');
  await openPage(page, 'Sessions');
  await page.keyboard.press('Control+2');
  await expect(page.getByPlaceholder(/^Commit message/)).toHaveValue('Only the second file');
  await expect(files.getByRole('checkbox').first()).not.toBeChecked();
  await expect(files.getByRole('checkbox').nth(1)).toBeChecked();
  await app.close();
});

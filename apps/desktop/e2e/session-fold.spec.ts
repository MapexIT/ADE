import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('WA-04: the session header and the message area fold to one row, and the choice is kept', async () => {
  const repo = makeRepo();
  const data = userDataDir();
  let { app, page } = await launch(data);
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('say Hello.');
  await page.getByLabel('Title (optional)').fill('Fold task');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: 'Fold task' })).toBeVisible();
  await expect(page.getByTestId('session-header').getByText('Ready for review', { exact: true })).toBeVisible();

  // Both start open: everything shows.
  const header = page.getByTestId('session-header');
  await expect(header.getByTestId('session-header-meta')).toBeVisible();
  await expect(header.getByTestId('header-indicators')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Attach file' })).toBeVisible();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/fold-open.png` });

  // Folded header: one row with the name, the state and what is on or off.
  const foldHeader = page.getByRole('button', { name: 'Fold the session header' });
  await expect(foldHeader).toHaveAttribute('aria-expanded', 'true');
  await foldHeader.click();
  await expect(header.getByTestId('session-header-meta')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Session menu' })).toHaveCount(0);
  await expect(header.getByRole('heading', { name: 'Fold task' })).toBeVisible();
  await expect(header.getByRole('img', { name: 'Auto answers: off' })).toBeVisible();
  await expect(header.getByRole('img', { name: 'Markdown replies: on' })).toBeVisible();
  await expect(header.getByRole('img', { name: /^Sandbox: / })).toBeVisible();

  // Folded message area: the message box, Send and the fold button.
  await page.getByRole('button', { name: 'Fold the message area' }).click();
  await expect(page.getByRole('button', { name: 'Attach file' })).toHaveCount(0);
  await expect(page.getByRole('radiogroup', { name: 'Prompt style' })).toBeHidden();
  const box = page.getByRole('textbox', { name: 'Message Fake agent' });
  await expect(box).toBeVisible();
  await expect(page.getByRole('button', { name: /^Send to / })).toBeVisible();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/fold-closed.png` });

  // Sending still works folded.
  await box.fill('say Still here.');
  await box.press('Enter');
  await expect(page.getByText('Still here.', { exact: true }).first()).toBeVisible();
  await app.close();

  // The choice is kept across a restart.
  ({ app, page } = await launch(data));
  await expect(page.getByRole('heading', { name: 'Fold task' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open the session header' })).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('button', { name: 'Attach file' })).toHaveCount(0);

  // And both open again.
  await page.getByRole('button', { name: 'Open the session header' }).click();
  await page.getByRole('button', { name: 'Open the message area' }).click();
  await expect(page.getByTestId('session-header').getByTestId('session-header-meta')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Attach file' })).toBeVisible();
  await app.close();
});

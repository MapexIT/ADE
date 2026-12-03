import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('SR-12: ask aside on a working session, see the answer, and Send to the agent fills the message box', async () => {
  const repo = makeRepo();
  const data = userDataDir();
  const { app, page } = await launch(data);
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('scenario hang');
  await page.getByLabel('Title (optional)').fill('Long task');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('button', { name: /Cancel turn/ })).toBeVisible();
  // The turn is under way (the hang scenario says this, then waits until cancelled).
  await expect(page.getByText('Starting a long task.').first()).toBeVisible();

  // Ctrl Shift A opens the same box as the button; its sentence describes the question field.
  await page.keyboard.press('Control+Shift+A');
  const question = page.getByLabel('Your side question');
  await expect(question).toBeFocused();
  await expect(question).toHaveAccessibleDescription('Asked aside: the agent keeps working and does not see this');
  await question.fill('say It is still on the long task.');
  await page.getByRole('form', { name: 'Ask aside' }).getByRole('button', { name: 'Ask aside', exact: true }).click();

  const card = page.getByTestId('aside-card');
  await expect(card.getByTestId('aside-answer')).toHaveText('It is still on the long task.', { timeout: 30_000 });
  await expect(card).toContainText('Answered');
  await expect(card).toContainText('Read-only · Not sandboxed');
  await expect(card).toContainText('Using a brief from ADE');
  await card.getByRole('button', { name: 'Show what was sent' }).click();
  await expect(card.getByTestId('aside-sent')).toContainText("The task, in the user's words:");
  await expect(page.getByTestId('asides-toggle')).toContainText('Asides (1)');

  // The session is still working and its timeline has no aside in it.
  await expect(page.getByRole('button', { name: /Cancel turn/ })).toBeVisible();
  await expect(page.getByRole('main', { name: 'Session' }).getByText('say It is still on the long task.')).toHaveCount(1);

  await card.getByRole('button', { name: 'Send to the agent' }).click();
  const composer = page.locator('textarea[id^="composer-"]');
  await expect(composer).toHaveValue('I asked aside: say It is still on the long task.\n\nThe answer was:\nIt is still on the long task.');
  await expect(composer).toBeFocused();
  // Nothing was sent: still one turn, still working.
  await expect(page.getByRole('button', { name: /Cancel turn/ })).toBeVisible();
  if (process.env.ADE_SHOTS) await page.screenshot({ path: `${process.env.ADE_SHOTS}/aside.png` });
  await app.close();
});

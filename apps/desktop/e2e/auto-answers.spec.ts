import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('AP-10/AP-11: the agent asks; the user answers, then Auto Answers picks the recommended option every time', async () => {
  const repo = makeRepo();
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('form Which approach? | Rewrite | Patch it (Recommended)\nsay Done.');
  await page.getByLabel('Title (optional)').fill('Question task');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();

  // The question waits for the user, with the recommended answer marked and chosen.
  const card = page.getByTestId('question-card');
  await expect(card).toContainText('Which approach?');
  await expect(card.getByRole('radio', { name: /Patch it \(Recommended\)/ })).toBeChecked();
  await expect(card.getByText('Recommended', { exact: true })).toBeVisible();
  await card.getByRole('radio', { name: 'Rewrite' }).check();
  await card.getByRole('button', { name: 'Send answers' }).click();
  await expect(page.getByText('Turn 1 · finished')).toBeVisible();
  await expect(page.getByText('You answered Rewrite.').first()).toBeVisible();
  await expect(page.getByTestId('question-answered')).toContainText('Rewrite · by you');

  // Auto Answers: a checkbox drawn as one button, off and then lit.
  const toggle = page.getByTestId('auto-answers');
  const box = page.getByRole('checkbox', { name: /Auto Answers/ });
  await expect(toggle).toHaveAttribute('data-state', 'off');
  await expect(toggle).toContainText('Off');
  await expect(box).not.toBeChecked();
  await toggle.click();
  await expect(box).toBeChecked();
  await expect(toggle).toHaveAttribute('data-state', 'on');
  await expect(toggle).toContainText('On');

  const composer = page.getByRole('textbox', { name: /^Message Fake agent in / });
  await composer.fill('form Tests too? | No | Yes (Recommended)\nform Docs? | Later | Now\nsay Kept working.');
  await composer.press('Enter');
  await expect(page.getByText('Turn 2 · finished')).toBeVisible();
  await expect(page.getByText('You answered Yes (Recommended).').first()).toBeVisible();
  await expect(page.getByText('You answered Later.').first()).toBeVisible();
  await expect(page.getByText('Kept working.').first()).toBeVisible();
  await expect(page.getByTestId('question-card')).toHaveCount(0);
  await expect(page.getByTestId('question-answered').filter({ hasText: 'by Auto Answers' })).toHaveCount(2);

  // Off again: the next question waits.
  await toggle.click();
  await expect(toggle).toHaveAttribute('data-state', 'off');
  await composer.fill('form Again? | Yes | No');
  await composer.press('Enter');
  await expect(page.getByTestId('question-card')).toContainText('Again?');
  await app.close();
});

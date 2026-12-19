import { expect, test, type Page } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

async function startSession(page: Page, title: string, prompt: string) {
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill(prompt);
  await page.getByLabel('Title (optional)').fill(title);
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
}

const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join('\\n');

test('PL-21: the review budget meter, Hold with Start anyway, and Review next', async () => {
  test.setTimeout(180_000);
  const repo = makeRepo();
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  // Settings > Agent limits: Hold new sessions over a 5-minute budget.
  await page.keyboard.press('Control+,');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  const budget = settings.getByRole('region', { name: 'Review budget' });
  await budget.getByRole('radio', { name: /Hold new sessions/ }).check();
  await budget.getByLabel('Review budget (minutes)').fill('5');
  await settings.getByRole('button', { name: 'Save', exact: true }).last().click();
  await expect(page.getByText('Settings saved.')).toBeVisible();
  await page.keyboard.press('Escape');

  // 60 changed lines at the default 8 lines a minute: 8 minutes waiting, over the budget.
  await startSession(page, 'Big change', `edit src/a.ts ${lines(60)}\nsay done`);
  await expect(page.getByText('Turn 1 · finished')).toBeVisible();
  const card = page.getByTestId('review-budget');
  await expect(card.getByTestId('review-budget-words')).toHaveText('Over budget · 8 of 5 min · new sessions wait');
  await expect(card.getByRole('meter', { name: /Review waiting: Over budget/ })).toBeVisible();

  // A new session waits, says why, and starts on Start anyway.
  await startSession(page, 'Next task', 'say second');
  const list = page.getByRole('complementary', { name: 'Sessions' });
  await expect(list.getByText('Held · review budget')).toBeVisible();
  await expect(card).toContainText('Next task waits for the review budget');
  await card.getByRole('button', { name: 'Start anyway' }).click();
  await expect(list.getByText('Held · review budget')).toBeHidden();
  await expect(page.getByText('Turn 1 · finished')).toBeVisible();

  // Review next opens the session holding the waiting review, and says why.
  await expect(card.getByTestId('review-next-why')).toHaveText('Next: Big change · The only finished session waiting for review');
  await card.getByRole('button', { name: 'Review next' }).click();
  await expect(page.getByRole('complementary', { name: 'Changed files' })).toContainText('a.ts');
  await app.close();
});

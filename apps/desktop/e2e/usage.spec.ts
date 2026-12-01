import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('ST-08: the Usage panel shows each CLI and updates live while the agent works', async () => {
  const repo = makeRepo();
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('tokens 1000 200\ncost 0.10\nratelimit allowed five_hour 0.2 120\nsay First.');
  await page.getByLabel('Title (optional)').fill('Usage task');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByText('Turn 1 · finished')).toBeVisible();

  // The one-line readout beside the context chip.
  const readout = page.getByTestId('usage-readout');
  await expect(readout).toHaveText('Fake agent today: 1,200 tokens · $0.10');

  // The CLIs popover has a visible Usage button; every installed CLI gets a card.
  await page.getByRole('button', { name: /^Coding CLIs/ }).click();
  await page.getByTestId('cli-usage-open').click();
  const panel = page.getByRole('dialog', { name: 'Usage by CLI' });
  await expect(panel).toBeVisible();
  const card = panel.getByTestId('usage-fake');
  await expect(card.getByTestId('usage-in-fake')).toHaveText('1,000');
  await expect(card.getByTestId('usage-out-fake')).toHaveText('200');
  await expect(card.getByTestId('usage-cost-fake')).toHaveText('$0.10');
  await expect(card.getByTestId('usage-turns-fake')).toHaveText('1');
  await expect(card.getByTestId('usage-limit-fake')).toContainText(/Within the 5-hour limit · 20% used · resets \d\d:\d\d/);
  await expect(card.getByTestId('usage-live-count-fake')).toHaveText('1 live session now');
  await expect(card).toContainText('Context 1%');
  await card.getByRole('button', { name: 'Show as a table' }).click();
  await expect(card.getByTestId('usage-history-table-fake').getByRole('row')).toHaveCount(8);
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();

  // A turn that takes a while: the open panel follows it without being reopened.
  await page.getByRole('textbox', { name: 'Message Fake agent' }).fill('usage 90000 200000\nsleep 2500\ntokens 500 50\ncost 0.30\nratelimit allowed_warning five_hour 0.85 120\nsay Second.');
  await page.getByRole('button', { name: /^Send to (?!agent$)/ }).click();
  await readout.click();
  await expect(panel).toBeVisible();
  await expect(card).toContainText('Context 45%');
  await expect(card.getByTestId('usage-turns-fake')).toHaveText('1');
  await expect(card.getByTestId('usage-turns-fake')).toHaveText('2', { timeout: 15_000 });
  await expect(card.getByTestId('usage-in-fake')).toHaveText('1,500');
  await expect(card.getByTestId('usage-cost-fake')).toHaveText('$0.30');
  await expect(card.getByTestId('usage-limit-fake')).toContainText(/Nearing the 5-hour limit · 85% used/);
  await page.keyboard.press('Escape');

  // Also from the command palette.
  await page.keyboard.press('Control+k');
  await page.getByRole('option', { name: /Show usage by CLI/ }).click();
  await expect(panel).toBeVisible();
  await app.close();
});

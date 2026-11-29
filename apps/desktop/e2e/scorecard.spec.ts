import { dirname } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { removeTemp } from '../test/cleanup.ts';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

async function startSession(page: Page, title: string, prompt: string) {
  await page.keyboard.press('Control+1');
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill(prompt);
  await page.getByLabel('Title (optional)').fill(title);
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
  await expect(page.getByText('Turn 1 · finished')).toBeVisible();
}

test('HI-14: the Scorecard counts a landed and a discarded session and opens the sessions behind a number', async () => {
  const repo = makeRepo();
  const data = userDataDir();
  const { app, page } = await launch(data);
  try {
    await page.getByRole('button', { name: 'Done' }).click();
    await stubDirectoryPicker(app, repo);
    await page.keyboard.press('Control+o');
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

    // Before any session the page says how to fill it.
    await page.keyboard.press('Control+Shift+S');
    const scorecard = page.getByRole('main', { name: 'Scorecard' });
    await expect(scorecard.getByText('No sessions in the last 30 days')).toBeVisible();
    await scorecard.getByRole('button', { name: 'Show all history' }).click();
    await expect(scorecard.getByText('No finished sessions yet')).toBeVisible();

    // Session A is landed.
    await startSession(page, 'Session A', 'edit a.txt one');
    await page.keyboard.press('Control+7');
    await page.getByRole('button', { name: 'Apply to my checkout' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Apply to my checkout' }).click();
    await expect(page.getByText('This session has landed', { exact: true })).toBeVisible();

    // Session B is discarded.
    await startSession(page, 'Session B', 'edit b.txt two');
    await page.keyboard.press('Control+7');
    await page.getByRole('button', { name: 'Discard session' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Discard session' }).click();
    await expect(page.getByText('This session has been discarded', { exact: true })).toBeVisible();

    // Ctrl Shift S from the Sessions page; the period chosen before (All history) is remembered.
    await page.keyboard.press('Control+1');
    await page.keyboard.press('Control+Shift+S');
    await expect(scorecard).toBeVisible();
    await expect(scorecard.getByRole('button', { name: 'All history' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Scorecard' })).toHaveAttribute('aria-current', 'page');
    const row = scorecard.getByRole('row', { name: /Fake agent/ }).first();
    await expect(row).toContainText('1 of 2 (50%)');
    await expect(row).toContainText('Few sessions');

    // A number opens the sessions behind it; Escape closes the list and returns focus to the number.
    const landed = scorecard.getByRole('button', { name: 'Fake agent, landed 1 of 2 (50%), show sessions' });
    await landed.click();
    const evidence = scorecard.getByRole('complementary', { name: /Fake agent · Landed: 2 sessions/ });
    await expect(evidence).toBeVisible();
    const items = evidence.getByRole('listitem');
    await expect(items.filter({ hasText: 'Session A' })).toContainText('Landed');
    await expect(items.filter({ hasText: 'Session B' })).toContainText('Discarded');
    await page.keyboard.press('Escape');
    await expect(evidence).toBeHidden();
    await expect(landed).toBeFocused();

    // Arrow keys move between the numbers.
    await page.keyboard.press('ArrowRight');
    await expect(scorecard.getByRole('button', { name: /^Fake agent, turns to land/ })).toBeFocused();

    // Enter opens that number's sessions; a session opens read-only from there.
    await page.keyboard.press('Enter');
    const turns = scorecard.getByRole('complementary', { name: 'Fake agent · Turns to land: 1 session' });
    await expect(turns.getByRole('listitem')).toHaveCount(1);
    await turns.getByRole('button', { name: 'Open Session A' }).click();
    await expect(page.getByRole('heading', { name: 'Session A' })).toBeVisible();
    await expect(page.getByText('This session has landed. Its history stays here, read-only.')).toBeVisible();
  } finally {
    await app.close();
    removeTemp(dirname(repo));
    removeTemp(data);
  }
});

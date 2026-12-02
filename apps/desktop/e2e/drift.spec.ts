import { dirname } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { removeTemp } from '../test/cleanup.ts';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

/** The same helper both sessions add, on one line with `\n` between lines (the fake agent's `edit`). */
const HELPER = [
  'export function parseDuration(text: string): number {',
  '  const match = /^(\\d+)(ms|s|m|h)$/.exec(text.trim());',
  "  if (!match) throw new Error('Not a duration: ' + text);",
  '  const amount = Number(match[1]);',
  '  switch (match[2]) {',
  "    case 'ms': return amount;",
  "    case 's': return amount * 1000;",
  "    case 'm': return amount * 60_000;",
  '    default: return amount * 3_600_000;',
  '  }',
  '}',
].join('\\n');

async function startSession(page: Page, title: string, prompt: string) {
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill(prompt);
  await page.getByLabel('Title (optional)').fill(title);
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
  await expect(page.getByText('Turn 1 · finished')).toBeVisible();
}

test('PL-12: two sessions add the same block; Integrate lists it, Compare shows it, Tell drafts only, the header says Drift: 1', async () => {
  const repo = makeRepo();
  const data = userDataDir();
  const { app, page } = await launch(data);
  try {
    await page.getByRole('button', { name: 'Done' }).click();
    await stubDirectoryPicker(app, repo);
    await page.keyboard.press('Control+o');
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

    await startSession(page, 'Kestrel', `edit src/lib/time.ts ${HELPER}`);
    // Different words in the second prompt, so the two are not also "Same request".
    await startSession(page, 'Heron', `say Working on the scheduler, adding retries, backoff, jitter, logging and metrics for every queue consumer today.\nedit src/util/duration.ts ${HELPER}`);

    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Integrate' }).click();
    const section = page.getByRole('region', { name: 'Drift' });
    const row = section.getByRole('listitem').filter({ hasText: 'Built twice' });
    // A pass runs 5 s after a turn ends and at most once in 30 s; window focus asks again.
    await expect
      .poll(
        async () => {
          await page.evaluate(() => window.dispatchEvent(new Event('focus')));
          return row.count();
        },
        { timeout: 60_000, intervals: [2000] },
      )
      .toBe(1);
    await expect(row).toContainText('Same 9 lines');
    await expect(row).toContainText('src/lib/time.ts 1 to 9');
    await expect(row).toContainText('src/util/duration.ts 1 to 9');
    await expect(row).toContainText('New');
    await expect(section).toContainText('ADE compares text, not meaning. Similar code can be right.');

    await row.getByRole('button', { name: 'Compare' }).click();
    const compare = page.getByRole('dialog', { name: 'Compare · Built twice' });
    await expect(compare.locator('.monaco-diff-editor')).toBeVisible();
    await expect(compare).toContainText('src/lib/time.ts');
    await compare.getByRole('button', { name: 'Close' }).click();
    await expect(compare).toBeHidden();

    // Tell drafts in Kestrel's message box and opens it; nothing is sent.
    await row.getByRole('button', { name: /^Tell Kestrel/ }).click();
    await expect(page.getByRole('heading', { name: 'Kestrel' })).toBeVisible();
    const box = page.getByRole('textbox', { name: 'Message Fake agent' });
    await expect(box).toHaveValue(/ADE compares text, not meaning/);
    await expect(box).toHaveValue(/Another session, Heron/);
    await page.waitForTimeout(500);
    await expect(page.getByText('Turn 2')).toHaveCount(0);
    await box.fill('');

    const chip = page.getByRole('button', { name: /^Drift: 1 finding/ });
    await expect(chip).toHaveText('Drift: 1');
    await expect(page.getByRole('region', { name: 'Drift found' })).toContainText('Drift found: Heron added the same 9 lines as this session.');

    // Intended quietens it: the chip goes and the row moves under the fold.
    await chip.click();
    await page.getByRole('dialog', { name: 'Drift' }).getByRole('button', { name: 'Intended' }).click();
    await expect(chip).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Drift found' })).toContainText('Marked as intended');
  } finally {
    await app.close();
    removeTemp(dirname(repo));
    removeTemp(data);
  }
});

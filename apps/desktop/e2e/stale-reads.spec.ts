import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { removeTemp } from '../test/cleanup.ts';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('PL-10: a file the agent read changes in the checkout; the chip, card, difference, drafted message and Seen', async () => {
  const repo = makeRepo();
  const data = userDataDir();
  const { app, page } = await launch(data);
  try {
    await page.getByRole('button', { name: 'Done' }).click();
    await stubDirectoryPicker(app, repo);
    await page.keyboard.press('Control+o');
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

    await page.keyboard.press('Control+n');
    await page.getByLabel('What should the agent do?').fill('read README.md\nsay I read the readme.');
    await page.getByLabel('Title (optional)').fill('Reader');
    await page.getByRole('radio', { name: /Fake agent/ }).check();
    await page.getByRole('button', { name: 'Start session' }).click();
    await expect(page.getByRole('heading', { name: 'Reader' })).toBeVisible();
    await expect(page.getByText('Turn 1 · finished')).toBeVisible();
    const chip = page.getByRole('button', { name: /changed elsewhere\. Show stale reads$/ });
    await expect(chip).toHaveCount(0);

    // Someone commits a change to the file in the checkout; ADE notices when the window gains focus.
    writeFileSync(join(repo, 'README.md'), '# Demo, renamed\n');
    execFileSync('git', ['commit', '-q', '-am', 'Rename the demo'], { windowsHide: true, cwd: repo });
    await expect
      .poll(
        async () => {
          await page.evaluate(() => window.dispatchEvent(new Event('focus')));
          return chip.count();
        },
        { timeout: 30_000, intervals: [1000] },
      )
      .toBe(1);
    await expect(chip).toHaveText('Stale reads: 1');
    await expect(chip).toHaveAttribute('aria-label', '1 file this agent read has changed elsewhere. Show stale reads');

    const card = page.getByRole('region', { name: 'Stale reads' });
    await expect(card).toContainText('A file this agent read has changed elsewhere');
    await expect(card).toContainText('README.md');
    await expect(card).toContainText('Changed in your checkout');

    await chip.click();
    const pop = page.getByRole('dialog', { name: 'Stale reads' });
    await expect(pop).toContainText('Changed in your checkout');
    await expect(pop).toContainText('read in turn 1');
    await expect(pop).toContainText('+1 −1 in your checkout');
    await pop.getByRole('button', { name: 'Show the difference in README.md' }).click();
    const diff = page.getByRole('dialog', { name: 'README.md' });
    await expect(diff).toContainText('Left: the version the agent read.');
    await expect(diff.locator('.monaco-diff-editor')).toBeVisible();
    await diff.getByRole('button', { name: 'Close' }).click();
    await expect(diff).toBeHidden();

    // Review warns before landing, without blocking it.
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Review' }).click();
    await expect(page.getByText('1 file this agent read has changed since.')).toBeVisible();
    await page.getByRole('button', { name: 'See stale reads' }).click();
    await expect(page.getByRole('dialog', { name: 'Stale reads' })).toBeVisible();

    // Tell the agent drafts; nothing is sent.
    await page.getByRole('dialog', { name: 'Stale reads' }).getByRole('button', { name: 'Tell the agent' }).click();
    const box = page.getByRole('textbox', { name: 'Message Fake agent' });
    await expect(box).toHaveValue(/README\.md \(read in turn 1\): Changed in your checkout/);
    await expect(box).toHaveValue(/Check whether your work still holds and say what you changed\.$/);
    await page.waitForTimeout(500);
    await expect(page.getByText('Turn 2')).toHaveCount(0);
    await box.fill('');

    await chip.click();
    await page.getByRole('dialog', { name: 'Stale reads' }).getByRole('button', { name: 'Mark README.md as seen' }).click();
    await expect(chip).toHaveCount(0);
    await expect(card).toContainText('Seen');

    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Review' }).click();
    await expect(page.getByRole('heading', { name: /Review: Reader/ })).toBeVisible();
    await expect(page.getByText('has changed since.')).toHaveCount(0);
  } finally {
    await app.close();
    removeTemp(dirname(repo));
    removeTemp(data);
  }
});

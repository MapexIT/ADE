import { expect, test, type Page } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

async function startSession(page: Page, title: string, script: string) {
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill(script);
  await page.getByLabel('Title (optional)').fill(title);
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
}

test('WA-16: one live stream of what every agent did, filtered, that opens the session at the line', async () => {
  const repo = makeRepo();
  const data = userDataDir();
  let { app, page } = await launch(data);
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  await startSession(page, 'Notes task', 'edit notes.txt hello\nask npm test\nsay All done.');
  await expect(page.getByText('Allow once')).toBeVisible();
  await startSession(page, 'Test task', 'read README.md\ncmd pnpm test\nsay Tests fail.');
  await expect(page.getByText('Turn 1 · finished')).toBeVisible();

  // Observe, then the Stream button opens the column.
  await page.keyboard.press('Control+8');
  await page.getByRole('button', { name: 'Stream' }).click();
  const column = page.getByRole('complementary', { name: 'Activity stream' });
  const list = column.getByRole('list', { name: 'What every agent did' });
  await expect(list).toContainText('Edited notes.txt');
  await expect(list).toContainText('Asks: Run npm test · Needs you');
  await expect(list).toContainText('Started pnpm test');
  await expect(list).toContainText('pnpm test failed');
  await expect(list).toContainText('Tests fail.');
  // Lines from both sessions, each with its session chip (a Peek target).
  await expect(list.getByRole('button', { name: 'Peek at Notes task, Fake agent' }).first()).toBeVisible();
  await expect(list.getByRole('button', { name: 'Peek at Test task, Fake agent' }).first()).toBeVisible();
  // Reads are left out until the switch is on.
  await expect(list).not.toContainText('Read README.md');
  await column.getByRole('switch', { name: 'Reads and searches' }).click();
  await expect(list).toContainText('Read README.md');
  await column.getByRole('switch', { name: 'Reads and searches' }).click();
  await expect(list).not.toContainText('Read README.md');
  if (process.env.ADE_SHOTS) await page.screenshot({ path: `${process.env.ADE_SHOTS}/activity-stream.png` });

  // Failures: only the failed command, and the count in the header.
  const total = (await column.locator('header').textContent())?.match(/(\d+) lines/)?.[1];
  await column.getByRole('button', { name: 'Failures', exact: true }).click();
  await expect(column.getByRole('button', { name: 'Failures', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await expect(list).toContainText('pnpm test failed');
  await expect(column.locator('header')).toContainText(`1 of ${total} lines`);

  // All, then text: one line.
  await column.getByRole('button', { name: 'All', exact: true }).click();
  await column.getByLabel('Filter text').fill('edited notes');
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await expect(list).toContainText('Edited notes.txt');
  await column.getByLabel('Filter text').fill('');
  await expect(list).toContainText('pnpm test failed');

  // Choosing a line opens the session at that item.
  await list.getByRole('button', { name: 'Edited notes.txt', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Notes task' })).toBeVisible();
  await expect(page.locator('[data-marked]')).toContainText('notes.txt');

  // After a restart with the same data, the stream shows the same lines from stored events.
  await page.keyboard.press('Control+8');
  await expect(column).toBeVisible();
  await app.close();
  ({ app, page } = await launch(data));
  await page.keyboard.press('Control+8');
  const again = page.getByRole('complementary', { name: 'Activity stream' }).getByRole('list', { name: 'What every agent did' });
  await expect(again).toContainText('Edited notes.txt');
  await expect(again).toContainText('Asks: Run npm test · Needs you');
  await expect(again).toContainText('pnpm test failed');
  await expect(again).toContainText('Tests fail.');
  await app.close();
});

import { expect, test, type Page } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

async function start(page: Page, title: string, script: string) {
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill(script);
  await page.getByLabel('Title (optional)').fill(title);
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
}

test('WA-15: the board shows every agent on one time axis and who waits for you', async () => {
  const repo = makeRepo();
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  // Three fake agents: one that will ask for approval, one that keeps working, one that finishes.
  await start(page, 'Asker', 'think a\nsleep 600\nread README.md\nask npm test\nsay done');
  await start(page, 'Worker', 'read README.md\nedit notes.txt x\nhang');
  await start(page, 'Finisher', 'read README.md\nsay Finished.');

  await page.keyboard.press('Control+8');
  await expect(page.getByRole('tablist', { name: 'Observe view' }).getByRole('tab', { name: 'Board' })).toHaveAttribute('aria-selected', 'true');
  const board = page.getByRole('region', { name: 'Fleet board' });
  const lanes = board.getByRole('list', { name: 'Agents' }).getByRole('region');
  await expect(lanes).toHaveCount(3);

  // The waiting lane comes first, says so in words, and has Answer.
  const first = lanes.first();
  await expect(first).toHaveAccessibleName(/^Asker, Fake agent, Waiting for you: /, { timeout: 15_000 });
  await expect(first.getByRole('button', { name: 'Answer Asker' })).toBeVisible();
  await expect(board.getByText(/1 waiting for you/)).toBeVisible({ timeout: 10_000 });
  await expect(board.getByText(/ · [1-9]\d* tool calls and commands in the last 5 minutes/)).toBeVisible({ timeout: 10_000 });

  // README.md was read by all three; the finished one no longer counts, the two live ones do.
  const shared = board.getByRole('button', { name: 'README.md (2)' });
  await expect(board.getByText('Touched by more than one agent:')).toBeVisible({ timeout: 10_000 });
  await expect(shared).toBeVisible();
  await shared.click();
  const who = board.getByRole('list', { name: 'Sessions that touched README.md' });
  await expect(who).toContainText('Asker');
  await expect(who).toContainText('read once');

  // Focus the working lane's track: the tooltip names a phase and its times.
  const worker = lanes.filter({ has: page.getByText('Worker', { exact: true }) });
  const track = worker.getByRole('group', { name: /^Phases of Worker/ });
  await track.focus();
  await expect(page.getByRole('tooltip')).toHaveText(/(Starting|Working|Thinking|Writing|Using a tool|Running a command|Waiting for you) · \d\d:\d\d:\d\d to (now|\d\d:\d\d:\d\d) · /);
  await page.keyboard.press('Home');
  await expect(page.getByRole('tooltip')).toHaveText(/ · \d\d:\d\d:\d\d/);
  if (process.env.ADE_SHOTS) await page.screenshot({ path: `${process.env.ADE_SHOTS}/fleet-board.png` });

  // A longer window rescales every lane: the axis labels change from HH:MM:SS to HH:MM.
  const axis = board.getByRole('group', { name: 'Time axis' });
  await expect(axis).toContainText(/\d\d:\d\d:\d\d/);
  await board.getByRole('button', { name: 'Last hour' }).click();
  await expect(board.getByRole('button', { name: 'Last hour' })).toHaveAttribute('aria-pressed', 'true');
  await expect(axis).not.toContainText(/\d\d:\d\d:\d\d/);
  await expect(board.getByText(/in the last hour/)).toBeVisible({ timeout: 10_000 });

  // The table lists the same lanes as text.
  await board.getByRole('button', { name: 'Show as table' }).click();
  const table = board.getByRole('table');
  await expect(table.getByRole('columnheader', { name: 'Last heard from' })).toBeVisible();
  await expect(table.getByRole('row')).toHaveCount(4);
  await expect(table.getByRole('row', { name: /Asker/ })).toContainText('Waiting for you');
  if (process.env.ADE_SHOTS) await page.screenshot({ path: `${process.env.ADE_SHOTS}/fleet-table.png` });
  await board.getByRole('button', { name: 'Show as board' }).click();
  await expect(board.getByRole('list', { name: 'Agents' })).toBeVisible();

  // Answer opens Peek on the request with the agent's own options; allowing it moves the lane out of the waiting group.
  await first.getByRole('button', { name: 'Answer Asker' }).click();
  const peek = page.getByRole('complementary', { name: 'Peek: Asker' });
  await peek.getByRole('button', { name: 'Allow once' }).click();
  await expect(lanes.filter({ has: page.getByText('Asker', { exact: true }) })).not.toHaveAccessibleName(/Waiting for you/, { timeout: 15_000 });
  await expect(board.getByRole('button', { name: 'Answer Asker' })).toHaveCount(0);

  // The window choice is kept for the workspace.
  await page.reload();
  await page.keyboard.press('Control+8');
  await expect(page.getByRole('region', { name: 'Fleet board' }).getByRole('button', { name: 'Last hour' })).toHaveAttribute('aria-pressed', 'true');
  await app.close();
});

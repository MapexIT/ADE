import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('OB-T00: Observe has Board, Agents and Teams views and a Stream column, kept per workspace', async () => {
  const repo = makeRepo();
  const data = userDataDir();
  const { app, page } = await launch(data);
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  // A session that streams a long reply in small chunks, so the batched path carries it to the screen.
  const reply = Array.from({ length: 80 }, (_, i) => `word${i}`).join(' ');
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill(`think Looking around\nsay ${reply}`);
  await page.getByLabel('Title (optional)').fill('Shell task');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: 'Shell task' })).toBeVisible();
  await expect(page.getByText('Turn 1 · finished')).toBeVisible();
  await expect(page.getByText(reply, { exact: true })).toBeVisible();

  await page.keyboard.press('Control+8');
  const views = page.getByRole('tablist', { name: 'Observe view' });
  await expect(views.getByRole('tab')).toHaveText(['Board', 'Agents', 'Teams']);
  // The board is the default view.
  await expect(views.getByRole('tab', { name: 'Board' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tabpanel', { name: 'Board view' }).getByRole('region', { name: 'Fleet board' })).toBeVisible();
  // The overview numbers stay above the views.
  await expect(page.getByRole('region', { name: 'Overview' })).toBeVisible();

  // Agents: today's cards and detail.
  await views.getByRole('tab', { name: 'Agents' }).click();
  const agents = page.getByRole('tabpanel', { name: 'Agents view' });
  await expect(agents.getByRole('button', { name: /^Shell task, Fake agent/ })).toBeVisible();
  await expect(agents.getByRole('region', { name: 'Agent detail' }).getByLabel('Result')).toContainText(reply.slice(0, 40));

  // Teams: today's constellations (none while no agent works).
  await views.getByRole('tab', { name: 'Teams' }).click();
  await expect(page.getByRole('tabpanel', { name: 'Teams view' }).getByRole('region', { name: 'Teams' })).toContainText('No agents are working right now.');

  // Stream: a real toggle button that opens the column beside any view.
  const stream = page.getByRole('button', { name: 'Stream' });
  await expect(stream).toHaveAttribute('aria-pressed', 'false');
  await stream.click();
  await expect(stream).toHaveAttribute('aria-pressed', 'true');
  const column = page.getByRole('complementary', { name: 'Activity stream' });
  await expect(column.getByRole('heading', { name: 'Stream' })).toBeVisible();
  await views.getByRole('tab', { name: 'Board' }).click();
  await expect(column).toBeVisible();
  await views.getByRole('tab', { name: 'Teams' }).click();
  if (process.env.ADE_SHOTS) await page.screenshot({ path: `${process.env.ADE_SHOTS}/observe-shell.png` });

  // Both choices are kept for the workspace across a reload.
  await page.reload();
  await page.keyboard.press('Control+8');
  await expect(page.getByRole('tablist', { name: 'Observe view' }).getByRole('tab', { name: 'Teams' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('complementary', { name: 'Activity stream' })).toBeVisible();
  await page.getByRole('button', { name: 'Stream' }).click();
  await expect(page.getByRole('complementary', { name: 'Activity stream' })).toHaveCount(0);

  // WA-16: the column has its own close button, and overlays the view in a narrow window.
  await page.getByRole('button', { name: 'Stream' }).click();
  const reopened = page.getByRole('complementary', { name: 'Activity stream' });
  await expect(reopened).toHaveAttribute('data-layout', 'beside');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1100, 800));
  await expect(reopened).toHaveAttribute('data-layout', 'overlay');
  await reopened.getByRole('button', { name: 'Hide this column' }).click();
  await expect(page.getByRole('complementary', { name: 'Activity stream' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Stream' })).toHaveAttribute('aria-pressed', 'false');
  await app.close();
});

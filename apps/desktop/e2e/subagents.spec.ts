import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

/** The fake agent reports sub-agents in the shape claude-agent-acp uses (WA-12). */
const SCRIPT = [
  'say Splitting the work.',
  'agent Explore | Map the auth module | Find every file that handles sign-in and list them.',
  'read src/auth/login.ts',
  'say Found the login handler.',
  'agent general-purpose | Check token refresh | Look for the code that refreshes tokens.',
  'read src/auth/refresh.ts',
  'sleep 5000',
  'endagent Token refresh lives in src/auth/refresh.ts.',
  'endagent Sign-in is in src/auth/login.ts.',
  'agent general-purpose | Run the auth tests | Run the auth tests and report failures.',
  'cmd pnpm test auth',
  'failagent The test runner could not start.',
  'say All sub-agents reported back.',
].join('\n');

test('WA-12: watch sub-agents live, read one in full, and open the view from a terminal', async () => {
  const repo = makeRepo();
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill(SCRIPT);
  await page.getByLabel('Title (optional)').fill('Sub-agent session');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();

  // Live: the nested sub-agent is running and says what it is doing.
  const session = page.locator('main[aria-label="Session"]');
  await session.getByRole('button', { name: /^Background work/ }).click();
  const pane = page.getByRole('complementary', { name: 'Background work' });
  const tree = pane.getByRole('tree', { name: 'Sub-agents' });
  const nested = tree.getByRole('treeitem', { name: /^Check token refresh/ });
  await expect(nested).toContainText('Running', { timeout: 20_000 });
  await expect(nested).toHaveAttribute('aria-level', '2');
  await nested.click();
  await expect(pane.getByRole('status')).toContainText('Now: Done: Read src/auth/refresh.ts');
  // The sub-agents' words stay out of the main timeline.
  await expect(session.getByText('Found the login handler.', { exact: true })).toHaveCount(0);

  // Finished: select the first sub-agent and read its prompt, everything it did, and its summary.
  await expect(page.getByText('Turn 1 · finished')).toBeVisible({ timeout: 30_000 });
  const first = tree.getByRole('treeitem', { name: /^Map the auth module/ });
  await expect(first).toContainText('Finished');
  await first.click();
  await expect(first).toHaveAttribute('aria-selected', 'true');
  const details = pane.getByTestId('subagent-details');
  await expect(details.getByRole('region', { name: 'Starting prompt' })).toContainText('Find every file that handles sign-in and list them.');
  const activity = details.getByRole('region', { name: 'Activity' });
  await expect(activity).toContainText('Read src/auth/login.ts');
  await expect(activity).toContainText('Found the login handler.');
  await expect(activity.getByRole('button', { name: /Started sub-agent: Check token refresh/ })).toBeVisible();
  const summary = details.getByRole('region', { name: 'Summary' });
  await expect(summary).toContainText('Sign-in is in src/auth/login.ts.');
  await expect(summary).toContainText('src/auth/login.ts');
  await expect(summary).toContainText('1 read');

  // Keyboard: arrows move through the tree; the failed one shows its errors.
  await first.focus();
  await page.keyboard.press('End');
  const failed = tree.getByRole('treeitem', { name: /^Run the auth tests/ });
  await expect(failed).toHaveAttribute('aria-selected', 'true');
  await expect(failed).toContainText('Failed');
  await expect(details.getByRole('region', { name: 'Summary' })).toContainText('Sub-agent failed: The test runner could not start.');
  await expect(details.getByRole('region', { name: 'Summary' })).toContainText('pnpm test auth');

  // The timeline's launch card opens the same view.
  await pane.getByRole('button', { name: 'Close' }).click();
  await expect(pane).toHaveCount(0);
  await session.getByRole('button', { name: /^Show sub-agent/ }).first().click();
  await expect(page.getByRole('complementary', { name: 'Background work' }).getByRole('treeitem', { name: /^Map the auth module/ })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('complementary', { name: 'Background work' }).getByRole('button', { name: 'Close' }).click();

  // A terminal in the session's worktree opens the session's sub-agent view.
  await page.keyboard.press('Control+5');
  await page.getByRole('button', { name: 'New terminal' }).first().click();
  await page.getByRole('menuitem', { name: /^Smart · / }).first().click();
  await expect(page.locator('.xterm').last()).toBeVisible();
  const open = page.getByRole('button', { name: 'Background work · 3' });
  await expect(open).toBeVisible();
  await open.click();
  await expect(page.getByRole('complementary', { name: 'Background work' }).getByRole('tree', { name: 'Sub-agents' }).getByRole('treeitem')).toHaveCount(3);
  await app.close();
});

test('WA-12: watch background tasks live, read one command, its output and its summary', async () => {
  const repo = makeRepo();
  // Claude Code's transcripts (where the fake agent writes task notifications) go to a temp folder, never the real one.
  const claudeConfig = mkdtempSync(join(tmpdir(), 'ade-e2e-claude-'));
  const { app, page } = await launch(userDataDir(), { CLAUDE_CONFIG_DIR: claudeConfig, ADE_FAKE_CLAUDE_CONFIG_DIR: claudeConfig });
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('scenario background');
  await page.getByLabel('Title (optional)').fill('Background session');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();

  const session = page.locator('main[aria-label="Session"]');
  const toggle = session.getByRole('button', { name: /^Background work/ });
  await expect(toggle).toContainText('running', { timeout: 20_000 });
  await toggle.click();
  const pane = page.getByRole('complementary', { name: 'Background work' });
  const tasks = pane.getByRole('listbox', { name: 'Background tasks' });
  await expect(tasks.getByRole('option')).toHaveCount(3);

  // Live: the dev server keeps running, and its output shows as it is written.
  const dev = tasks.getByRole('option', { name: /^pnpm dev --port 5199/ });
  await expect(dev).toContainText('Running');
  await expect(dev).toContainText('Shell command');
  await dev.click();
  const details = pane.getByTestId('task-details');
  await expect(details.getByRole('region', { name: 'Started with' })).toContainText('pnpm dev --port 5199');
  await expect(details.getByRole('region', { name: 'Output' })).toContainText('Ready on http://localhost:5199', { timeout: 10_000 });
  await expect(details.getByRole('region', { name: 'Summary' })).toHaveCount(0);

  // Ended: the tests finished and the lint failed, each with a deterministic summary.
  const tests = tasks.getByRole('option', { name: /^pnpm test/ });
  await expect(tests).toContainText('Finished · exit 0', { timeout: 20_000 });
  await tests.click();
  await expect(tests).toHaveAttribute('aria-selected', 'true');
  const summary = details.getByRole('region', { name: 'Summary' });
  await expect(summary).toContainText('Background command "pnpm test" completed (exit code 0)');
  await expect(summary).toContainText('Tests 12 passed');
  await expect(details.getByRole('region', { name: 'Output' })).toContainText('4 lines');

  // Keyboard: arrows move through the list.
  await tests.focus();
  await page.keyboard.press('ArrowDown');
  const lint = tasks.getByRole('option', { name: /^pnpm lint/ });
  await expect(lint).toHaveAttribute('aria-selected', 'true');
  await expect(lint).toContainText('Failed · exit 1', { timeout: 20_000 });
  await expect(details.getByRole('region', { name: 'Summary' })).toContainText('1 problem');
  await expect(toggle).toContainText('1 running');

  // The timeline's tool card opens the same task.
  await pane.getByRole('button', { name: 'Close' }).click();
  await session.getByRole('button', { name: /^Show background task · Finished/ }).first().click();
  await expect(page.getByRole('complementary', { name: 'Background work' }).getByRole('option', { name: /^pnpm test/ })).toHaveAttribute('aria-selected', 'true');
  await app.close();
});

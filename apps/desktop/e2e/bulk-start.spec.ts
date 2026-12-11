import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

/** Three issues assigned to the user, served by the fake GitHub CLI, so no run reaches GitHub. */
const issue = (number: number, title: string) => ({
  number,
  title,
  body: `Body of ${title}.\n\n## Acceptance criteria\n- ${title} works`,
  state: 'OPEN',
  url: `https://github.com/acme/demo/issues/${number}`,
  repository: { nameWithOwner: 'acme/demo' },
  labels: [],
});

const WORKFLOW = `
name: Build and approve
nodes:
  - { id: build, type: agent, agent: fake, prompt: "say Built {{workItem.title}}." }
  - { id: approve, type: gate, question: "Ship it?" }
edges:
  - { from: build, to: approve }
`;

test('CO-15: select work items, bulk start them under the cap, and bulk start a workflow from a task list', async () => {
  const repo = makeRepo();
  mkdirSync(join(repo, '.ade', 'workflows'), { recursive: true });
  writeFileSync(join(repo, '.ade', 'workflows', 'build.yaml'), WORKFLOW);
  execFileSync('git', ['add', '-A'], { windowsHide: true, cwd: repo });
  execFileSync('git', ['commit', '-q', '-m', 'workflow'], { windowsHide: true, cwd: repo });
  const stateFile = join(dirname(repo), 'fake-gh.json');
  writeFileSync(stateFile, JSON.stringify({ issues: [issue(1, 'Fix login'), issue(2, 'Add search'), issue(3, 'Dark mode toggle')] }));

  const { app, page } = await launch(userDataDir(), { ADE_FAKE_GH_ENTRY: resolve(__dirname, 'fixtures/fake-gh.mjs'), ADE_FAKE_GH_STATE: stateFile });
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  // PL-02: two at once, so the third waits as Queued.
  await page.keyboard.press('Control+,');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByLabel('Sessions running at once').fill('2');
  await settings.getByRole('button', { name: 'Save', exact: true }).last().click();
  await expect(page.getByText('Settings saved.')).toBeVisible();
  await page.keyboard.press('Escape');

  // Tick the first item, shift-click the third: all three are selected.
  await page.getByRole('button', { name: 'Work items', exact: true }).click();
  await page.getByRole('radiogroup', { name: 'Source' }).getByRole('radio', { name: 'GitHub' }).click();
  const owned = page.getByRole('region', { name: 'I own' });
  await owned.getByRole('checkbox', { name: 'Select acme/demo#1 Fix login' }).click();
  await owned.getByRole('checkbox', { name: 'Select acme/demo#3 Dark mode toggle' }).click({ modifiers: ['Shift'] });
  const bar = page.getByRole('region', { name: 'Selected work items' });
  await expect(bar.getByText('3 selected')).toBeVisible();
  await bar.getByRole('button', { name: 'Start sessions…' }).click();

  const dialog = page.getByRole('dialog', { name: 'Start many' });
  // The real agents must never run in tests.
  await dialog.getByLabel('Agent', { exact: true }).selectOption({ label: 'Fake agent' });
  await expect(dialog.getByText('agent/acme-demo-1-fix-login')).toBeVisible();
  await expect(dialog.getByText('Starts 3 sessions. Up to 2 run at once (concurrency cap); the rest wait as Queued.')).toBeVisible();
  // An unknown placeholder is flagged and blocks the start.
  await dialog.getByLabel('Prompt template').fill('{title} for {owner}');
  await expect(dialog.getByRole('alert')).toContainText('{owner}');
  await expect(dialog.getByRole('button', { name: 'Start 3 sessions' })).toBeDisabled();
  await dialog.getByLabel('Prompt template').fill('sleep 4000\nsay Done: {title}\n{acceptance}');
  await dialog.getByRole('button', { name: /^Fix login/ }).click();
  await expect(dialog.getByText('- Fix login works')).toBeVisible();
  await dialog.getByRole('button', { name: 'Start 3 sessions' }).click();
  await expect(dialog).toBeHidden();

  const cards = page.getByRole('region', { name: 'Bulk starts' });
  await expect(cards.getByText(/Bulk start · 3 sessions · 2 running, 1 queued, 0 failed/)).toBeVisible();
  await expect(cards.getByText('Bulk start · 3 sessions · 0 running, 0 queued, 0 failed, 3 finished')).toBeVisible({ timeout: 45_000 });
  const sessions = page.getByRole('complementary', { name: 'Sessions' });
  await expect(sessions.getByText('Fake agent · acme/demo#2')).toBeVisible();

  // A workflow for many items, from the workflow itself, with a pasted task list.
  await page.getByRole('button', { name: 'Workflows', exact: true }).click();
  await page.getByRole('complementary', { name: 'Workflows' }).getByRole('button', { name: /Build and approve/ }).first().click();
  await page.getByRole('button', { name: 'Run for many items…' }).click();
  await expect(dialog.getByRole('tab', { name: 'Workflow' })).toHaveAttribute('aria-selected', 'true');
  await dialog.getByRole('tab', { name: 'Task list' }).click();
  await dialog.getByLabel('Tasks, one per line').fill('Rename the helper\n\nUpdate the docs\n');
  await expect(dialog.getByText('2 task(s). Blank lines are ignored.')).toBeVisible();
  await expect(dialog.getByRole('list', { name: 'Workflow steps' })).toContainText('waits for your approval');
  await dialog.getByRole('button', { name: 'Start 2 runs' }).click();
  await expect(dialog).toBeHidden();
  // Every run stops at its gate for the user; nothing is approved for them.
  await expect(cards.getByText('Bulk start · 2 workflow runs · 0 running, 0 queued, 0 failed, 2 waiting on you')).toBeVisible({ timeout: 45_000 });
  await app.close();
});

import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

const shot = (name: string) => (process.env.ADE_SHOTS ? `${process.env.ADE_SHOTS}/${name}.png` : undefined);

test('WA-14: the Now strip follows a turn step by step, the Steps pane lists and replays it', async () => {
  test.setTimeout(120_000);
  const repo = makeRepo();
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  const script = [
    'plan A;B',
    'think Looking',
    'slow 1500 README.md',
    `run node -e "setInterval(()=>console.log('tick'),200);setTimeout(()=>process.exit(0),1500)"`,
    'ask npm test',
    'usage 124000 200000',
    'say All done.',
  ];
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill(script.join('\n'));
  await page.getByLabel('Title (optional)').fill('Live steps');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: 'Live steps' })).toBeVisible();

  const strip = page.getByRole('region', { name: 'Now', exact: true });
  const line = strip.getByTestId('now-line');
  // The slow read, with its number and the plan entry in progress.
  await expect(line).toHaveText(/^Step \d+ · Reading README\.md · \d:\d\d/, { timeout: 30_000 });
  await expect(strip).toContainText('Plan 1 of 2: A');
  // The command, with its output in the tail and the read as the step before.
  await expect(line).toHaveText(/^Step \d+ · Running node -e/, { timeout: 15_000 });
  await expect(strip.getByTestId('now-tail')).toContainText('tick');
  await expect(strip.getByTestId('now-before')).toContainText(/Before: Reading README\.md · .* · Done/);
  if (shot('now-strip-command')) await strip.screenshot({ path: shot('now-strip-command')! });
  // The approval: waiting, with a clock that runs.
  await expect(line).toHaveText(/^Step \d+ · Waiting for you: Run npm test · 0:0\d/, { timeout: 15_000 });
  await expect(line).toContainText('0:01', { timeout: 5_000 });
  await expect(strip.getByTestId('now-before')).toContainText('Before: ');

  await page.getByRole('button', { name: 'Allow once' }).click();
  await expect(strip.getByTestId('now-usage')).toContainText('Context 62%', { timeout: 15_000 });
  await expect(line).toHaveText(/^Turn 1 finished · \d+ steps · /, { timeout: 15_000 });
  const finished = (await line.textContent()) ?? '';
  const total = Number(/· (\d+) steps ·/.exec(finished)?.[1]);
  expect(total).toBeGreaterThanOrEqual(5);

  // The Steps pane: every step with its state in words.
  await strip.getByRole('button', { name: 'Steps' }).click();
  const pane = page.getByRole('region', { name: 'Steps', exact: true });
  const list = pane.getByRole('listbox', { name: 'Steps of every turn' });
  await expect(list.getByRole('option')).toHaveCount(total);
  await expect(list.getByRole('option', { name: /Reading README\.md, Done/ })).toBeVisible();
  await expect(pane.getByTestId('steps-count')).toHaveText(`${total} steps`);
  if (shot('steps-pane')) await pane.screenshot({ path: shot('steps-pane')! });

  // Filter Commands, then choose the command: the timeline marks its card.
  await pane.getByRole('radio', { name: 'Commands' }).click();
  await expect(pane.getByTestId('steps-count')).toHaveText(new RegExp(`^\\d of ${total} steps$`));
  await list.getByRole('option', { name: /Running node/ }).click();
  await expect(page.locator('[data-marked="true"]')).toContainText('node');
  await pane.getByRole('radio', { name: 'All' }).click();

  // Replay walks the turn to its last step.
  const replay = pane.getByRole('group', { name: 'Replay turn 1' });
  await replay.getByRole('button', { name: 'Replay' }).click();
  await expect(replay.getByRole('button', { name: 'Stop' })).toBeVisible();
  await expect(replay.getByTestId('replay-position')).toHaveText(`Step ${total} of ${total}`, { timeout: 20_000 });
  await expect(replay.getByRole('button', { name: 'Replay' })).toBeVisible();
  await replay.getByRole('button', { name: 'Show the latest' }).click();
  await expect(strip.getByRole('button', { name: 'Follow' })).toHaveAttribute('aria-pressed', 'true');
  await app.close();
});

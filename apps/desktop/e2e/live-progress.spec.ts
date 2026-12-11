import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

const shot = (name: string) => (process.env.ADE_SHOTS ? `${process.env.ADE_SHOTS}/${name}.png` : undefined);

test('GN-03: a Graph of Thought run shows where it is live, then stays as a record that replays', async () => {
  // Nine reasoning calls and the turn take about 2 s each, then the replay plays every recorded moment.
  test.setTimeout(180_000);
  const repo = makeRepo();
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  // Screenshots need room for the whole card above the composer.
  if (process.env.ADE_SHOTS) await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1500, 1400));

  // Every reasoning call runs the script, so each takes about 2 s: long enough to see each phase.
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('sleep 2000\nsay FINAL APPROACH: patch it');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByLabel('Generation method', { exact: true }).selectOption('got');
  const confirm = page.getByRole('dialog', { name: 'Switch generation to Graph of Thought?' });
  await confirm.getByLabel('Thoughts').fill('3');
  await confirm.getByRole('button', { name: 'Use Graph of Thought' }).click();
  await page.getByRole('button', { name: 'Start session' }).click();

  const card = page.getByRole('region', { name: 'Reasoning: Graph of Thought' });
  const line = card.getByRole('status', { name: 'Reasoning progress now' });
  const graph = card.getByRole('list', { name: 'Reasoning graph' });
  // Live: the line says which call and what it is doing; the step at work is the current step and says "Now".
  await expect(line).toHaveText(/^Call \d of 9 · (Generating|Evaluating): Thought \d/, { timeout: 30_000 });
  const now = graph.locator('li[aria-current="step"]').first();
  await expect(now).toBeVisible();
  await expect(now).toHaveAttribute('aria-label', /: (Now|Evaluating)$/);
  await expect(graph.getByRole('listitem')).toHaveCount(3);
  if (shot('reasoning-live')) {
    await card.scrollIntoViewIfNeeded();
    await card.screenshot({ path: shot('reasoning-live')! });
  }

  // Scores settle on the thoughts; then the merge starts and the left-out thought is pruned while the run goes on.
  await expect(line).toHaveText(/^Call \d of 9 · Merging: Merge the best thoughts/, { timeout: 30_000 });
  await expect(graph.getByRole('listitem', { name: 'Thought 3: Pruned · 5/10' })).toBeVisible();
  if (shot('reasoning-merging')) {
    await card.scrollIntoViewIfNeeded();
    await card.screenshot({ path: shot('reasoning-merging')! });
  }

  // Finished: the line says what it chose, the chosen node says so, nothing is current, and Replay appears.
  await expect(card.getByText('Sent to the agent')).toBeVisible({ timeout: 40_000 });
  await expect(line).toHaveText(/^Finished · 9 agent calls · chose /);
  await expect(graph.locator('li[data-state="chosen"]')).toHaveCount(1);
  await expect(graph.locator('li[aria-current="step"]')).toHaveCount(0);
  await expect(card.getByText('9/9 agent calls · read-only')).toBeVisible();
  if (shot('reasoning-finished')) {
    await card.scrollIntoViewIfNeeded();
    await card.screenshot({ path: shot('reasoning-finished')! });
  }

  // Replay and step through the recorded moments.
  const replay = card.getByRole('group', { name: 'Replay the reasoning' });
  await replay.getByRole('button', { name: 'Previous moment' }).click();
  await expect(line).toHaveText(/^Replay, moment \d+ of \d+ · /);
  await replay.getByRole('button', { name: 'Show the result' }).click();
  await expect(line).toHaveText(/^Finished · /);
  await replay.getByRole('button', { name: 'Replay' }).click();
  await expect(line).toHaveText(/^Replay, moment 1 of \d+ · Call \d of 9 · Generating: Thought 1/);
  await expect(graph.locator('li[aria-current="step"]').first()).toBeVisible();
  // It plays to the end by itself and lands on the result again.
  await expect(line).toHaveText(/^Finished · /, { timeout: 30_000 });
  await app.close();
});

/** Two agent steps that each take a few seconds around a gate, so every phase can be seen. */
const FLOW = `
name: Plan and build
nodes:
  - { id: plan, title: Plan, type: agent, agent: fake, profile: read-only, prompt: "sleep 3000\\nsay Planned." }
  - { id: approve, title: Approve, type: gate, question: "Is the plan right?" }
  - { id: build, title: Build, type: agent, agent: fake, profile: auto-edit, prompt: "sleep 3000\\nedit feature.txt built" }
  - { id: tests, title: Tests, type: command, run: [node, -e, "process.exit(0)"] }
edges:
  - { from: plan, to: approve }
  - { from: approve, to: build, when: pass }
  - { from: build, to: tests }
`;

test('WF-19: a workflow run shows the step it is at, live on the strip and the canvas, then how it finished', async () => {
  test.setTimeout(150_000);
  const repo = makeRepo();
  mkdirSync(join(repo, '.ade', 'workflows'), { recursive: true });
  writeFileSync(join(repo, '.ade', 'workflows', 'flow.yaml'), FLOW);
  execFileSync('git', ['add', '-A'], { windowsHide: true, cwd: repo });
  execFileSync('git', ['commit', '-q', '-m', 'workflow'], { windowsHide: true, cwd: repo });

  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  await page.getByRole('button', { name: 'Workflows', exact: true }).click();
  await page.getByRole('complementary', { name: 'Workflows' }).getByRole('button', { name: /Plan and build/ }).first().click();
  await page.getByRole('button', { name: 'Run workflow' }).click();
  await page.getByLabel('Work item title').fill('Dark mode');
  await page.getByRole('button', { name: 'Start run' }).click();

  const strip = page.getByRole('region', { name: 'Run progress' });
  const line = strip.getByRole('status');
  const steps = strip.getByRole('list', { name: 'Steps of the run' });
  // Step 1 runs: the line, the current step on the strip, the glowing step on the canvas, and Follow on.
  await expect(line).toHaveText('Step 1 of 4: Plan', { timeout: 30_000 });
  await expect(steps.getByRole('button', { name: 'Step 1 of 4: Plan, Running' })).toHaveAttribute('aria-current', 'step');
  await expect(steps.getByRole('button', { name: 'Step 2 of 4: Approve, Not started' })).toBeVisible();
  await expect(page.locator('.react-flow__node[data-id="plan"] .ade-step-running')).toHaveCount(1);
  await expect(page.locator('.react-flow__node[data-id="plan"]')).toContainText(/Running · \d+ s/);
  await expect(strip.getByRole('button', { name: 'Following' })).toHaveAttribute('aria-pressed', 'true');
  if (shot('workflow-live')) await page.screenshot({ path: shot('workflow-live')! });

  // The gate waits for you; the connection into it flows.
  await expect(line).toHaveText('Step 2 of 4: Approve · Waiting for you', { timeout: 30_000 });
  await expect(steps.getByRole('button', { name: 'Step 1 of 4: Plan, Done' })).toBeVisible();
  await expect(page.locator('.react-flow__edge.ade-edge-live')).toHaveCount(1);
  // Reduced motion: the live connection stops flowing and is solid; the words still say where the run is.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(page.locator('.react-flow__edge.ade-edge-live .react-flow__edge-path')).toHaveCSS('animation-name', 'none');
  await expect(page.locator('.react-flow__edge.ade-edge-live .react-flow__edge-path')).toHaveCSS('stroke-dasharray', 'none');
  await expect(line).toHaveText('Step 2 of 4: Approve · Waiting for you');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.getByRole('complementary', { name: 'Run details' }).getByRole('button', { name: 'Approve and continue' }).click();

  // Step 3 runs after the approved gate; Follow can be turned off and on.
  await expect(line).toHaveText('Step 3 of 4: Build', { timeout: 30_000 });
  await expect(steps.getByRole('button', { name: 'Step 2 of 4: Approve, Approved' })).toBeVisible();
  await expect(page.locator('.react-flow__edge.ade-edge-live')).toHaveCount(1);
  await strip.getByRole('button', { name: 'Following' }).click();
  await expect(strip.getByRole('button', { name: 'Follow' })).toHaveAttribute('aria-pressed', 'false');
  await strip.getByRole('button', { name: 'Follow' }).click();
  if (shot('workflow-build')) await page.screenshot({ path: shot('workflow-build')! });

  // Finished: the line says how it ended, every step is done, nothing flows.
  await expect(line).toHaveText('Finished · 4 of 4 steps done', { timeout: 40_000 });
  await expect(steps.getByRole('button', { name: 'Step 4 of 4: Tests, Done' })).toBeVisible();
  await expect(steps.locator('[aria-current="step"]')).toHaveCount(0);
  await expect(page.locator('.react-flow__edge.ade-edge-live')).toHaveCount(0);
  await expect(strip.getByRole('button', { name: /^Follow/ })).toHaveCount(0);
  if (shot('workflow-finished')) await page.screenshot({ path: shot('workflow-finished')! });
  await app.close();
});

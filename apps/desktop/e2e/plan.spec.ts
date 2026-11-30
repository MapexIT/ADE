import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { removeTemp } from '../test/cleanup.ts';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

/** Adds a task with the header's Add task button and fills the task panel. */
async function addTask(page: Page, task: { title: string; brief: string; paths: string; after?: string }) {
  await page.getByRole('main', { name: 'Plan' }).getByRole('button', { name: 'Add task' }).first().click();
  const panel = page.getByRole('complementary', { name: /^Task T\d+$/ });
  await panel.getByLabel('Title', { exact: true }).fill(task.title);
  await panel.getByLabel('Brief').fill(task.brief);
  await panel.getByLabel('Paths it may change').fill(task.paths);
  if (task.after) await panel.getByRole('checkbox', { name: new RegExp(`^${task.after} `) }).check();
}

test('PL-08: plan two waves, follow the forecast, start wave 1, land it and wave 2 becomes Ready', async () => {
  const repo = makeRepo();
  const data = userDataDir();
  const { app, page } = await launch(data);
  try {
    await page.getByRole('button', { name: 'Done' }).click();
    await stubDirectoryPicker(app, repo);
    await page.keyboard.press('Control+o');
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

    // Plan opens from the top bar; the empty page says what it is for.
    const nav = page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Plan' });
    await expect(nav).toHaveAttribute('aria-keyshortcuts', 'Control+Shift+P');
    await nav.click();
    const plan = page.getByRole('main', { name: 'Plan' });
    await expect(plan.getByText('Plan work before any agent runs')).toBeVisible();
    await expect(nav).toHaveAttribute('aria-current', 'page');

    // A two-wave plan: T1 and T2 both change Markdown files at the top, T3 comes after T1.
    await plan.getByRole('button', { name: 'New plan' }).first().click();
    await plan.getByLabel('Plan title').fill('Checkout');
    await addTask(page, { title: 'Readme', brief: 'edit README.md one', paths: 'README.md' });
    await addTask(page, { title: 'Notes', brief: 'sleep 1500\nedit notes.md two', paths: '*.md' });
    await addTask(page, { title: 'Follow-up', brief: 'edit later.txt three', paths: 'later.txt', after: 'T1' });
    await expect(plan.getByRole('region', { name: 'Wave 1' }).getByRole('listitem')).toHaveCount(2);
    await expect(plan.getByRole('region', { name: 'Wave 2' }).getByRole('listitem')).toHaveCount(1);

    // The collision forecast: T1 and T2 share README.md. "Run T2 first" puts T1 after T2.
    const wave1 = plan.getByRole('region', { name: 'Wave 1' });
    await expect(wave1.getByText('Shares 1 file with T2')).toBeVisible();
    await wave1.getByRole('button', { name: 'Show files' }).first().click();
    await expect(wave1.getByRole('listitem').filter({ hasText: /^README\.md$/})).toBeVisible();
    await wave1.getByRole('button', { name: 'Run T2 first' }).click();
    await expect(plan.getByRole('region', { name: 'Wave 1' }).getByRole('listitem')).toHaveCount(1);
    await expect(plan.getByRole('region', { name: 'Wave 3' })).toBeVisible();
    await expect(plan.getByText('Unsaved changes')).toBeVisible();

    // Save writes the YAML; Start needs a saved plan.
    await plan.getByRole('button', { name: 'Save' }).click();
    await expect(plan.getByText('Saved in .ade/plans/checkout.yaml')).toBeVisible();
    const yaml = readFileSync(join(repo, '.ade', 'plans', 'checkout.yaml'), 'utf8');
    expect(yaml).toContain('after:\n      - T2');
    expect(yaml).not.toMatch(/state|Ready/);

    // Arrow keys move between cards; the selected card's panel follows.
    const t2 = plan.getByRole('button', { name: /^T2: Notes\./ });
    await t2.focus();
    await page.keyboard.press('ArrowRight');
    await expect(plan.getByRole('button', { name: /^T1: Readme\./ })).toBeFocused();
    await expect(page.getByRole('complementary', { name: 'Task T1' })).toBeVisible();

    // Start wave 1 with the fake agent, after one confirmation.
    await plan.getByRole('button', { name: 'Start wave 1' }).click();
    const dialog = page.getByRole('dialog', { name: 'Start wave 1' });
    await dialog.getByLabel('Agent for T2').selectOption({ label: 'Fake agent' });
    await dialog.getByRole('button', { name: 'Start 1 task' }).click();
    await expect(dialog).toBeHidden();
    await expect(plan.getByRole('button', { name: /^T2: Notes\. Working/ })).toBeVisible();
    await expect(plan.getByRole('button', { name: /^T2: Notes\. To review/ })).toBeVisible({ timeout: 20_000 });
    await expect(plan.getByText('0 of 3 landed · 1 to review · 2 blocked')).toBeVisible();

    // Land it in Review, from the task's attempt.
    await t2.click();
    const panel = page.getByRole('complementary', { name: 'Task T2' });
    await expect(panel.getByRole('region', { name: 'Attempts' })).toContainText('Fake agent');
    await panel.getByRole('button', { name: 'Review' }).click();
    await page.getByRole('button', { name: 'Apply to my checkout' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Apply to my checkout' }).click();
    await expect(page.getByText('This session has landed', { exact: true })).toBeVisible();

    // Back on Plan (Ctrl Shift P): T2 reads Landed and wave 2 is Ready. Nothing started by itself.
    await page.keyboard.press('Control+Shift+P');
    await expect(plan.getByRole('button', { name: /^T2: Notes\. Landed/ })).toBeVisible();
    await expect(plan.getByRole('button', { name: /^T1: Readme\. Ready/ })).toBeVisible();
    await expect(plan.getByRole('region', { name: 'Wave 2' }).getByRole('button', { name: 'Start wave 2' })).toBeEnabled();
    await expect(plan.getByText('1 of 3 landed · 1 ready · 1 blocked')).toBeVisible();

    // Enter on a card opens Start task with the prompt built from the task.
    await plan.getByRole('button', { name: /^T1: Readme\./ }).focus();
    await page.keyboard.press('Enter');
    const start = page.getByRole('dialog', { name: 'Start T1: Readme' });
    await expect(start.getByLabel('Prompt')).toHaveValue(/^edit README\.md one\n\nThis is task T1 of the plan "Checkout": Readme\./);
    await start.getByRole('button', { name: 'Cancel' }).click();
    await expect(start).toBeHidden();
  } finally {
    await app.close();
    removeTemp(dirname(repo));
    removeTemp(data);
  }
});

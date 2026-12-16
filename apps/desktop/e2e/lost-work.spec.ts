import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { removeTemp } from '../test/cleanup.ts';
import { launch, makeRepo, openPage, stubDirectoryPicker, userDataDir } from './helpers.ts';

const WORKFLOW = `
name: Two steps
nodes:
  - { id: plan, type: agent, agent: fake, profile: read-only, prompt: "say A plan." }
  - { id: ok, type: gate, question: "Is the plan right?" }
edges:
  - { from: plan, to: ok }
`;

let repo: string;
let data: string;
let app: ElectronApplication;
let page: Page;

test.beforeEach(async () => {
  repo = makeRepo();
  data = userDataDir();
  mkdirSync(join(repo, '.ade', 'workflows'), { recursive: true });
  writeFileSync(join(repo, '.ade', 'workflows', 'two.yaml'), WORKFLOW);
  writeFileSync(join(repo, 'notes.md'), 'the notes\n');
  execFileSync('git', ['add', '-A'], { windowsHide: true, cwd: repo });
  execFileSync('git', ['commit', '-q', '-m', 'more files'], { windowsHide: true, cwd: repo });
  ({ app, page } = await launch(data));
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
});

test.afterEach(async () => {
  await app.close();
  removeTemp(dirname(repo));
  removeTemp(data);
});

test('ED-01: closing the Editor panel keeps unsaved text, and another file never gets it', async () => {
  await page.getByRole('treeitem', { name: 'README.md' }).click();
  await page.locator('.monaco-editor .view-lines').first().click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('Kept text');
  await expect(page.getByText('Unsaved')).toBeVisible();

  const panel = async (name: string) => {
    await page.getByRole('button', { name: 'Panels', exact: true }).click();
    await page.getByRole('menuitemcheckbox', { name }).click();
    await page.keyboard.press('Escape');
  };
  await panel('Editor');
  await expect(page.locator('.monaco-editor')).toHaveCount(0);
  await panel('Editor');
  await expect(page.locator('.monaco-editor .view-lines').first()).toContainText('Kept');
  await expect(page.getByText('Unsaved')).toBeVisible();

  // Opening another file asks; after Discard changes the other file has its own text and nothing to save.
  await page.getByRole('treeitem', { name: 'notes.md' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Discard changes' }).click();
  await expect(page.locator('.monaco-editor .view-lines').first()).toContainText('the');
  await expect(page.getByText('Unsaved')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  expect(readFileSync(join(repo, 'README.md'), 'utf8')).not.toContain('Kept');
  expect(readFileSync(join(repo, 'notes.md'), 'utf8').trim()).toBe('the notes');
});

test('SR-01: the new session key pressed again keeps what was typed in the dialog', async () => {
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('a long description');
  await page.keyboard.press('Control+n');
  await expect(page.getByLabel('What should the agent do?')).toHaveValue('a long description');
});

test('RV-06: one turn cannot be landed as if it were everything, and files left out stay out', async () => {
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('edit one.txt first');
  await page.getByLabel('Title (optional)').fill('Two files');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByText('Turn 1 · finished')).toBeVisible();
  await page.getByLabel('Message Fake agent').fill('edit two.txt second');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Turn 2 · finished')).toBeVisible();

  await page.keyboard.press('Control+2');
  const turns = page.getByRole('group', { name: 'Turn' });
  await expect(page.getByText('Land 2 of 2 files')).toBeVisible();
  await turns.getByRole('button', { name: 'Turn 2' }).click();
  await expect(page.getByTestId('land-note')).toHaveText('You are looking at one turn. Choose All turns to land.');
  await expect(page.getByRole('button', { name: 'Apply to my checkout' })).toBeDisabled();
  await turns.getByRole('button', { name: 'All turns' }).click();
  await expect(page.getByText('Land 2 of 2 files')).toBeVisible();

  await page.getByRole('checkbox', { name: 'Include two.txt' }).uncheck();
  await turns.getByRole('button', { name: 'Turn 1' }).click();
  await turns.getByRole('button', { name: 'All turns' }).click();
  await expect(page.getByText('Land 1 of 2 files')).toBeVisible();
  await page.getByRole('button', { name: 'Apply to my checkout' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Apply to my checkout' }).click();
  await expect.poll(() => existsSync(join(repo, 'one.txt'))).toBe(true);
  expect(existsSync(join(repo, 'two.txt'))).toBe(false);
});

test('WF-01: unsaved workflow edits are asked about before the page is left', async () => {
  await openPage(page, 'Workflows');
  await page.getByRole('complementary', { name: 'Workflows' }).getByRole('button', { name: /Two steps/ }).first().click();
  await page.locator('.react-flow__node[data-id="plan"]').click();
  await page.getByLabel('Title', { exact: true }).fill('Make a plan');
  await expect(page.getByText('Unsaved changes')).toBeVisible();
  await page.keyboard.press('Control+1');
  const dialog = page.getByRole('dialog', { name: 'Discard unsaved changes?' });
  await expect(dialog).toContainText('the workflow "Two steps"');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue('Make a plan');
  await page.keyboard.press('Control+1');
  await dialog.getByRole('button', { name: 'Save all' }).click();
  await expect.poll(() => readFileSync(join(repo, '.ade', 'workflows', 'two.yaml'), 'utf8')).toContain('Make a plan');
});

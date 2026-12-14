import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('M1 gate: open a repository, edit and save a file, restart, workspace and layout restored', async () => {
  const repo = makeRepo();
  const data = userDataDir();
  let { app, page } = await launch(data);
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  // Open README.md from the inspector's file list and save an edit.
  await page.getByRole('treeitem', { name: 'README.md' }).click();
  await expect(page.locator('.monaco-editor').first()).toBeVisible();
  await page.locator('.monaco-editor .view-lines').first().click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('Edited in ADE');
  await expect(page.getByText('Unsaved')).toBeVisible();
  await page.keyboard.press('Control+s');
  await expect(page.getByText('Saved README.md.')).toBeVisible();
  await expect.poll(() => readFileSync(join(repo, 'README.md'), 'utf8')).toContain('Edited in ADE');

  // The editor's keys stay with the editor. The Sessions page stays mounted under other pages: on the Plan page,
  // Ctrl Shift P must not open Go to file and Ctrl S must not save the editor's unsaved text.
  await page.keyboard.type(' again');
  await expect(page.getByText('Unsaved')).toBeVisible();
  await page.keyboard.press('Control+Shift+P');
  await expect(page.getByRole('main', { name: 'Plan' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Go to file' })).toHaveCount(0);
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(800);
  expect(readFileSync(join(repo, 'README.md'), 'utf8')).not.toContain('again');

  // PL-05: quitting with that unsaved text asks first; Discard quits without saving it.
  const closing = app.close();
  await page.getByRole('dialog', { name: 'Discard unsaved changes?' }).getByRole('button', { name: 'Discard' }).click();
  await closing;
  expect(readFileSync(join(repo, 'README.md'), 'utf8')).not.toContain('again');
  ({ app, page } = await launch(data));
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  await expect(page.locator('.dv-tab', { hasText: 'Editor' })).toBeVisible();
  await app.close();
});

test('M2 gate: tool call, approval, message, follow-up, history intact after restart', async () => {
  const repo = makeRepo();
  const data = userDataDir();
  let { app, page } = await launch(data);
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('read README.md\nask npm test\nsay All done.');
  await page.getByLabel('Title (optional)').fill('Gate session');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();

  await expect(page.getByText('README.md').first()).toBeVisible();
  const card = page.getByRole('region', { name: 'Approval request' });
  await expect(card).toBeVisible();
  await expect(page.getByRole('button', { name: 'Needs you: 1' })).toBeVisible();
  await card.getByRole('button', { name: 'Allow once' }).click();
  await expect(page.getByText('All done.', { exact: true })).toBeVisible();

  await page.getByLabel('Message Fake agent').fill('say Follow-up done.');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Follow-up done.', { exact: true })).toBeVisible();

  await app.close();
  ({ app, page } = await launch(data));
  await expect(page.getByRole('heading', { name: 'Gate session' })).toBeVisible();
  await expect(page.getByText('All done.', { exact: true })).toBeVisible();
  await expect(page.getByText('Follow-up done.', { exact: true })).toBeVisible();
  await expect(page.getByText('by you')).toBeVisible();
  writeFileSync(join(data, 'gate-passed'), 'ok');
  await app.close();
});

test('AP-04: an approval in the Needs-you inbox has Allow once and Reject buttons as well as A and R', async () => {
  const repo = makeRepo();
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.getByRole('button', { name: 'Switch workspace' }).click();
  await page.getByRole('menuitem', { name: /Open repository/ }).click();
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  await page.getByRole('button', { name: 'New session' }).first().click();
  await page.getByLabel('What should the agent do?').fill('ask npm test\nsay Inbox done.');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();

  await page.getByRole('button', { name: 'Needs you: 1' }).click();
  const inbox = page.getByRole('dialog', { name: 'Needs you' });
  await expect(inbox.getByRole('button', { name: /^Reject: / })).toHaveAttribute('aria-keyshortcuts', 'R');
  const allow = inbox.getByRole('button', { name: /^Allow once: / });
  await expect(allow).toHaveAttribute('aria-keyshortcuts', 'A');
  await allow.click();
  await expect(inbox.getByText('Nothing is waiting on you')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Needs you: 0' })).toBeVisible();
  await expect(page.getByText('Inbox done.', { exact: true })).toBeVisible();
  await app.close();
});

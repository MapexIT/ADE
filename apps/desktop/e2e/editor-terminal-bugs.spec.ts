import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('the editor types into a file with a byte order mark, and opens what is on disk now (ED-01)', async () => {
  const repo = makeRepo();
  const file = join(repo, 'Program.cs');
  writeFileSync(file, '﻿using System;\nclass A {}\n');
  execFileSync('git', ['add', '-A'], { windowsHide: true, cwd: repo });
  execFileSync('git', ['commit', '-q', '-m', 'source'], { windowsHide: true, cwd: repo });
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  const row = page.getByRole('tree', { name: 'Files' }).getByRole('treeitem', { name: 'Program.cs', exact: true });
  await row.click();
  const editor = page.locator('.monaco-editor').first();
  await expect(editor).toContainText('using System;');
  await editor.locator('.view-lines').click({ position: { x: 4, y: 6 } });
  await page.keyboard.press('Control+Home');
  await page.keyboard.type('// abc ', { delay: 30 });
  await page.keyboard.press('Control+s');
  await expect(page.getByText('Saved Program.cs.')).toBeVisible();
  expect(readFileSync(file, 'utf8')).toBe('﻿// abc using System;\nclass A {}\n');

  // Changed outside while nothing is unsaved: opening it again shows the new text.
  writeFileSync(file, 'class Changed {}\n');
  await row.click();
  await expect(editor).toContainText('class Changed');

  // Changed outside while something is unsaved: the question also offers the file as it is.
  await editor.locator('.view-lines').click({ position: { x: 4, y: 6 } });
  await page.keyboard.press('Control+Home');
  await page.keyboard.type('mine ');
  writeFileSync(file, 'class Again {}\n');
  await page.keyboard.press('Control+s');
  const dialog = page.getByRole('dialog', { name: 'The file changed on disk' });
  await dialog.getByRole('button', { name: 'Load the file' }).click();
  await expect(editor).toContainText('class Again');
  await expect(page.getByText('Unsaved', { exact: true })).toHaveCount(0);
  expect(readFileSync(file, 'utf8')).toBe('class Again {}\n');
  await app.close();
});

test('Enter on a destructive command leaves the question open, and Run it runs the command (SM-14)', async () => {
  const repo = makeRepo();
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  await page.keyboard.press('Control+5');
  await page.getByRole('button', { name: 'New terminal' }).first().click();
  await page.getByRole('menuitem', { name: /^Smart · / }).first().click();
  const terminal = page.locator('.xterm').last();
  await expect(terminal).toBeVisible();
  await page.waitForTimeout(2500);
  await terminal.click();
  writeFileSync(join(repo, 'README.md'), 'changed\n');
  await page.keyboard.type('git reset --hard HEAD', { delay: 20 });
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Run a destructive command?' });
  await expect(dialog).toBeVisible();
  await page.waitForTimeout(400);
  await expect(dialog).toBeVisible();
  expect(readFileSync(join(repo, 'README.md'), 'utf8')).toBe('changed\n');
  await dialog.getByRole('button', { name: 'Run it' }).click();
  await expect.poll(() => readFileSync(join(repo, 'README.md'), 'utf8').trim(), { timeout: 20_000 }).toBe('# Demo');
  await app.close();
});

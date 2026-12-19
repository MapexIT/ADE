import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('HI-21: save a redacted, self-contained digest of a session from the session menu', async () => {
  const repo = makeRepo();
  const token = `ghp_${'c'.repeat(36)}`;
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill(`plan Read;Write\nedit notes.txt token ${token} <img src=x onerror=alert(1)>\nsay Wrote notes.txt in ${repo}.`);
  await page.getByLabel('Title (optional)').fill('Digest demo');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByText('Turn 1 · finished')).toBeVisible();

  const out = join(mkdtempSync(join(tmpdir(), 'ade-digest-')), 'digest.html');
  await app.evaluate(({ dialog }, p) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: p })) as typeof dialog.showSaveDialog;
  }, out);
  await page.getByRole('button', { name: 'Session menu' }).click();
  await page.getByRole('menuitem', { name: /^Save session digest/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Save session digest' });
  // The redaction count shows before anything is saved.
  await expect(dialog.getByTestId('digest-redacted')).toContainText(/\d+ secrets? and \d+ paths? redacted/);
  await expect(dialog.getByRole('radio', { name: /Web page/ })).toBeChecked();
  await dialog.getByRole('button', { name: 'Save…' }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => existsSync(out)).toBe(true);

  const html = readFileSync(out, 'utf8');
  expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
  expect(html).toContain("script-src 'none'");
  expect(html).toContain('Digest demo');
  expect(html).toContain('Fake agent');
  expect(html).toContain('demo-repo');
  expect(html).toContain('notes.txt');
  expect(html).toContain('Wrote notes.txt in');
  expect(html).toContain('[redacted]');
  expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  expect(html).not.toContain(token);
  expect(html).not.toContain(repo);
  expect(html).not.toMatch(/<script|<img|<link|https?:\/\//i);

  // The same dialog saves Markdown.
  const md = join(mkdtempSync(join(tmpdir(), 'ade-digest-')), 'digest.md');
  await app.evaluate(({ dialog }, p) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: p })) as typeof dialog.showSaveDialog;
  }, md);
  await page.getByRole('button', { name: 'Session menu' }).click();
  await page.getByRole('menuitem', { name: /^Save session digest/ }).click();
  await dialog.getByRole('radio', { name: /Markdown/ }).check();
  await expect(dialog.getByRole('button', { name: 'Save…' })).toBeEnabled();
  await dialog.getByRole('button', { name: 'Save…' }).click();
  await expect.poll(() => existsSync(md)).toBe(true);
  const text = readFileSync(md, 'utf8');
  expect(text).toContain('# Digest demo');
  expect(text).toContain('```diff');
  expect(text).not.toContain(token);
  await app.close();
});

import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';
test('SR-10: a conversation from the agent CLI is listed and continues in a new session with its history, without the New session step', async () => {
  const data = userDataDir();
  const repo = makeRepo();
  const { app, page } = await launch(data);
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  const root = realpathSync.native(repo);
  mkdirSync(join(data, 'fake-agent'), { recursive: true });
  writeFileSync(join(data, 'fake-agent', 'cli-1.json'), JSON.stringify({ cwd: root, modeId: 'build', title: 'Fix the flaky parser test', updatedAt: '2026-11-27T10:00:00Z', history: [{ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Fix the flaky parser test' } }, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Earlier answer from the CLI' } }] }));
  // One from another folder: listed under All folders only, like Ctrl A in `claude --resume`.
  writeFileSync(join(data, 'fake-agent', 'cli-2.json'), JSON.stringify({ cwd: join(root, '..', 'another-project'), modeId: 'build', title: 'Another project', updatedAt: '2026-11-26T10:00:00Z', history: [] }));
  await page.getByRole('button', { name: 'Continue from a CLI' }).click();
  await expect(page.getByRole('list', { name: 'CLI conversations' }).or(page.getByText('No conversations found'))).toBeVisible({ timeout: 60000 });
  const dialog = page.getByRole('dialog', { name: 'Continue from a CLI' });
  await expect(dialog.getByRole('button', { name: 'Another project' })).toHaveCount(0);
  await expect(dialog.getByTestId('cli-count')).toHaveText(/^\d+ conversations? can be continued$/);
  await dialog.getByRole('button', { name: /^All folders · \d+$/ }).click();
  await expect(dialog.getByRole('button', { name: /Another project/ })).toBeVisible();
  await dialog.getByRole('button', { name: /^This repository · \d+$/ }).click();
  await page.getByRole('button', { name: /Fix the flaky parser test/ }).click();
  // No New session step: the session opens at once with the conversation loaded, ready for the next message.
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByText('Earlier answer from the CLI')).toBeVisible({ timeout: 30000 });
  await expect(page.getByTestId('session-header')).toContainText('Ready');
  const box = page.getByRole('textbox', { name: /^Message/ });
  await box.fill('say carrying on');
  await box.press('Enter');
  await expect(page.getByText('carrying on', { exact: false }).last()).toBeVisible({ timeout: 30000 });
  await app.close();
});

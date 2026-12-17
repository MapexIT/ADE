import { expect, test, type Page } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

async function startSession(page: Page, title: string, prompt: string) {
  await page.keyboard.press('Control+n');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByLabel('What should the agent do?').fill(prompt);
  await page.getByLabel('Title (optional)').fill(title);
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
}

test('AP-02: a reject note goes once, Needs you keeps a selection, and requests left at a restart read Cancelled', async () => {
  test.setTimeout(120_000);
  const repo = makeRepo();
  const data = userDataDir();
  let { app, page } = await launch(data);
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  // Reject with a note, pressed twice in a row: the note is sent once.
  await startSession(page, 'Note task', 'ask npm install\nsay First done.');
  const card = page.getByRole('region', { name: 'Approval request' });
  await card.getByRole('button', { name: 'Reject with a note' }).click();
  await card.getByLabel('Tell the agent what to do instead. It is sent when the turn ends.').fill('Use pnpm instead');
  await card.getByRole('button', { name: 'Reject and send the note' }).dblclick();
  await expect(page.getByText('Turn 2 · finished')).toBeVisible();
  await expect(page.getByText('Note: Use pnpm instead')).toBeVisible();
  await expect(page.getByText('Use pnpm instead', { exact: true })).toHaveCount(1);
  await expect(page.getByText('Turn 3', { exact: false })).toHaveCount(0);

  // Three sessions wait for an approval; the agents then hang, so nothing else joins Needs you.
  await startSession(page, 'Left waiting', 'ask npm run build\nhang');
  await startSession(page, 'Needs A', 'ask npm test\nhang');
  await startSession(page, 'Needs B', 'ask git status\nhang');
  await page.getByRole('button', { name: /^Needs you/ }).click();
  const inbox = page.getByRole('dialog', { name: 'Needs you' });
  const approvals = inbox.locator('[role="option"][data-kind="permission"]');
  const selected = inbox.getByRole('option', { selected: true });
  await expect(approvals).toHaveCount(3);
  await expect(inbox).toContainText('On an approval, A allows once and R rejects.');
  const list = inbox.getByRole('listbox', { name: 'Needs you' });
  await list.focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowDown');
  await expect(selected).toContainText('git status');
  // A answers the last item; the selection moves to the new last item and the keys keep working.
  await page.keyboard.press('a');
  await expect(approvals).toHaveCount(2);
  await expect(selected).toHaveCount(1);
  await expect(selected).toContainText('npm test');
  await page.keyboard.press('r');
  await expect(approvals).toHaveCount(1);
  await expect(selected).toContainText('npm run build');
  // Enter opens the one left.
  await page.keyboard.press('Enter');
  await expect(inbox).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Left waiting' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Approvals waiting' })).toBeVisible();

  // ADE closes while the request waits. After the restart it reads cancelled and leaves the pinned bar.
  await app.close();
  ({ app, page } = await launch(data));
  await page.getByRole('complementary', { name: 'Sessions' }).getByRole('button', { name: /Left waiting Fake agent/ }).click();
  await expect(page.getByRole('heading', { name: 'Left waiting' })).toBeVisible();
  await expect(page.getByText('Cancelled · automatically')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Approval request' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Approvals waiting' })).toHaveCount(0);
  await app.close();
});

test('a held key answers one approval, a double Enter sends once, and an edit of a queued message survives the end of the turn', async () => {
  test.setTimeout(120_000);
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, makeRepo());
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  await startSession(page, 'Held A', 'ask npm test\nsay done');
  await startSession(page, 'Held B', 'ask git status\nsay done');
  await page.getByRole('button', { name: /^Needs you/ }).click();
  const inbox = page.getByRole('dialog', { name: 'Needs you' });
  const approvals = inbox.locator('[role="option"][data-kind="permission"]');
  await expect(approvals).toHaveCount(2);
  await inbox.getByRole('listbox', { name: 'Needs you' }).focus();
  await page.keyboard.down('a');
  for (let i = 0; i < 10; i++) {
    await page.keyboard.down('a'); // Playwright marks a second "down" as a repeat
    await page.waitForTimeout(50);
  }
  await page.keyboard.up('a');
  await expect(approvals).toHaveCount(1);
  await page.keyboard.press('Escape');

  await startSession(page, 'Once', 'say ready');
  await expect(page.getByText('Turn 1 · finished')).toBeVisible();
  const box = page.getByRole('textbox', { name: /Message/ }).last();
  await box.fill('sleep 2500\nsay only once');
  await box.evaluate((el) => {
    for (let i = 0; i < 2; i++) el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
  await expect(page.getByText('Turn 2', { exact: false }).first()).toBeVisible();
  await expect(page.getByLabel('Queued messages')).toHaveCount(0);

  // Still being edited when the turn ends: the message goes as it was, and the edit is in the message box.
  await box.fill('say as it was');
  await box.press('Enter');
  const queued = page.getByLabel('Queued messages');
  await queued.getByRole('button', { name: 'Edit' }).click();
  await queued.getByLabel('Edit queued message').fill('say my better words');
  await expect(box).toHaveValue('say my better words', { timeout: 15_000 });
  await app.close();
});

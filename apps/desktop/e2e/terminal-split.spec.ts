import { expect, test, type Page } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

async function openSmartTerminal(page: Page) {
  await page.keyboard.press('Control+5');
  await page.getByRole('button', { name: 'New terminal' }).first().click();
  await page.getByRole('menuitem', { name: /^Smart · / }).first().click();
  await expect(page.locator('.xterm').last()).toBeVisible();
}

test('the terminal and its command blocks are resized with a divider, by mouse and keyboard, and the split is kept', async () => {
  const repo = makeRepo();
  const dir = userDataDir();
  let { app, page } = await launch(dir);
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  await openSmartTerminal(page);

  const divider = page.getByRole('separator', { name: 'Resize the terminal and its command blocks' }).filter({ visible: true });
  await expect(divider).toBeVisible();
  const before = Number(await divider.getAttribute('aria-valuenow'));
  expect(before).toBeGreaterThan(40);
  expect(before).toBeLessThan(75);

  // Drag the divider 200px to the left: the terminal gets narrower, the blocks wider.
  const box = (await divider.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 100, box.y + box.height / 2, { steps: 5 });
  await page.mouse.move(box.x + box.width / 2 - 200, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  const dragged = Number(await divider.getAttribute('aria-valuenow'));
  expect(dragged).toBeLessThan(before);

  // Keyboard: Right widens the terminal, End takes it to its widest, Enter restores the default.
  await divider.focus();
  await page.keyboard.press('ArrowRight');
  await expect(divider).toHaveAttribute('aria-valuenow', String(dragged + 2));
  await page.keyboard.press('End');
  const widest = Number(await divider.getAttribute('aria-valuenow'));
  expect(widest).toBeGreaterThan(dragged + 2);
  await page.keyboard.press('Home');
  const narrowest = Number(await divider.getAttribute('aria-valuenow'));
  expect(narrowest).toBeLessThan(dragged);
  await app.close();

  // The split is remembered, and every place the terminal is shown has the same split (a hidden copy once kept its own).
  ({ app, page } = await launch(dir));
  await openSmartTerminal(page);
  // The restored split is the stored one, held to the panes' minimum widths: Dockview can give the panel less room
  // on this launch, so the exact value depends on the panel's width, but it is never the default again.
  const restored = page.getByRole('separator', { name: 'Resize the terminal and its command blocks' }).filter({ visible: true });
  await expect.poll(async () => Number(await restored.getAttribute('aria-valuenow'))).toBeLessThan(before);
  expect(Number(await restored.getAttribute('aria-valuenow'))).toBeGreaterThanOrEqual(narrowest);
  await app.close();
});

test('terminal search opens from its visible button as well as Ctrl F, with next and previous match buttons', async () => {
  const repo = makeRepo();
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  await openSmartTerminal(page);

  const open = page.getByRole('button', { name: 'Search the terminal' }).last();
  await expect(open).toHaveAttribute('aria-keyshortcuts', 'Control+F');
  await open.click();
  const input = page.getByRole('textbox', { name: 'Search the terminal' });
  await expect(input).toBeFocused();
  await expect(page.getByRole('button', { name: 'Next match' })).toBeDisabled();
  await input.fill('demo');
  await expect(page.getByRole('button', { name: 'Next match' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Previous match' })).toHaveAttribute('aria-keyshortcuts', 'Shift+Enter');
  await page.getByRole('button', { name: 'Close search' }).click();
  await expect(input).toBeHidden();
  await expect(open).toBeVisible();
  await app.close();
});

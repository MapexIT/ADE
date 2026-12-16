import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('WA-19: what the CLI can do, from the session tab', async () => {
  test.setTimeout(150_000);
  const { app, page } = await launch(userDataDir());
  const shot = async (name: string) => {
    if (process.env.ADE_SHOTS) await page.waitForTimeout(400).then(() => page.screenshot({ path: `${process.env.ADE_SHOTS}/${name}.png` }));
  };
  if (process.env.ADE_SHOTS) await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1600, 1000));
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, makeRepo());
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('plan Read the notes | Change them | Run the checks\nread README.md\nsay Looking at the notes first.\nedit notes.txt x\nsay ## Done\n\nThe notes now say how to change the **fence**.');
  await page.getByLabel('Title (optional)').fill('Session tab');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByText('Turn 1 · finished')).toBeVisible();
  await shot('tab-1');

  // Model and settings: one button says what is set; a model with effort levels brings that setting along.
  const settings = page.getByTestId('agent-settings');
  await expect(settings).toHaveText('Fake small');
  await settings.click();
  const pop = page.getByRole('dialog', { name: 'Agent settings' });
  await pop.getByLabel('Model', { exact: true }).selectOption('fake-large');
  await pop.getByLabel('Effort', { exact: true }).selectOption('high');
  await pop.getByRole('switch', { name: 'Fast mode' }).click();
  await expect(settings).toHaveText('Fake large · High · Fast mode');
  await shot('tab-2-settings');
  await page.keyboard.press('Escape');
  await expect(pop).toBeHidden();

  // The session menu: in words, with the name each has after a slash.
  await page.getByRole('button', { name: 'Session menu' }).click();
  await expect(page.getByRole('menuitem', { name: /^Copy the last answer/ })).toContainText('/copy');
  await shot('tab-3-menu');
  await page.keyboard.press('Escape');

  // The same from the box: `/model` opens the settings and is not sent.
  const box = page.getByRole('textbox', { name: /^Message Fake agent in / });
  await box.fill('/mod');
  await expect(page.getByRole('listbox', { name: 'Fake agent commands' }).getByRole('option')).toContainText(['in ADE']);
  await box.press('Enter');
  await expect(pop).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(box).toHaveValue('');
  await box.fill('/');
  await shot('tab-4-slash');
  await box.fill('');

  // `@` completes a file and attaches it.
  await box.pressSequentially('explain @READ');
  await expect(page.getByTestId('file-menu').getByRole('option').first()).toHaveText('README.md');
  await shot('tab-5-files');
  await box.press('Enter');
  await expect(box).toHaveValue('explain @README.md ');
  await expect(page.getByLabel('Attachments')).toContainText('README.md');
  await page.getByRole('button', { name: 'Remove README.md' }).click();
  await box.fill('');

  // Up brings back what was sent; a sent message also has a button for it.
  await box.press('ArrowUp');
  await expect(box).toHaveValue(/^plan Read the notes/);
  await box.press('ArrowDown');
  await expect(box).toHaveValue('');
  await page.getByText('read README.md').hover();
  await page.getByRole('button', { name: 'Use again' }).click();
  await expect(box).toHaveValue(/^plan Read the notes/);

  // The caret goes to the end on the next frame; filling the box within that frame would add to the text.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

  // `!` runs in the session's terminal, not in the conversation.
  await box.fill('!git --version');
  await expect(page.getByText("Runs in this session's terminal. The agent does not see it.")).toBeVisible();
  await box.press('Enter');
  await expect(page.locator('.xterm').or(page.getByText(/git version \d/)).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/git version \d/).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Turn 2')).toHaveCount(0);
  await shot('tab-6-shell');
  await app.close();
});

test('WA-19: a file pasted in the box is attached, and a picture only when the agent takes them', async () => {
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, makeRepo());
  await page.keyboard.press('Control+o');
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('say Hello.');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByText('Turn 1 · finished')).toBeVisible();
  const box = page.getByRole('textbox', { name: /^Message Fake agent in / });
  const paste = (file: { name: string; type: string }) =>
    box.evaluate((el, f) => {
      const data = new DataTransfer();
      data.items.add(new File(['one line'], f.name, { type: f.type }));
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, file);
  await paste({ name: 'shot.png', type: 'image/png' });
  await expect(page.getByText('This agent does not take pictures.')).toBeVisible();
  await expect(page.getByLabel('Attachments')).toHaveCount(0);
  await paste({ name: 'log.txt', type: 'text/plain' });
  await expect(page.getByLabel('Attachments')).toContainText('log.txt');
  await app.close();
});

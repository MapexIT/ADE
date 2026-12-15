import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

test("ST-04: the agent's slash commands in the composer, the Commands browser and New session", async () => {
  const repo = makeRepo();
  const data = userDataDir();
  const { app, page } = await launch(data);
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('say Hello.');
  await page.getByLabel('Title (optional)').fill('Commands task');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByTestId('session-header').getByText('Ready for review', { exact: true })).toBeVisible();

  // Typing / lists what the agent advertised, with what each command does and the input it takes.
  const box = page.getByRole('textbox', { name: /^Message Fake agent/ });
  await box.fill('/');
  const menu = page.getByRole('listbox', { name: 'Fake agent commands' });
  await expect(menu.getByRole('option').filter({ hasNotText: 'in ADE' })).toHaveCount(3);
  await expect(menu.getByRole('option').first()).toContainText('Review the current changes');
  await expect(menu).toContainText('<file or symbol to explain>');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/commands-menu.png` });

  // Matching by what it does, arrow keys and Enter pick it; the hint says what to type next.
  await box.fill('/plain words');
  await expect(menu).toHaveCount(0);
  await box.fill('/expl');
  await expect(menu.getByRole('option')).toHaveCount(1);
  await expect(menu.getByRole('option').first()).toHaveAttribute('aria-selected', 'true');
  await box.press('Enter');
  await expect(box).toHaveValue('/explain ');
  await expect(page.getByTestId('command-input-hint')).toContainText('/explain takes file or symbol to explain');
  await box.pressSequentially('src/app.ts');
  await expect(page.getByTestId('command-input-hint')).toHaveCount(0);

  // Escape closes the menu, not more.
  await box.fill('/');
  await box.press('ArrowDown');
  await expect(menu.getByRole('option').nth(1)).toHaveAttribute('aria-selected', 'true');
  await box.press('Escape');
  await expect(menu).toHaveCount(0);
  await box.fill('');

  // The Commands browser: search, use or send straight away.
  const browser = page.getByTestId('command-browser');
  await expect(browser).toHaveAccessibleName('Fake agent commands: 3 available');
  await browser.click();
  const pop = page.getByRole('dialog', { name: 'Fake agent commands' });
  await expect(pop).toContainText('Advertised by Fake agent in this session.');
  await pop.getByRole('searchbox', { name: 'Search commands' }).fill('tests');
  await expect(pop.getByRole('button', { name: /^Use \// })).toHaveCount(1);
  if (process.env.SHOT) {
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${process.env.SHOT}/commands-browser.png` });
  }
  await pop.getByRole('button', { name: 'Send /test now' }).click();
  await expect(pop).toHaveCount(0);
  await expect(box).toHaveValue('');
  await expect(page.getByText('/test', { exact: true }).first()).toBeVisible();

  // Used commands come first next time.
  await browser.click();
  await expect(pop.getByRole('region', { name: 'Recently used' })).toContainText('/test');
  await page.keyboard.press('Escape');

  // New session offers the list the agent sent last time, and says it is remembered.
  await page.keyboard.press('Control+n');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  const prompt = page.getByLabel('What should the agent do?');
  await prompt.fill('/');
  await expect(page.getByRole('listbox', { name: 'Fake agent commands' }).getByRole('option').first()).toContainText('/test');
  await prompt.press('Escape');
  await expect(page.getByRole('listbox', { name: 'Fake agent commands' })).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'New session' })).toBeVisible();
  await prompt.fill('the login form');
  await page.getByRole('dialog', { name: 'New session' }).getByTestId('command-browser').click();
  const remembered = page.getByRole('dialog', { name: 'Fake agent commands' });
  await expect(remembered).toContainText('Remembered from your last Fake agent session.');
  if (process.env.SHOT) {
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${process.env.SHOT}/commands-remembered.png` });
  }
  await remembered.getByRole('button', { name: /^Use \/explain/ }).click();
  await expect(prompt).toHaveValue('/explain the login form');
  if (process.env.SHOT) {
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${process.env.SHOT}/commands-new-session.png` });
  }
  await app.close();
});

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { APP_VERSION } from '../../../packages/contracts/src/version.ts';
import { launch, makeRepo, openPage, stubDirectoryPicker, userDataDir } from './helpers.ts';

/**
 * Every control in the top bar is on screen, inside its group (the page tabs never scroll) and not covered by
 * anything (the peek, its chip, a panel): the element at its centre is the control itself.
 */
async function expectWholeBar(page: Page, where: string) {
  const problems = await page.evaluate(() => {
    const header = document.querySelector('header')!;
    const nav = header.querySelector('nav[aria-label="Main"]') as HTMLElement;
    const out: string[] = [];
    if (nav.scrollWidth > nav.clientWidth + 1) out.push(`page tabs scroll (${nav.scrollWidth} > ${nav.clientWidth})`);
    const navBox = nav.getBoundingClientRect();
    // UI-R8: the page tabs fill the bar: the nav reaches the right-hand group, and its tabs reach the nav's far edge.
    const right = header.querySelector('[data-fit-right]') as HTMLElement;
    const gap = right.getBoundingClientRect().left - navBox.right;
    if (gap > 13) out.push(`${Math.round(gap)} px of empty space after the page tabs`);
    const tabs = [...nav.children].filter((c) => c.getBoundingClientRect().width > 0);
    const lastTab = tabs[tabs.length - 1]!.getBoundingClientRect();
    if (navBox.right - lastTab.right > 6) out.push(`the tabs leave ${Math.round(navBox.right - lastTab.right)} px empty in the nav`);
    for (const el of header.querySelectorAll<HTMLElement>('button')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue; // not rendered (e.g. the agent pulse with no agents)
      const name = el.getAttribute('aria-label') ?? el.textContent?.trim() ?? '?';
      if (r.left < 0 || r.right > window.innerWidth + 0.5) out.push(`${name} is off screen`);
      if (nav.contains(el) && (r.left < navBox.left - 0.5 || r.right > navBox.right + 0.5)) out.push(`${name} is cut off in the tabs`);
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (!hit || !el.contains(hit)) out.push(`${name} is covered by ${hit?.tagName.toLowerCase() ?? 'nothing'}`);
    }
    return out;
  });
  expect(problems, where).toEqual([]);
}

async function resize(app: ElectronApplication, page: Page, width: number) {
  await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0]?.setSize(w, 800), width);
  await expect.poll(() => page.evaluate(() => window.outerWidth)).toBe(width);
  // The fit runs on the next frame after a resize.
  await page.waitForTimeout(150);
}

test('the top bar shows every page tab and control at every width, with the peek open or pinned', async () => {
  const repo = makeRepo();
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('say done');
  await page.getByLabel('Title (optional)').fill('Wide title for a session');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: 'Wide title for a session' })).toBeVisible();

  // A second session keeps working, so the agent pulse is in the bar too.
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('sleep 60000\nsay done');
  await page.getByLabel('Title (optional)').fill('Busy');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: 'Busy' })).toBeVisible();
  const pulse = page.getByRole('button', { name: /agents? working in \d+ teams?/ });
  await expect(pulse).toBeVisible({ timeout: 30_000 });

  const nav = page.getByRole('navigation', { name: 'Main' });
  const widths = [960, 1024, 1280, 1440, 1920];
  // Sessions shows the most controls (Panels); Review has the peek pinnable beside it.
  // PK-05: the version stands on the Help button at every width.
  const version = page.getByRole('button', { name: 'Help centre' }).getByText(`v${APP_VERSION}`, { exact: true });
  for (const width of widths) {
    await resize(app, page, width);
    await expectWholeBar(page, `Sessions at ${width} px`);
    await expect(version).toBeInViewport({ ratio: 1 });
    if (process.env.ADE_SHOTS) await page.screenshot({ path: `${process.env.ADE_SHOTS}/bar-${width}.png`, clip: { x: 0, y: 0, width: width - 20, height: 90 } });
  }

  await openPage(page, 'Review');
  await page.getByRole('button', { name: 'Peek at a session' }).click();
  const peek = page.getByRole('complementary', { name: /^Peek: / });
  await expect(peek).toBeVisible();
  for (const width of widths) {
    await resize(app, page, width);
    await expectWholeBar(page, `peek open at ${width} px`);
  }
  await peek.getByRole('button', { name: 'Pin' }).click();
  await expect(peek.getByRole('button', { name: 'Pinned' })).toBeVisible();
  for (const width of widths) {
    await resize(app, page, width);
    await expectWholeBar(page, `peek pinned at ${width} px`);
  }
  // Every page still opens at the narrowest width (a tab, or its entry in the More menu), the open page is a tab, and
  // the agent pulse is still there.
  await resize(app, page, 960);
  await expect(pulse).toBeVisible();
  for (const name of ['Sessions', 'Pull requests', 'Plan', 'Integrate']) {
    await openPage(page, name);
    await expect(nav.getByRole('button', { name, exact: true })).toHaveAttribute('aria-current', 'page');
  }
  await app.close();
});

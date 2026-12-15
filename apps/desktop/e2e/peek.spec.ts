import { expect, test, type Locator, type Page } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

async function startSession(page: Page, title: string, script: string[]) {
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill(script.join('\n'));
  await page.getByLabel('Title (optional)').fill(title);
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
}

/** No element in the region has a green, amber or red text, background or border colour (the three-colour rule). */
async function expectNoStatusColour(region: Locator) {
  const offenders = await region.evaluate((root) => {
    const hue = (css: string): string | null => {
      const m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?/.exec(css);
      if (!m) return null;
      const [r, g, b] = [Number(m[1]) / 255, Number(m[2]) / 255, Number(m[3]) / 255];
      if (m[4] !== undefined && Number(m[4]) === 0) return null;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const d = max - min;
      // Greys (black and white mixes) have no hue.
      if (d < 0.12 || max < 0.15) return null;
      let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      h = (h * 60 + 360) % 360;
      // Violet sits around 250 to 290 degrees; anything from red through amber and green to cyan is a status colour.
      return h < 200 || h > 330 ? `${Math.round(h)}°` : null;
    };
    const found: string[] = [];
    for (const el of [root, ...root.querySelectorAll('*')]) {
      const s = getComputedStyle(el);
      for (const prop of ['color', 'backgroundColor', 'borderLeftColor', 'borderTopColor'] as const) {
        const h = hue(s[prop]);
        if (h) found.push(`${el.tagName.toLowerCase()} ${prop} ${s[prop]} (${h})`);
      }
    }
    return found;
  });
  expect(offenders).toEqual([]);
}

test('PL-09: peek at a session from another page, answer it, message it, pin it', async () => {
  const repo = makeRepo();
  const data = userDataDir();
  const { app, page } = await launch(data);
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  await startSession(page, 'Session A', ['say done']);
  await startSession(page, 'Session B', ['ask npm test', 'say B done.']);
  await page.getByRole('button', { name: /^(New since you last looked )?Session A/ }).first().click();
  await expect(page.getByRole('heading', { name: 'Session A' })).toBeVisible();

  // From Observe: focus Session B's card and press the shortcut.
  await page.keyboard.press('Control+6');
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav.getByRole('button', { name: 'Observe' })).toHaveAttribute('aria-current', 'page');
  // OB-T00: Observe opens on the board; the cards are under Agents.
  await page.getByRole('tab', { name: 'Agents' }).click();
  const card = page.getByRole('button', { name: /^(New since you last looked )?Session B, Fake agent/ });
  await expect(card).toBeVisible();
  const pressed = await card.getAttribute('aria-pressed');
  // Count clicks on the card: Space activates a focused button, and the chord must not.
  await card.evaluate((el) => {
    (window as unknown as { peekClicks: number }).peekClicks = 0;
    el.addEventListener('click', () => (window as unknown as { peekClicks: number }).peekClicks++);
  });
  await card.focus();
  await page.keyboard.press('Control+Shift+Space');

  const region = page.getByRole('complementary', { name: 'Peek: Session B' });
  await expect(region).toBeVisible();
  await expect(region).toContainText('Not sandboxed');
  await expect(region).toContainText('Fake agent asks to: Run npm test');
  // Focus stayed on the card, the page did not change, and the chord did not click the card.
  await expect(card).toBeFocused();
  await expect(nav.getByRole('button', { name: 'Observe' })).toHaveAttribute('aria-current', 'page');
  expect(await card.getAttribute('aria-pressed')).toBe(pressed);
  expect(await page.evaluate(() => (window as unknown as { peekClicks: number }).peekClicks)).toBe(0);
  // Control: Space alone does click it, so the count above means something.
  await page.keyboard.press('Space');
  await expect.poll(() => page.evaluate(() => (window as unknown as { peekClicks: number }).peekClicks)).toBe(1);
  await expect(region).toBeVisible();
  await expectNoStatusColour(region);
  if (process.env.ADE_SHOTS) await page.screenshot({ path: `${process.env.ADE_SHOTS}/peek-open.png` });

  // Answer in the peek: the card leaves and the agent's next message streams into the tail.
  await region.getByRole('button', { name: 'Allow once' }).click();
  await expect(region.getByRole('region', { name: 'Approval request' })).toHaveCount(0);
  await expect(region.getByRole('region', { name: 'Latest' })).toContainText('B done.');

  // Message the agent from the peek.
  await expect(region.getByRole('region', { name: 'Now' })).toContainText('Turn 1 finished');
  await region.getByLabel('Message Fake agent').fill('say again');
  await region.getByRole('button', { name: 'Send' }).click();
  await expect(region.getByRole('region', { name: 'Latest' }).getByText('again', { exact: true })).toBeVisible();
  await expect(region.getByLabel('Message Fake agent')).toHaveValue('');

  // The shortcut moves between the page and the peek; Esc closes and returns focus.
  await region.getByLabel('Message Fake agent').focus();
  await page.keyboard.press('Control+Shift+Space');
  await expect(card).toBeFocused();
  await page.keyboard.press('Control+Shift+Space');
  await expect(region).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(region).toBeHidden();
  await expect(card).toBeFocused();

  // The top bar button opens it on the last peeked session; Pin keeps it across pages and a reload.
  const button = page.getByRole('button', { name: 'Peek at a session' });
  await button.click();
  await expect(region).toBeVisible();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await region.getByRole('button', { name: 'Pin', exact: true }).click();
  await expect(region.getByRole('button', { name: 'Pinned' })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Control+2');
  await expect(nav.getByRole('button', { name: 'Review' })).toHaveAttribute('aria-current', 'page');
  await expect(region).toBeVisible();
  if (process.env.ADE_SHOTS) await page.screenshot({ path: `${process.env.ADE_SHOTS}/peek-pinned.png` });
  await expectNoStatusColour(region);
  await page.reload();
  await expect(region).toBeVisible();
  await page.keyboard.press('Control+2');
  await expect(region.getByRole('region', { name: 'Latest' })).toContainText('again');

  // Unpin, then show Session B on the Sessions page: the peek closes.
  await region.getByRole('button', { name: 'Pinned' }).click();
  await page.keyboard.press('Control+1');
  await expect(region).toBeHidden();
  await page.getByRole('button', { name: /^(New since you last looked )?Session B/ }).first().click();
  await expect(page.getByRole('heading', { name: 'Session B' })).toBeVisible();
  await expect(region).toBeHidden();
  await app.close();
});

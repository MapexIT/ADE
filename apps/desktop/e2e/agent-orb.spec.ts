import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('WA-08: the session header orb rests, follows a turn while it generates, and stands still under reduced motion', async () => {
  // Chunks a little apart, as a real agent streams them, so the orb has a stream to follow.
  const { app, page } = await launch(userDataDir(), { ADE_FAKE_CHUNK_DELAY_MS: '15' });
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, makeRepo());
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('say Ready when you are.');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  const session = page.getByRole('main', { name: 'Session' });
  await expect(session.getByText('Turn 1 · finished')).toBeVisible({ timeout: 20_000 });

  // At rest: on, moving, and saying so.
  const orb = page.getByTestId('session-header').getByRole('img', { name: 'Agent idle' });
  await expect(orb).toBeVisible();
  await expect(orb).toHaveAttribute('data-moving', 'true');
  const picture = () => orb.evaluate((c) => (c as HTMLCanvasElement).toDataURL());
  const first = await picture();
  await expect.poll(picture, { message: 'never frozen at rest' }).not.toBe(first);
  const slot = page.getByTestId('session-header').getByTestId('agent-orb-slot');
  const box = (await slot.boundingBox())!;
  expect(box.width).toBeLessThanOrEqual(64);
  expect(box.width).toBeGreaterThanOrEqual(24);
  await expect(orb).toHaveAttribute('data-grown', 'false');
  if (process.env.ADE_SHOTS) {
    await page.waitForTimeout(1500);
    await orb.screenshot({ path: `${process.env.ADE_SHOTS}/orb-rest.png` });
    await page.getByTestId('session-header').screenshot({ path: `${process.env.ADE_SHOTS}/orb-header-rest.png` });
  }

  // A turn: idle, then generating while it streams and uses a tool, then idle again.
  const composer = page.getByRole('textbox', { name: /^Message Fake agent/ });
  const long = 'The orb follows what the agent streams, a few characters at a time. '.repeat(6);
  await composer.fill(`think ${long}\nread README.md\nsay ${long}\nread package.json\nsay ${long}\nsleep 2500\nsay Done.`);
  await composer.press('Enter');
  const busy = page.getByTestId('session-header').getByRole('img', { name: 'Agent generating' });
  await expect(busy).toBeVisible();
  await expect(busy).toHaveAttribute('data-orb-mode', 'generating');
  // Generating, it grows, but its place in the header keeps its size: the canvas overhangs it out of the flow.
  await expect(busy).toHaveAttribute('data-grown', 'true');
  expect((await slot.boundingBox())!.width).toBe(box.width);
  expect(await busy.evaluate((c) => getComputedStyle(c).position)).toBe('absolute');
  // It takes no clicks: the point under the grown orb belongs to the header, never to the canvas.
  const hit = await busy.evaluate((c) => {
    const r = c.getBoundingClientRect();
    const el = document.elementFromPoint(r.left + r.width / 3, r.top + r.height / 2);
    return el === c;
  });
  expect(hit).toBe(false);
  if (process.env.ADE_SHOTS) {
    for (const i of [1, 2, 3]) {
      await page.waitForTimeout(260);
      await busy.screenshot({ path: `${process.env.ADE_SHOTS}/orb-generating-${i}.png` });
    }
    await page.getByTestId('session-header').screenshot({ path: `${process.env.ADE_SHOTS}/orb-header-generating.png` });
  }
  await expect(session.getByText('Turn 2 · finished')).toBeVisible({ timeout: 30_000 });
  await expect(orb).toBeVisible();
  await expect(orb).toHaveAttribute('data-grown', 'false');

  // Reduced motion: a still orb that still says its state.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(orb).toHaveAttribute('data-moving', 'false');
  const still = await picture();
  await page.waitForTimeout(600);
  expect(await picture()).toBe(still);
  await composer.fill('sleep 1500\nsay Still here.');
  await composer.press('Enter');
  await expect(busy).toBeVisible();
  await expect(busy).toHaveAttribute('data-moving', 'false');
  // Still: no growing, only its opacity changes.
  await expect(busy).toHaveAttribute('data-grown', 'false');
  expect((await busy.boundingBox())!.width).toBeLessThan(box.width * 1.3);
  if (process.env.ADE_SHOTS) await busy.screenshot({ path: `${process.env.ADE_SHOTS}/orb-still-generating.png` });
  await expect(session.getByText('Turn 3 · finished')).toBeVisible({ timeout: 30_000 });
  await expect(orb).toBeVisible();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(orb).toHaveAttribute('data-moving', 'true');
  await app.close();
});

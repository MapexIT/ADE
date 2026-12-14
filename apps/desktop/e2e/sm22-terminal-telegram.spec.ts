import { chmodSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

/** A local stand-in for the Telegram Bot API (as in telegram.spec.ts): records calls, serves queued updates. */
function botApi() {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const queue: unknown[] = [];
  let nextId = 1;
  const server: Server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += String(c)));
    req.on('end', () => {
      const method = (req.url ?? '').split('/').at(-1) ?? '';
      const params = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      calls.push({ method, params });
      const reply = (result: unknown) => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ ok: true, result }));
      };
      if (method === 'getMe') return reply({ username: 'ade_test_bot', first_name: 'ADE' });
      if (method === 'getUpdates') {
        const answer = () => reply(queue.splice(0));
        return queue.length ? answer() : void setTimeout(answer, 300);
      }
      reply(true);
    });
  });
  return {
    sent: () => calls.filter((c) => c.method === 'sendMessage').map((c) => String(c.params.text)),
    message: (text: string) => queue.push({ update_id: nextId++, message: { message_id: 100 + nextId, date: Math.floor(Date.now() / 1000), chat: { id: 42, type: 'private' }, text } }),
    start: () => new Promise<string>((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`))),
    stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/**
 * A stand-in agent CLI started as `claude` (so ADE recognises it): each prompt line makes it "work" for 6 s, printing
 * a counter like a spinner, then it waits; `hi` is answered at once (a short turn); `exit` ends it with code 3. Plain
 * node, no network.
 */
const FAKE_CLI = [
  "import { createInterface } from 'node:readline';",
  "process.stdout.write('Fake agent CLI. Type a prompt.\\n> ');",
  'const rl = createInterface({ input: process.stdin });',
  "rl.on('line', (line) => {",
  "  if (line.trim() === 'exit') { process.stdout.write('bye\\n'); process.exit(3); }",
  "  if (line.trim() === 'hi') { process.stdout.write('Hello.\\n> '); return; }",
  '  let n = 0;',
  '  const timer = setInterval(() => {',
  '    process.stdout.write(`\\rthinking ${++n}`);',
  "    if (n >= 30) { clearInterval(timer); process.stdout.write('\\nDone.\\n> '); }",
  '  }, 200);',
  '});',
].join('\n');

function addFakeCli(repo: string): string {
  writeFileSync(join(repo, 'fake-cli.mjs'), FAKE_CLI);
  if (process.platform === 'win32') {
    writeFileSync(join(repo, 'claude.cmd'), '@node "%~dp0fake-cli.mjs" %*\r\n');
    return '.\\claude.cmd';
  }
  writeFileSync(join(repo, 'claude'), '#!/bin/sh\nexec node "$(dirname "$0")/fake-cli.mjs" "$@"\n');
  chmodSync(join(repo, 'claude'), 0o755);
  return './claude';
}

/** The shell SM-22 is for on this OS: Windows PowerShell on Windows, bash on Linux. */
const SHELL = process.platform === 'win32' ? 'Windows PowerShell' : 'bash';

async function newTerminal(page: Page, kind: 'Smart' | 'Plain') {
  await page.getByRole('button', { name: 'New terminal' }).first().click();
  await page.getByRole('menuitem', { name: `${kind} · ${SHELL}`, exact: true }).click();
  await expect(page.locator('.xterm').last()).toBeVisible();
}

async function type(page: Page, text: string) {
  await page.locator('.xterm').last().click();
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
}

async function setUpTelegram(page: Page, bot: ReturnType<typeof botApi>) {
  await page.keyboard.press('Control+,');
  const section = page.getByRole('region', { name: 'Telegram notifications' });
  await section.getByLabel('Bot token').fill('123:fake-token');
  await section.getByRole('button', { name: 'Save' }).first().click();
  await section.getByLabel('Sign-in password').fill('correct horse battery');
  await section.getByRole('button', { name: 'Save' }).nth(1).click();
  await section.getByRole('switch', { name: 'Telegram notifications' }).click();
  await expect(section.getByText('On · no chat signed in yet')).toBeVisible();
  bot.message('/auth correct horse battery');
  await expect(section.getByText('On · 1 chat signed in')).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
}

const turns = (bot: ReturnType<typeof botApi>) => bot.sent().filter((t) => t.startsWith('ADE · Claude Code finished its turn'));

test('SM-22: a smart terminal sends a Telegram message when an agent CLI finishes, can be switched off, and remembers the choice', async () => {
  test.setTimeout(240_000);
  const bot = await (async () => {
    const b = botApi();
    return { b, base: await b.start() };
  })();
  const repo = makeRepo();
  const command = addFakeCli(repo);
  const dir = userDataDir();
  let { app, page } = await launch(dir, { ADE_TELEGRAM_API: bot.base });
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  // Before Telegram is set up the button is there but disabled, and its tooltip says why.
  await page.keyboard.press('Control+5');
  await newTerminal(page, 'Smart');
  const unavailable = page.getByRole('button', { name: /^Telegram alerts unavailable for this terminal/ }).first();
  await expect(unavailable).toBeVisible();
  await expect(unavailable).toBeDisabled();
  await unavailable.hover();
  await expect(page.getByText('Set up Telegram in Settings to turn this on').first()).toBeVisible();

  // Once Telegram is on, the default applies: on.
  await setUpTelegram(page, bot.b);
  await page.keyboard.press('Control+5');
  const on = page.getByRole('button', { name: 'Telegram alerts on for this terminal' }).first();
  await expect(on).toHaveAttribute('aria-pressed', 'true');
  const box = await on.boundingBox();
  expect(box!.width).toBeGreaterThanOrEqual(32);
  expect(box!.height).toBeGreaterThanOrEqual(32);

  // Give the shell time to load its profile and report integration, then run the agent CLI and one turn.
  await page.waitForTimeout(2500);
  await type(page, command);
  // The terminal draws with WebGL, so the CLI is seen through its running command block.
  await expect(page.getByRole('region', { name: /Command block/ }).filter({ hasText: command }).first()).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(6000);
  expect(turns(bot.b)).toEqual([]);
  await type(page, 'fix the tests');
  await expect.poll(() => turns(bot.b).length, { timeout: 30_000 }).toBe(1);
  const message = turns(bot.b)[0]!;
  expect(message).toContain(`Terminal: Smart · `);
  expect(message).toContain('Workspace: demo-repo');
  expect(message).toMatch(/Turn took \d+ s/);
  // Never the terminal's output.
  expect(message).not.toContain('thinking');
  expect(message).not.toContain('Done.');

  // A short answer is a finished turn too: every turn the user starts reports, however short.
  await type(page, 'hi');
  await expect.poll(() => turns(bot.b).length, { timeout: 20_000 }).toBe(2);
  expect(turns(bot.b)[1]).not.toContain('Hello.');

  // Off: another turn sends nothing.
  await on.click();
  const off = page.getByRole('button', { name: 'Telegram alerts off for this terminal' }).first();
  await expect(off).toHaveAttribute('aria-pressed', 'false');
  await type(page, 'and the docs');
  await page.waitForTimeout(14_000);
  expect(turns(bot.b)).toHaveLength(2);

  // On again: leaving the CLI reports the exit with its code.
  await off.click();
  await expect(on).toHaveAttribute('aria-pressed', 'true');
  await type(page, 'exit');
  await expect.poll(() => bot.b.sent().find((t) => t.startsWith('ADE · Claude Code exited')), { timeout: 20_000 }).toMatch(/^ADE · Claude Code exited \(code 3\)/);

  // A plain terminal does not offer it.
  await newTerminal(page, 'Plain');
  await expect(page.getByRole('button', { name: /^Telegram alerts/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Close terminal' }).click();

  // The choice is saved with the terminal and comes back with it after a restart.
  await page.getByRole('button', { name: 'Telegram alerts on for this terminal' }).first().click();
  await expect(page.getByRole('button', { name: 'Telegram alerts off for this terminal' }).first()).toBeVisible();
  await page.waitForTimeout(4500);
  await app.close();

  ({ app, page } = await launch(dir, { ADE_TELEGRAM_API: bot.base }));
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  await page.keyboard.press('Control+5');
  await page.getByRole('button', { name: 'Restore terminals' }).click();
  await expect(page.getByRole('button', { name: 'Telegram alerts off for this terminal' }).first()).toHaveAttribute('aria-pressed', 'false');
  if (process.env.ADE_SHOTS) await page.screenshot({ path: `${process.env.ADE_SHOTS}/sm22-terminal-telegram.png` });
  await app.close();
  await bot.b.stop();
});

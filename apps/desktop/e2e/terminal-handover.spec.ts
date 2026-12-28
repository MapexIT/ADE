import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launch, makeRepo, openPage, stubDirectoryPicker, userDataDir } from './helpers.ts';

/**
 * A stand-in `claude` that keeps its conversation where the fake agent does: each line is answered and stored. One
 * Ctrl C is not enough to close it, as in the real CLI.
 */
const CLI = (store: string) => `
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
if (process.argv.includes('--version')) { console.log('1.0.0'); process.exit(0); }
const id = process.argv[process.argv.indexOf('--resume') + 1];
const file = ${JSON.stringify(store)} + '/' + id + '.json';
const say = (text) => { console.log(text); appendFileSync(${JSON.stringify(store)} + '/said.log', text + '\\n'); };
const read = () => JSON.parse(readFileSync(file, 'utf8'));
say('Resumed with ' + read().history.length + ' updates');
let presses = 0;
const onInterrupt = () => { if (++presses > 1) process.exit(0); say('Press again to exit'); };
process.on('SIGINT', onInterrupt);
const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
rl.on('SIGINT', onInterrupt);
rl.on('line', (line) => {
  const saved = read();
  saved.history.push({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: line } }, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Answered: ' + line } });
  saved.updatedAt = new Date().toISOString();
  writeFileSync(file, JSON.stringify(saved));
  say('stored it');
});
`;

/** A Claude Code session, continued in a terminal, where a message was asked and answered. */
async function continuedInTerminal() {
  const data = userDataDir();
  const store = join(data, 'fake-agent');
  mkdirSync(store, { recursive: true });
  const bin = mkdtempSync(join(tmpdir(), 'ade-e2e-bin-'));
  writeFileSync(join(bin, 'cli.mjs'), CLI(store));
  writeFileSync(join(bin, 'claude.cmd'), '@node "%~dp0cli.mjs" %*\r\n');
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\nexec node "$(dirname "$0")/cli.mjs" "$@"\n');
  chmodSync(join(bin, 'claude'), 0o755);
  // The terminal is drawn, not written, so the stand-in also logs what it prints.
  const said = () => (existsSync(join(store, 'said.log')) ? readFileSync(join(store, 'said.log'), 'utf8') : '');
  const { app, page } = await launch(data, { ADE_FAKE_STAND_INS: 'claude-code', PATH: `${bin}${delimiter}${process.env.PATH ?? ''}` });
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, makeRepo());
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  await page.keyboard.press('Control+n');
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: /^Claude Code/ }).click();
  await page.getByLabel('What should the agent do?').fill('say first answer');
  await page.getByRole('button', { name: 'Start session' }).click();
  const header = page.getByTestId('session-header');
  await expect(header).toContainText('Ready', { timeout: 60_000 });

  await page.getByTestId('continue-in-terminal').click();
  const toSessions = page.getByRole('button', { name: 'Continue in Sessions' }).filter({ visible: true }).first();
  // Where the session is sandboxed (Linux), ADE first says that the terminal is not.
  const ask = page.getByRole('button', { name: 'Continue', exact: true });
  await expect(ask.or(toSessions)).toBeVisible();
  if (await ask.isVisible()) await ask.click();
  await expect(toSessions).toBeVisible();
  const screen = page.locator('.xterm').filter({ visible: true }).first();
  await expect.poll(said, { timeout: 60_000 }).toContain('Resumed with');
  await screen.click();
  await page.keyboard.type('asked in the terminal');
  await page.keyboard.press('Enter');
  await expect.poll(said, { timeout: 30_000 }).toContain('stored it');
  return { app, page, header, said, screen, toSessions };
}

test('SM-23: a session continues in a smart terminal and comes back, by the button and by `ade continue`', async () => {
  test.setTimeout(240_000);
  const { app, page, header, said, screen, toSessions } = await continuedInTerminal();
  if (process.env.ADE_SHOTS) await page.screenshot({ path: join(process.env.ADE_SHOTS, 'handover-terminal.png') });

  // Still running: the button closes it and brings the conversation back to the same session.
  await toSessions.click();
  await expect(header).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Answered: asked in the terminal')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Back from the terminal, with what was said there.')).toBeVisible();
  if (process.env.ADE_SHOTS) await page.screenshot({ path: join(process.env.ADE_SHOTS, 'handover-session.png') });

  // After the CLI has closed, the command does the same.
  await openPage(page, 'Terminals');
  await expect.poll(said, { timeout: 30_000 }).toContain('Press again to exit');
  await screen.click();
  await page.keyboard.type('ade continue');
  await page.keyboard.press('Enter');
  await expect(header).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/Nothing new was said there/)).toBeVisible({ timeout: 30_000 });
  await app.close();
});

test('SM-23: one conversation never runs in a terminal and in ADE at once', async () => {
  test.setTimeout(240_000);
  const { app, page, header, said } = await continuedInTerminal();

  // Again: the terminal that has the conversation, not a second CLI on it.
  await openPage(page, 'Sessions');
  await page.getByTestId('continue-in-terminal').click();
  await expect(page.getByRole('heading', { name: 'Terminals' }).or(page.locator('.xterm').filter({ visible: true }).first()).first()).toBeVisible();
  await page.waitForTimeout(1500);
  expect(said().match(/Resumed with/g)).toHaveLength(1);

  // A message closes the CLI first, and what was said there comes back.
  await openPage(page, 'Sessions');
  await expect(header).toBeVisible();
  await page.getByRole('textbox', { name: /message/i }).first().fill('say and on');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Answered: asked in the terminal')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('and on', { exact: true }).first()).toBeVisible({ timeout: 30_000 });
  expect(said()).toContain('Press again to exit');
  await app.close();
});

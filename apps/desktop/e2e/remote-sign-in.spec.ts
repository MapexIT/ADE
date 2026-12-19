import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { launch, makeRepo, userDataDir } from './helpers.ts';

/**
 * HI-17: a remote computer that needs a password, signed in to inside ADE with no terminal. The stand-in ssh
 * (packages/remote/test/fixtures/fake-ssh.cjs, only with the fake agent) does not know the host key yet and needs a
 * password; it asks through ADE's askpass program exactly as OpenSSH does (here run by Electron as Node), then runs
 * ADE's helper on this machine. No network, no sshd, and nothing in ~/.ssh is read or written.
 */
test('HI-17: add a remote workspace that needs a password: host key, a wrong then the right password, connected', async () => {
  const repo = makeRepo();
  const remoteHome = mkdtempSync(join(tmpdir(), 'ade-e2e-ssh-home-'));
  const { app, page } = await launch(userDataDir(), {
    ADE_FAKE_SSH_ENTRY: resolve(__dirname, '../../../packages/remote/test/fixtures/fake-ssh.cjs'),
    FAKE_SSH_PASSWORD: 'correct horse',
    FAKE_SSH_HOSTKEY: 'unknown',
    FAKE_SSH_HOME: remoteHome,
  });
  await page.getByRole('button', { name: 'Done' }).click();

  await page.getByRole('button', { name: 'Switch workspace' }).click();
  await page.getByRole('menuitem', { name: 'Add remote workspace…' }).click();
  const add = page.getByRole('dialog', { name: 'Add remote workspace' });
  await add.getByLabel('Host').fill('me@devbox');
  await add.getByLabel('Repository folder on the remote computer').fill(repo);
  await add.getByRole('button', { name: 'Test connection' }).click();

  // The host key question, with the fingerprint as ssh gave it.
  const hostKey = page.getByRole('dialog', { name: 'Check the host key of me@devbox' });
  await expect(hostKey).toBeVisible({ timeout: 30_000 });
  await expect(hostKey.getByTestId('remote-sign-in-prompt')).toContainText("The authenticity of host 'devbox (127.0.0.1)' can't be established.");
  await expect(hostKey.getByTestId('remote-sign-in-fingerprint')).toHaveText('SHA256:q1Xb//Zr+t0/ADE+test/fingerprint0000000000000');
  await hostKey.getByRole('button', { name: 'Trust and connect' }).click();

  // The password, ssh's own prompt word for word; a wrong one is asked again.
  const signIn = page.getByRole('dialog', { name: 'Sign in to me@devbox' });
  await expect(signIn).toBeVisible({ timeout: 30_000 });
  await expect(signIn.getByTestId('remote-sign-in-prompt')).toHaveText("me@devbox's password:");
  const field = signIn.getByLabel('Password', { exact: true });
  await expect(field).toHaveAttribute('type', 'password');
  await expect(field).toBeFocused();
  await field.fill('wrong');
  await signIn.getByRole('button', { name: 'Show' }).click();
  await expect(field).toHaveAttribute('type', 'text');
  await signIn.getByRole('button', { name: 'Hide' }).click();
  await expect(field).toHaveAttribute('type', 'password');
  await page.screenshot({ path: join(tmpdir(), 'ade-remote-sign-in.png') });
  await signIn.getByRole('button', { name: 'Sign in' }).click();
  await expect(signIn.getByRole('alert')).toHaveText('That password was not accepted. Try again.', { timeout: 30_000 });
  await expect(field).toHaveValue('');
  await field.fill('correct horse');
  await field.press('Enter');
  await expect(signIn).toBeHidden({ timeout: 30_000 });

  const checks = add.getByRole('region', { name: 'Connection test' });
  await expect(checks).toContainText('Connected to me@devbox', { timeout: 30_000 });
  await expect(checks).toContainText('Ready to add.');
  await add.getByRole('button', { name: 'Add workspace' }).click();
  await expect(add).toBeHidden();
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('on me@devbox');
  await expect(page.getByTestId('remote-connection')).toContainText('Connected');
  await app.close();
});

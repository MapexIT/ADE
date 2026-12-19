import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HELPER_LOADER, HELPER_VERSION } from '../src/helper.ts';
import { RemoteTarget, type TransportFactory } from '../src/remote-target.ts';
import { unregisterRemote } from '../src/registry.ts';
import { bootstrapLine, HELPER_REMOTE_COMMAND, parseDestination, sshArgs } from '../src/ssh.ts';

const FAKE_SSH = fileURLToPath(new URL('./fixtures/fake-ssh.cjs', import.meta.url));

let root: string;
let target: RemoteTarget | null = null;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ade-ssh-sign-in-'));
});
afterEach(async () => {
  if (target) {
    await target.close();
    unregisterRemote(target);
  }
  target = null;
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('reproduction: a host that needs a password (HI-17, before the fix)', () => {
  it('fails with "sign-in" because every helper connection runs with BatchMode=yes', async () => {
    const destination = parseDestination('me@devbox')!;
    const transport: TransportFactory = () => ({
      command: process.execPath,
      args: [FAKE_SSH, ...sshArgs({ destination, batch: true, tty: false, command: HELPER_REMOTE_COMMAND })],
      env: { ...(process.env as Record<string, string>), FAKE_SSH_PASSWORD: 'right', FAKE_SSH_HOME: join(root, 'home') },
      firstLine: bootstrapLine(HELPER_VERSION, HELPER_LOADER),
    });
    target = new RemoteTarget({ destination: 'me@devbox', base: join(root, 'userData', 'remote-hosts'), transport });
    await expect(target.retry()).rejects.toThrow();
    expect(target.state).toMatchObject({ kind: 'failed', action: 'sign-in' });
  });
});

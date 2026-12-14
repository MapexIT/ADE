import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CredentialSetInput, mainApi, SecretPassword, SecretToken } from '@ade/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { removeTemp } from './cleanup.ts';

// A stand-in for Electron's safeStorage: reversible, and never the plain text, so the file still holds no secret.
vi.mock('electron', () => ({
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptStringAsync: async (s: string) => Buffer.from(s, 'utf8').reverse(),
    decryptStringAsync: async (b: Buffer) => ({ result: Buffer.from(b).reverse().toString('utf8'), shouldReEncrypt: false }),
  },
}));

const { CredentialStore } = await import('../src/main/credentials.ts');

let dir: string | null = null;
afterEach(() => {
  if (dir) removeTemp(dir);
  dir = null;
});

describe('Connector tokens are trimmed, the Telegram password is not', () => {
  it('drops spaces and line breaks around a token', () => {
    expect(SecretToken.parse('  ghp_abc123\r\n')).toBe('ghp_abc123');
    expect(SecretToken.parse('\t123:bot-token\n')).toBe('123:bot-token');
    // Only around it: nothing inside a token changes.
    expect(SecretToken.parse('a b')).toBe('a b');
    expect(SecretToken.safeParse(' \n ').success).toBe(false);
  });

  it('keeps a password exactly as typed', () => {
    expect(SecretPassword.parse('  correct horse battery  ')).toBe('  correct horse battery  ');
    expect(CredentialSetInput.parse({ key: 'telegram-password', secret: ' pass word \n' })).toEqual({ key: 'telegram-password', secret: ' pass word \n' });
  });

  it('trims every connector token key and refuses unknown keys', () => {
    for (const key of ['shortcut', 'github', 'telegram'] as const) expect(CredentialSetInput.parse({ key, secret: ' t0ken\n' })).toEqual({ key, secret: 't0ken' });
    expect(CredentialSetInput.safeParse({ key: 'other', secret: 'x' }).success).toBe(false);
  });

  it('never echoes the value in a validation error', () => {
    const res = mainApi['main.credentials.set'].input.safeParse({ key: 'github', secret: '   ' });
    expect(res.success).toBe(false);
    expect(res.error!.message).toContain('The token is empty.');
    const long = mainApi['main.credentials.set'].input.safeParse({ key: 'github', secret: `ghp_secretvalue${'x'.repeat(10_001)}` });
    expect(long.success).toBe(false);
    expect(long.error!.message).not.toContain('ghp_secretvalue');
  });

  it('stores a pasted token with a trailing newline trimmed (main.credentials.set path)', async () => {
    dir = mkdtempSync(join(tmpdir(), 'ade-creds-'));
    const store = new CredentialStore(dir);
    // What main does: validate with the method's schema, then store the parsed value.
    for (const input of [
      { key: 'github', secret: 'ghp_abc123\n' },
      { key: 'telegram', secret: ' 123:bot-token\r\n' },
      { key: 'telegram-password', secret: ' my pass ' },
    ]) {
      const parsed = mainApi['main.credentials.set'].input.parse(input);
      await store.set(parsed.key, parsed.secret);
    }
    expect(await store.get('github')).toBe('ghp_abc123');
    expect(await store.get('telegram')).toBe('123:bot-token');
    expect(await store.get('telegram-password')).toBe(' my pass ');
    // The file holds no plain text.
    expect(readFileSync(join(dir, 'credentials.bin.json'), 'utf8')).not.toContain('ghp_abc123');
  });
});

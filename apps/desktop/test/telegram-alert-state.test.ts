import type { TelegramStatus } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import { shouldSendAlert, telegramButtonState, telegramReady, terminalWorkspace } from '../src/renderer/src/lib/telegram-alert-state.ts';

const status = (patch: Partial<TelegramStatus> = {}): TelegramStatus => ({ tokenStored: true, passwordSet: true, enabled: true, active: true, bot: 'ade_bot', chats: 1, lastError: null, ...patch });

describe('SM-22 Telegram alert button', () => {
  it('needs a token, a password and the CO-12 switch on', () => {
    expect(telegramReady(status())).toBe(true);
    expect(telegramReady(null)).toBe(false);
    expect(telegramReady(status({ tokenStored: false }))).toBe(false);
    expect(telegramReady(status({ passwordSet: false }))).toBe(false);
    expect(telegramReady(status({ enabled: false }))).toBe(false);
    // Not connected yet or no chat signed in: still on; the notifier sends to whoever is signed in.
    expect(telegramReady(status({ active: false, chats: 0 }))).toBe(true);
  });

  it('is not offered where alerts are not (plain, zsh, fish, agent terminals) or after the terminal exited', () => {
    expect(telegramButtonState({ telegram: null }, status())).toBeNull();
    expect(telegramButtonState({ telegram: true, exited: true }, status())).toBeNull();
  });

  it('says the state in words, pressed while on', () => {
    expect(telegramButtonState({ telegram: true }, status())).toMatchObject({ disabled: false, pressed: true, label: 'Telegram alerts on for this terminal' });
    expect(telegramButtonState({ telegram: false }, status())).toMatchObject({ disabled: false, pressed: false, label: 'Telegram alerts off for this terminal' });
  });

  it('is disabled and says why while Telegram cannot send, whatever the terminal chose', () => {
    for (const s of [null, status({ tokenStored: false }), status({ passwordSet: false })]) {
      expect(telegramButtonState({ telegram: true }, s)).toMatchObject({ disabled: true, pressed: false, description: 'Set up Telegram in Settings to turn this on' });
    }
    expect(telegramButtonState({ telegram: true }, status({ enabled: false }))).toMatchObject({ disabled: true, description: 'Turn Telegram notifications on in Settings to turn this on' });
  });

  it('sends only from a terminal that is on while Telegram can send', () => {
    expect(shouldSendAlert({ telegram: true }, status())).toBe(true);
    expect(shouldSendAlert({ telegram: false }, status())).toBe(false);
    expect(shouldSendAlert({ telegram: null }, status())).toBe(false);
    expect(shouldSendAlert(undefined, status())).toBe(false);
    expect(shouldSendAlert({ telegram: true }, status({ enabled: false }))).toBe(false);
  });

  it('finds the workspace from the session, else from the folder', () => {
    const workspaces = [
      { id: 'w1', rootPath: '/repos/a' },
      { id: 'w2', rootPath: '/repos/b' },
    ];
    expect(terminalWorkspace({ sessionId: 's1', cwd: '/elsewhere' }, { s1: { workspaceId: 'w2' } }, workspaces, 'linux')).toBe('w2');
    expect(terminalWorkspace({ sessionId: null, cwd: '/repos/a/src' }, {}, workspaces, 'linux')).toBe('w1');
    expect(terminalWorkspace({ sessionId: null, cwd: '/tmp' }, {}, workspaces, 'linux')).toBeNull();
    // The one it was opened in, wherever it is now; and of two that hold the folder, the nearest.
    expect(terminalWorkspace({ sessionId: null, cwd: '/tmp', workspaceId: 'w2' }, {}, workspaces, 'linux')).toBe('w2');
    expect(terminalWorkspace({ sessionId: null, cwd: '/repos/a/inner/src' }, {}, [...workspaces, { id: 'w3', rootPath: '/repos/a/inner' }], 'linux')).toBe('w3');
  });
});

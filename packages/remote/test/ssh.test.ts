import { describe, expect, it } from 'vitest';
import { bootstrapLine, findSsh, formatDestination, HELPER_REMOTE_COMMAND, parseDestination, REMOTE_DECODER, sshArgs, terminalCommand, terminalScript } from '../src/ssh.ts';
import { parseSshConfigHosts } from '../src/ssh-config.ts';

describe('parseDestination (HI-17)', () => {
  it('reads aliases, user@host and ports', () => {
    expect(parseDestination('devbox')).toEqual({ target: 'devbox', port: null });
    expect(parseDestination(' me@devbox.example.com ')).toEqual({ target: 'me@devbox.example.com', port: null });
    expect(parseDestination('me@10.0.0.5:2222')).toEqual({ target: 'me@10.0.0.5', port: 2222 });
    expect(parseDestination('build-01:22')).toEqual({ target: 'build-01', port: 22 });
    expect(parseDestination('me@[::1]:2200')).toEqual({ target: 'me@::1', port: 2200 });
    expect(parseDestination('[fe80::1]')).toEqual({ target: 'fe80::1', port: null });
  });

  it('formats a destination so that it reads back the same', () => {
    for (const text of ['devbox', 'me@devbox', 'me@devbox:2222', 'me@[::1]:2200', '[fe80::1]:22']) expect(formatDestination(parseDestination(text)!)).toBe(text);
    expect(formatDestination(parseDestination('[fe80::1]')!)).toBe('fe80::1');
  });

  it('refuses anything ssh could read as an option or a shell could expand', () => {
    for (const bad of ['', '-oProxyCommand=touch /tmp/x', 'host -p 22', 'a b', 'me@', '@host', 'host:', 'host:0', 'host:70000', 'host:22x', 'h$(id)', 'h;ls', "h'x", 'me@-host', '-v', '[zz]:22', 'a@b@c']) {
      expect(parseDestination(bad), bad).toBeNull();
    }
  });
});

describe('sshArgs (HI-17)', () => {
  it('background connections never prompt and end the options before the destination', () => {
    const args = sshArgs({ destination: { target: 'me@devbox', port: 2222 }, batch: true, tty: false, command: 'echo hi' });
    expect(args).toEqual([
      '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3',
      '-p', '2222', '-T', '--', 'me@devbox', 'echo hi',
    ]);
  });

  it('terminals get a forced tty, no BatchMode (ssh may ask there) and no port flag for an alias', () => {
    const args = sshArgs({ destination: { target: 'devbox', port: null }, batch: false, tty: true });
    expect(args).toEqual(['-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', '-tt', '--', 'devbox']);
    expect(args).not.toContain('BatchMode=yes');
  });

  it('shares one connection per host when given a control socket (Linux), before the destination', () => {
    const args = sshArgs({ destination: { target: 'devbox', port: null }, batch: false, tty: false, command: 'exit 0', control: '/run/user/1000/ade-1/cm-%C' });
    expect(args).toEqual([
      '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3',
      '-o', 'ControlMaster=auto', '-o', 'ControlPath=/run/user/1000/ade-1/cm-%C', '-o', 'ControlPersist=10m',
      '-T', '--', 'devbox', 'exit 0',
    ]);
  });

  it('the helper command reads one line and evaluates it in sh', () => {
    expect(HELPER_REMOTE_COMMAND).toBe(`exec /bin/sh -c 'IFS= read -r l && eval "$l"'`);
    const line = bootstrapLine('abc123', "console.log('x')");
    expect(line).toContain(`exec node -e 'console.log('\\''x'\\'')' abc123`);
    expect(line).toContain('"$HOME"/.ade-remote/abc123');
    expect(line).not.toContain('\n');
    expect(() => bootstrapLine('../x y', '')).toThrow();
  });

  it('a terminal starts the login shell in the folder', () => {
    expect(terminalScript('/home/me/my project')).toBe(`exec /bin/sh -c 'cd "$1" && exec "\${SHELL:-/bin/sh}" -l' sh '/home/me/my project'`);
    const cmd = terminalCommand('/home/me/my project');
    expect(cmd.startsWith(`${REMOTE_DECODER} `)).toBe(true);
    expect(Buffer.from(cmd.slice(REMOTE_DECODER.length + 1), 'base64').toString('utf8')).toBe(terminalScript('/home/me/my project'));
  });
});

describe('parseSshConfigHosts (HI-17)', () => {
  it('lists Host names and leaves patterns, negations and other keywords out', () => {
    const text = [
      '# my hosts',
      'Host devbox',
      '  HostName 10.0.0.5',
      '  IdentityFile ~/.ssh/id_ed25519',
      'Host *.internal build-01 build-02',
      'host=gpu "quoted name" # trailing comment',
      'Host !bad *',
      'Match host x',
      'Host devbox',
      '\tHOST   tabbed',
      'Hostname not-a-host',
    ].join('\r\n');
    expect(parseSshConfigHosts(text)).toEqual(['devbox', 'build-01', 'build-02', 'gpu', 'tabbed']);
  });

  it('leaves out names the Add remote workspace dialog would refuse', () => {
    const text = ['Host "quoted name" ok-host', 'Host a;b c$d e|f g`h', 'Host me@box box:2222 [::1] bad:port', 'Host ' + 'x'.repeat(300)].join('\n');
    expect(parseSshConfigHosts(text)).toEqual(['ok-host', 'me@box', 'box:2222', '[::1]']);
    for (const name of parseSshConfigHosts(text)) expect(parseDestination(name)).not.toBeNull();
  });

  it('an empty or missing config has no hosts', () => {
    expect(parseSshConfigHosts('')).toEqual([]);
  });
});

describe('findSsh (HI-17)', () => {
  it('prefers Windows OpenSSH, then the PATH', () => {
    const win = new Set(['C:\\Windows\\System32\\OpenSSH\\ssh.exe', 'C:\\Git\\usr\\bin\\ssh.exe']);
    expect(findSsh({ SystemRoot: 'C:\\Windows', PATH: 'C:\\Git\\usr\\bin' }, 'win32', (p) => win.has(p))).toBe('C:\\Windows\\System32\\OpenSSH\\ssh.exe');
    expect(findSsh({ SystemRoot: 'D:\\Win', Path: 'C:\\Git\\usr\\bin' }, 'win32', (p) => win.has(p))).toBe('C:\\Git\\usr\\bin\\ssh.exe');
    expect(findSsh({ PATH: '/usr/local/bin:/usr/bin' }, 'linux', (p) => p === '/usr/bin/ssh')).toBe('/usr/bin/ssh');
    expect(findSsh({ PATH: '/usr/bin' }, 'linux', () => false)).toBeNull();
  });
});

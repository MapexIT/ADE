import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { APP_ERROR_LIMITS, AppErrorReport, defineApi, ErrorRelay, errorKey, errorText, isUnexpected, method, RpcError, serveApi, toErrorReport, type AppErrorEntry } from '@ade/contracts';
import { z } from 'zod';
import { ErrorLog } from '../src/main/error-log.ts';
import { catchWindowErrors, isNoise } from '../src/renderer/src/lib/report-error.ts';
import { removeTemp } from './cleanup.ts';

const dirs: string[] = [];
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'ade-errors-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  vi.useRealTimers();
  for (const d of dirs.splice(0)) removeTemp(d);
});
const at = { source: 'host', where: 'Testing' } as const;

describe('HI-20: an error as a report', () => {
  it('keeps the message, the stack and what caused it', () => {
    const r = toErrorReport(new TypeError('outer', { cause: new Error('inner') }), at);
    expect(r.message).toBe('TypeError: outer');
    expect(r.detail).toContain('app-errors.test.ts');
    expect(r.detail).toContain('Caused by: Error: inner');
    expect(AppErrorReport.safeParse(r).success).toBe(true);
  });

  it('takes anything that can be thrown, and never throws itself', () => {
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    const trap = new Proxy({}, { get: () => { throw new Error('no'); }, getPrototypeOf: () => { throw new Error('no'); } });
    const selfCaused = new Error('again');
    selfCaused.cause = selfCaused;
    for (const thrown of [undefined, null, '', 'text', 42, loop, trap, selfCaused, Object.create(null)]) {
      const r = toErrorReport(thrown, at);
      expect(r.message.length).toBeGreaterThan(0);
      expect(AppErrorReport.safeParse(r).success).toBe(true);
    }
  });

  it('removes secrets and cuts long texts', () => {
    const token = `ghp_${'a1B2'.repeat(10)}`;
    const r = toErrorReport(new Error(`refused ${token} ${'x'.repeat(20_000)}`), { ...at, extra: `token=${token}` });
    expect(JSON.stringify(r)).not.toContain(token);
    expect(r.message.length).toBeLessThanOrEqual(APP_ERROR_LIMITS.message);
    expect(r.detail!.length).toBeLessThanOrEqual(APP_ERROR_LIMITS.detail);
  });

  it('reads as plain text to paste', () => {
    const entry: AppErrorEntry = { ...toErrorReport('It broke', at), id: 'a', times: 3, firstAt: 'T1', lastAt: 'T2', seen: false };
    expect(errorText(entry, { version: '1.2.3', platform: 'win32' })).toBe('Error: It broke\nWhere: Testing (Host process)\nHappened: 3 times, first T1, last T2\nADE: 1.2.3 on win32');
  });

  it('tells a mistake in ADE from a sentence written for the user', () => {
    expect(isUnexpected(new TypeError('x is undefined'))).toBe(true);
    expect(isUnexpected(new TypeError('fetch failed'))).toBe(false);
    expect(isUnexpected(new Error('The branch is taken.'))).toBe(false);
    expect(isUnexpected(new RpcError('not_found', 'Gone'))).toBe(false);
  });
});

describe('HI-20: the log', () => {
  const make = (file = join(temp(), 'errors.json')) => {
    const onChange = vi.fn();
    return { log: new ErrorLog({ file, onChange }), onChange, file };
  };

  it('counts the same problem once, puts the latest first, and makes it new again', () => {
    const { log } = make();
    const same = toErrorReport('Item 12 failed', at);
    log.add(same);
    log.add(toErrorReport('Other', at));
    log.markSeen();
    log.add({ ...same, message: 'Item 99 failed', times: 4 });
    expect(log.list().map((e) => [e.message, e.times, e.seen])).toEqual([['Item 99 failed', 5, false], ['Other', 1, true]]);
    expect(errorKey(log.list()[0]!)).toBe(errorKey(same));
  });

  it('survives a restart, keeps at most its limit, and can be cleared', () => {
    const { log, file } = make();
    for (let i = 0; i < APP_ERROR_LIMITS.entries + 5; i++) log.add(toErrorReport(`Problem ${String.fromCharCode(97 + (i % 26))}${'!'.repeat(i)}`, at));
    log.flush();
    const again = make(file).log;
    expect(again.list()).toHaveLength(APP_ERROR_LIMITS.entries);
    again.clear();
    again.flush();
    expect(make(file).log.list()).toEqual([]);
  });

  it('starts empty from a broken file, refuses a malformed report, and shrugs off a folder it cannot write', () => {
    const dir = temp();
    writeFileSync(join(dir, 'errors.json'), '{ not json');
    const { log } = make(join(dir, 'errors.json'));
    expect(log.list()).toEqual([]);
    log.add({ source: 'nowhere' });
    log.add(null);
    expect(log.list()).toEqual([]);
    writeFileSync(join(dir, 'file'), '');
    const stuck = make(join(dir, 'file', 'errors.json'));
    stuck.log.add(toErrorReport('kept in memory', at));
    expect(() => stuck.log.flush()).not.toThrow();
    expect(stuck.onChange).toHaveBeenCalledWith([expect.objectContaining({ message: 'kept in memory' })]);
  });

  it('writes nothing when nothing changed, so a second ADE does not undo the first', () => {
    const { log, file } = make();
    const second = make(file).log;
    log.add(toErrorReport('first', at));
    log.flush();
    second.flush();
    expect(readFileSync(file, 'utf8')).toContain('first');
  });
});

describe('HI-20: catching', () => {
  it('sends a repeated problem at once, then once a second with how often it happened', () => {
    vi.useFakeTimers();
    const sent: AppErrorReport[] = [];
    const relay = new ErrorRelay((r) => sent.push(r));
    for (let i = 0; i < 500; i++) relay.push(toErrorReport('storm', at));
    expect(sent.map((r) => r.times)).toEqual([1]);
    vi.advanceTimersByTime(1000);
    expect(sent.map((r) => r.times)).toEqual([1, 499]);
    vi.advanceTimersByTime(5000);
    expect(sent).toHaveLength(2);
  });

  it('a handler that throws still answers, and its stack is seen by onError', async () => {
    const api = defineApi({ boom: method(z.object({}), z.object({})) });
    const seen: [unknown, string][] = [];
    const answers: unknown[] = [];
    let receive: (m: unknown) => void = () => undefined;
    serveApi(api, { boom: () => { throw new TypeError('oops'); } }, { postMessage: (m) => answers.push(m), onMessage: (h) => ((receive = h), () => undefined) }, (err, name) => seen.push([err, name]));
    receive({ kind: 'req', id: 1, method: 'boom', params: {} });
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    expect(answers[0]).toMatchObject({ ok: false, error: { code: 'handler_failed', message: 'oops' } });
    expect(seen).toEqual([[expect.any(TypeError), 'boom']]);
  });

  it('a process with the guard goes on after an exception and a rejection, and ends when it has not started', () => {
    const dir = temp();
    const url = (p: string) => JSON.stringify(pathToFileURL(resolve(__dirname, p)).href);
    const run = (body: string) => {
      const file = join(dir, `run-${Math.random().toString(36).slice(2)}.mts`);
      writeFileSync(file, `import { guardProcess } from ${url('../src/main/process-guard.ts')};\n${body}`);
      return spawnSync(process.execPath, ['--experimental-transform-types', '--no-warnings', file], { encoding: 'utf8', windowsHide: true });
    };
    const on = run(`const got = []; guardProcess({ source: 'host', report: (r) => got.push(r.message) });
      setTimeout(() => { throw new TypeError('one'); }, 1); setTimeout(() => void Promise.reject('two'), 5);
      setTimeout(() => { console.log(JSON.stringify(got)); }, 50);`);
    expect(on.status).toBe(0);
    expect(JSON.parse(on.stdout.trim().split('\n').at(-1)!)).toEqual(['TypeError: one', 'two']);
    expect(run(`guardProcess({ source: 'host', report: () => undefined, starting: () => process.exit(3) }); throw new Error('at start');`).status).toBe(3);
    // Reporting that fails itself must not bring the process down or loop.
    expect(run(`guardProcess({ source: 'host', report: () => { throw new Error('again'); } }); setTimeout(() => { throw new Error('x'); }, 1); setTimeout(() => {}, 30);`).status).toBe(0);
  }, 60_000);

  it('the window reports errors nothing caught, and leaves out cancelled work', async () => {
    const main = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('window', { ade: { main } });
    try {
      const on = new Map<string, (e: unknown) => void>();
      catchWindowErrors({ addEventListener: ((type: string, l: (e: unknown) => void) => on.set(type, l)) as Window['addEventListener'] });
      on.get('error')!({ error: new Error('in a handler'), message: 'x' });
      on.get('error')!({ error: null, message: 'ResizeObserver loop completed with undelivered notifications.' });
      on.get('unhandledrejection')!({ reason: new RpcError('not_found', 'Gone') });
      on.get('unhandledrejection')!({ reason: new RpcError('disconnected', 'reconnected') });
      expect(main.mock.calls.map((c: unknown[]) => [c[0], (c[1] as AppErrorReport).message, (c[1] as AppErrorReport).quiet])).toEqual([
        ['main.errors.report', 'in a handler', false],
        ['main.errors.report', 'RpcError: Gone', true],
      ]);
      expect(isNoise({ name: 'Canceled', message: 'Canceled' })).toBe(true);
      expect(isNoise(new Error('AbstractContextKeyService has been disposed\n\nError: AbstractContextKeyService has been disposed'))).toBe(true);
      expect(isNoise(undefined)).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

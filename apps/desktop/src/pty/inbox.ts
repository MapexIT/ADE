import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, watch } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * SM-23: requests of the `ade` command. It writes `<terminal id>.<n>.ask` into this folder, because output printed
 * from inside an agent's CLI never reaches the terminal. Every file is read once and removed. Returns the folder and
 * a stop function.
 */
export function openInbox(onRequest: (terminalId: string, request: string) => void, dir = mkdtempSync(join(tmpdir(), 'ade-inbox-'))): { dir: string; stop(): void } {
  mkdirSync(dir, { recursive: true });
  const look = () => {
    let names: string[] = [];
    try {
      names = readdirSync(dir).filter((n) => n.endsWith('.ask'));
    } catch {
      return; // removed by a clean-up of the temporary folder: `ade` says it cannot reach ADE
    }
    for (const name of names) {
      try {
        const request = readFileSync(join(dir, name), 'utf8').slice(0, 200).trim();
        rmSync(join(dir, name), { force: true });
        onRequest(name.split('.')[0]!, request);
      } catch {
        // Still being written or already taken: the next look has it.
      }
    }
  };
  let watcher: ReturnType<typeof watch> | null = null;
  try {
    watcher = watch(dir, look);
    watcher.on('error', () => undefined);
  } catch {
    // No file watching here (a full inotify table): the timer alone finds requests.
  }
  const timer = setInterval(look, 2000);
  timer.unref();
  return {
    dir,
    stop: () => {
      watcher?.close();
      clearInterval(timer);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

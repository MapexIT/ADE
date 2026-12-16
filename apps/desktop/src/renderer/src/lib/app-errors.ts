import { errorText, type AppErrorEntry } from '@ade/contracts';
import { create } from 'zustand';
import { main, onMain } from './bridge.ts';
import { copyText } from './clipboard.ts';
import { useStore } from './store.ts';

/** HI-20: the errors ADE caught in itself, as the main process keeps them. */
export const useAppErrors = create<{ entries: AppErrorEntry[]; open: boolean }>(() => ({ entries: [], open: false }));

/** How long one problem stays quiet after its notice, however often it happens. */
export const NOTICE_EVERY_MS = 5 * 60_000;

/** The problems to announce now: not looked at yet, not shown by a message of their own, not announced lately. Pure. */
export function toAnnounce(entries: readonly AppErrorEntry[], announced: ReadonlyMap<string, number>, now: number): AppErrorEntry[] {
  return entries.filter((e) => !e.seen && !e.quiet && now - (announced.get(e.id) ?? -Infinity) >= NOTICE_EVERY_MS);
}

/** Problems the top bar shows: the ones with a notice of their own, and how many of them are new. Pure. */
export function errorCounts(entries: readonly AppErrorEntry[]): { shown: number; unseen: number } {
  const loud = entries.filter((e) => !e.quiet);
  return { shown: loud.length, unseen: loud.filter((e) => !e.seen).length };
}

export function openAppErrors(): void {
  useAppErrors.setState({ open: true });
}

export function closeAppErrors(): void {
  useAppErrors.setState({ open: false });
  void main('main.errors.seen', {}).catch(() => undefined);
}

export function clearAppErrors(): void {
  void main('main.errors.clear', {}).catch((err: Error) => useStore.getState().toast(err.message, 'danger'));
}

let app: { version: string; platform: string } | null = null;
const appInfo = async () => (app ??= await main('main.info', {}).catch(() => null));

/** Copies problems as text: what happened, where, when, the ADE version and the stack. */
export async function copyErrors(entries: readonly AppErrorEntry[]): Promise<void> {
  const info = await appInfo();
  await copyText(entries.map((e) => errorText(e, info)).join('\n\n----\n\n'), entries.length === 1 ? 'Error details copied.' : `${entries.length} errors copied.`);
}

/** Follows the list, and says each new problem once in a toast that opens it. */
export function followAppErrors(): () => void {
  const announced = new Map<string, number>();
  const take = (entries: AppErrorEntry[]) => {
    useAppErrors.setState({ entries });
    if (useAppErrors.getState().open) return;
    const news = toAnnounce(entries, announced, Date.now());
    for (const e of news) announced.set(e.id, Date.now());
    const first = news[0];
    if (!first) return;
    const text = news.length === 1 ? `ADE caught an error and kept going: ${first.message.split('\n')[0]!.slice(0, 160)}` : `ADE caught ${news.length} errors and kept going.`;
    useStore.getState().toast(text, 'danger', { label: 'Details', run: openAppErrors });
  };
  void main('main.errors.list', {}).then(take).catch(() => undefined);
  return onMain('errors.changed', take);
}

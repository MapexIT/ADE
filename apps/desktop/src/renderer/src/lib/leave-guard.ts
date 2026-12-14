import type { UnsavedLeave } from '@ade/contracts';
import { main, onMain } from './bridge.ts';
import { useStore } from './store.ts';
import { canSaveAll, listUnsaved, onUnsavedChange, saveAll, unsavedLabel, unsavedSummary, type UnsavedItem } from './unsaved.ts';

/**
 * PL-05: closing the window or quitting ADE drops the editor's unsaved text and an unsaved plan. Main keeps the list of
 * names (sent on every change) and, while it is not empty, holds a close or quit and asks the window; the window asks
 * the user in an ADE dialog and answers `main.unsaved.leave` after Save all or Discard. Closing to the tray (sessions
 * keep running) keeps the window and its state, so main does not ask then.
 */
export function startLeaveGuard(): () => void {
  let sent = '[]';
  const sync = (items: UnsavedItem[]) => {
    const names = items.slice(0, 50).map((i) => unsavedLabel(i).slice(0, 300));
    const key = JSON.stringify(names);
    if (key === sent) return;
    sent = key;
    void main('main.unsaved.set', { items: names }).catch(() => undefined);
  };
  const offs = [onUnsavedChange(sync), onMain('unsaved.confirm', ({ action }) => askBeforeLeaving(action))];
  sync(listUnsaved());
  return () => offs.forEach((off) => off());
}

/** The dialog for a held close or quit: Save all (when every item can be saved), Discard, Cancel. */
export function askBeforeLeaving(action: UnsavedLeave): void {
  const items = listUnsaved();
  const leave = () => void main('main.unsaved.leave', { action }).catch(() => undefined);
  if (!items.length) return leave();
  useStore.getState().ask({
    title: 'Discard unsaved changes?',
    body: `${unsavedSummary(items)} ${action === 'quit' ? 'Quitting ADE' : 'Closing ADE'} loses them.`,
    confirmLabel: 'Discard',
    danger: true,
    cancelLabel: 'Cancel',
    onConfirm: leave,
    ...(canSaveAll(items)
      ? {
          alternative: {
            label: 'Save all',
            onSelect: async () => {
              // A save that fails says why (a conflict, a plan with problems) and ADE stays open.
              if (await saveAll(items)) leave();
            },
          },
        }
      : {}),
  });
}

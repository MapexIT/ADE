import { create } from 'zustand';

/** WA-01: timeline items with something open on them (a command's dialog); the timeline keeps them out of folds. */
export const useOpenSteps = create<{ keys: ReadonlySet<string>; hold(key: string, on: boolean): void }>((set) => ({
  keys: new Set(),
  hold(key, on) {
    set((s) => {
      const keys = new Set(s.keys);
      if (on) keys.add(key);
      else keys.delete(key);
      return { keys };
    });
  },
}));

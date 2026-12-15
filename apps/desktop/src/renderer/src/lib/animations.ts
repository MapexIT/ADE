import { create } from 'zustand';

const KEY = 'ade.animations';

function read(): boolean {
  try {
    return localStorage.getItem(KEY) !== 'off';
  } catch {
    return true;
  }
}

/** PL-17: the lasting animations, all of them at once: one choice, on this computer, for every page. On by default. */
export const useAnimations = create<{ on: boolean; set: (on: boolean) => void }>((set) => ({
  on: read(),
  set: (on) => {
    try {
      localStorage.setItem(KEY, on ? 'on' : 'off');
    } catch {
      // Without storage the choice lasts until ADE closes.
    }
    set({ on });
  },
}));

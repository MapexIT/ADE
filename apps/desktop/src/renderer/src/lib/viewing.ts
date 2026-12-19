import { useEffect, type RefObject } from 'react';
import { host } from './bridge.ts';
import { viewingIds, type ViewEntry } from './viewing-ids.ts';

// Every mounted session view, keyed by an object of its own so StrictMode's second mount is a fresh entry.
const views = new Map<object, ViewEntry>();
let sent = '';
let timer: ReturnType<typeof setTimeout> | null = null;

const windowSeen = () => document.visibilityState === 'visible' && document.hasFocus();

/** Tells the host which sessions are on screen, so a turn finishing there makes no notice. */
function report() {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    const ids = viewingIds(views.values(), windowSeen());
    const key = ids.join('\n');
    if (key === sent) return;
    sent = key;
    void host.call('sessions.viewing', { sessionIds: ids }).catch(() => {
      sent = '';
    });
  }, 50);
}

let listening = false;
function listen() {
  if (listening) return;
  listening = true;
  window.addEventListener('focus', report);
  window.addEventListener('blur', report);
  document.addEventListener('visibilitychange', report);
}

/** Marks the element as showing `sessionId` while any of it is on screen. */
export function useViewing(sessionId: string, ref: RefObject<Element | null>) {
  useEffect(() => {
    const el = ref.current;
    if (!el || !sessionId) return;
    listen();
    const key = {};
    views.set(key, { sessionId, onScreen: false });
    const observer = new IntersectionObserver((entries) => {
      const last = entries[entries.length - 1];
      views.set(key, { sessionId, onScreen: !!last?.isIntersecting });
      report();
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      views.delete(key);
      report();
    };
  }, [sessionId, ref]);
}

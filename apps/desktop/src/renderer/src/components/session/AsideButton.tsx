import { MessageCircleQuestion } from 'lucide-react';
import { Button } from '@ade/ui';
import type { Session } from '@ade/contracts';
import { useEffect } from 'react';
import { useAsideStore } from '../../lib/aside.ts';
import { useIsCurrentTab } from '../../lib/panel-session.ts';
import { shortcut } from '../../lib/shortcuts.ts';
import { Tooltip } from '../Tooltip.tsx';

/** True for Ctrl Shift A (Cmd Shift A on macOS later), outside a terminal and outside Monaco. */
export function isAsideChord(e: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'key'> & { target?: EventTarget | null }): boolean {
  if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.altKey || e.key.toLowerCase() !== 'a') return false;
  // A terminal keeps the key for its shell, and Monaco uses it on Linux (toggle block comment).
  const el = e.target instanceof Element ? e.target : null;
  return !el?.closest('.xterm, .monaco-editor');
}

/**
 * SR-12: Ask aside, beside Send. It and Ctrl Shift A share one registry entry (`session.aside`); both open the ask box
 * under the composer. Nothing is sent to the session from here.
 */
export function AsideButton({ session }: { session: Session }) {
  const openBox = useAsideStore((s) => s.openBox);
  const open = useAsideStore((s) => s.box?.sessionId === session.id);
  const keys = shortcut('session.aside');
  // PL-14: with several session tabs, the key asks in the current one.
  const currentTab = useIsCurrentTab();
  useEffect(() => {
    if (!currentTab) return;
    const onKey = (e: KeyboardEvent) => {
      if (!isAsideChord(e)) return;
      e.preventDefault();
      useAsideStore.getState().openBox(session.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [session.id, currentTab]);
  return (
    <Tooltip label="Ask aside" description="The agent keeps working and does not see this." shortcut={keys.label}><Button
      size="dense"
      variant="ghost"
      aria-expanded={open}
      aria-controls={`aside-box-${session.id}`}
      aria-keyshortcuts={keys.aria}
      onClick={() => openBox(session.id)}
      icon={<MessageCircleQuestion className="size-4" aria-hidden="true" />}
      data-testid="ask-aside"
    >
      Ask aside
    </Button></Tooltip>
  );
}

import { TERMINAL_NAME_MAX } from '@ade/contracts';

/** TM-01: what a terminal is called on screen: the name the user gave it, else the name ADE gives it. */
export function terminalLabel(t: { name?: string | null; title: string }): string {
  return t.name ?? t.title;
}

/** TM-01: a typed name as it is saved: one line, spaces collapsed, trimmed, at most 60 characters. Empty is null. */
export function normaliseTerminalName(typed: string): string | null {
  return typed.replace(/\s+/g, ' ').trim().slice(0, TERMINAL_NAME_MAX).trim() || null;
}

/** TM-01: what the name field starts with: the name shown now, cut to what the field takes. */
export function editableTerminalName(t: { name?: string | null; title: string }): string {
  return terminalLabel(t).slice(0, TERMINAL_NAME_MAX);
}

/**
 * TM-01: the name to save for what was typed, or `undefined` when nothing changes: the same name again, or ADE's own
 * name left as it was in a terminal the user never named (saving it would stop it following ADE's name).
 */
export function renameChange(
  t: { name?: string | null; title: string },
  typed: string,
): { name: string | null } | undefined {
  const name = normaliseTerminalName(typed);
  const current = t.name ?? null;
  if (name === current) return undefined;
  if (current === null && name === editableTerminalName(t)) return undefined;
  return { name };
}

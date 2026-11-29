import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PAGES } from '../src/renderer/src/lib/pages.ts';
import { shortcut, shortcutGroups, SHORTCUTS } from '../src/renderer/src/lib/shortcuts.ts';

const RENDERER = join(__dirname, '../src/renderer/src');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}
const read = (file: string) => readFileSync(join(RENDERER, file), 'utf8');

describe('keyboard shortcuts (every shortcut has a visible control)', () => {
  it('has unique ids, and every entry names its action and visible control', () => {
    expect(new Set(SHORTCUTS.map((s) => s.id)).size).toBe(SHORTCUTS.length);
    for (const s of SHORTCUTS) {
      expect(s.keys.length, s.id).toBeGreaterThan(0);
      expect(s.action.trim(), s.id).not.toBe('');
      expect(s.control.trim(), s.id).not.toBe('');
    }
  });

  it("declares each shortcut's control in the file it names, reading its keys from the registry", () => {
    for (const s of SHORTCUTS) {
      const src = read(s.file);
      const declared = src.includes(`shortcut('${s.id}')`) || (s.id.startsWith('nav.') && src.includes('shortcut(`nav.${'));
      expect(declared, `${s.file} renders the control for ${s.id}`).toBe(true);
    }
  });

  it('never hard-codes aria-keyshortcuts in a component', () => {
    const literal = sources(RENDERER).filter((f) => /aria-keyshortcuts="/.test(readFileSync(f, 'utf8')));
    expect(literal.map((f) => relative(RENDERER, f).split(sep).join('/'))).toEqual([]);
  });

  it('gives every page a shortcut, never reuses a global chord and lists every entry in help', () => {
    for (const p of PAGES) expect(shortcut(`nav.${p.tab}`).label).toMatch(/^Ctrl /);
    expect(shortcutGroups().flatMap((g) => g.items.map((s) => s.id))).toHaveLength(SHORTCUTS.length);
    const anywhere = SHORTCUTS.filter((s) => s.scope === 'Anywhere').flatMap((s) => s.keys);
    expect(new Set(anywhere).size).toBe(anywhere.length);
  });

  it('keeps the table in docs/UI.md in step with the registry', () => {
    const doc = readFileSync(join(__dirname, '../../../docs/UI.md'), 'utf8');
    for (const s of SHORTCUTS) {
      const row = `| ${shortcut(s.id).label} | ${s.action} | ${s.scope} | ${s.control} | \`${s.file}\` |`;
      expect(doc, s.id).toContain(row);
    }
    const rows = doc.split('## Keyboard shortcuts')[1]?.split('\n').filter((l) => /^\| .*`components\/|^\| .*`App/.test(l)) ?? [];
    expect(rows).toHaveLength(SHORTCUTS.length);
  });

  it('turns keys into aria-keyshortcuts values', () => {
    expect(shortcut('catch-up.open').aria).toBe('Control+Shift+J');
    expect(shortcut('app.settings').aria).toBe('Control+,');
    expect(shortcut('session.cancel').aria).toBe('Escape');
    expect(shortcut('catch-up.move').aria).toBe('J K');
    expect(shortcut('catch-up.move').label).toBe('J / K');
    expect(() => shortcut('nope')).toThrow();
  });

  it('lists every global key the app handles', () => {
    // App.tsx's window handler: F1, and Ctrl with these letters (digits are the pages).
    const app = read('App.tsx');
    for (const key of ['k', 'n', 'i', ',', 'o']) expect(app).toContain(`key === '${key}'`);
    const ctrl = SHORTCUTS.filter((s) => s.scope === 'Anywhere').flatMap((s) => s.keys);
    for (const chord of ['Ctrl K', 'Ctrl N', 'Ctrl I', 'Ctrl ,', 'Ctrl O', 'F1', 'Ctrl Shift J', 'Ctrl Shift S']) expect(ctrl).toContain(chord);
  });
});

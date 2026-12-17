import { describe, expect, it, vi } from 'vitest';
import { editorKeyAction, editorText, readFailure, splitBom } from '../src/renderer/src/lib/editor-keys.ts';

vi.mock('../src/renderer/src/lib/bridge.ts', () => ({ host: { call: vi.fn(), on: vi.fn(() => () => undefined) }, pty: { call: vi.fn() } }));
const { useStore } = await import('../src/renderer/src/lib/store.ts');

const key = (k: string, mods: { shift?: boolean; alt?: boolean; meta?: boolean } = {}) => ({ key: k, ctrlKey: !mods.meta, metaKey: !!mods.meta, shiftKey: !!mods.shift, altKey: !!mods.alt });
const shown = { visible: true, dialogOpen: false };

describe('ED-01 editor keys', () => {
  it('Ctrl S saves and Ctrl P goes to a file while the editor is shown', () => {
    expect(editorKeyAction(key('s'), shown)).toBe('save');
    expect(editorKeyAction(key('S'), shown)).toBe('save');
    expect(editorKeyAction(key('p'), shown)).toBe('goto');
    expect(editorKeyAction(key('p', { meta: true }), shown)).toBe('goto');
  });

  it('leaves page shortcuts and other pages alone', () => {
    // Ctrl Shift P is the Plan page and Ctrl Shift S the Scorecard: before the fix Ctrl Shift P opened Go to file.
    expect(editorKeyAction(key('P', { shift: true }), shown)).toBeNull();
    expect(editorKeyAction(key('S', { shift: true }), shown)).toBeNull();
    // The Sessions page stays mounted under other pages: Ctrl S on the Plan page must not save the editor's file.
    expect(editorKeyAction(key('s'), { visible: false, dialogOpen: false })).toBeNull();
    expect(editorKeyAction(key('p'), { visible: true, dialogOpen: true })).toBeNull();
    expect(editorKeyAction(key('s', { alt: true }), shown)).toBeNull();
    expect(editorKeyAction({ key: 's', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false }, shown)).toBeNull();
  });

  it('asks before another file replaces unsaved changes', () => {
    useStore.setState({ editor: { path: '/w/a.ts', sessionId: null }, editorDirty: true, confirm: null, tab: 'sessions' });
    useStore.getState().openEditor('/w/b.ts', null);
    expect(useStore.getState().editor?.path).toBe('/w/a.ts');
    const confirm = useStore.getState().confirm;
    expect(confirm?.title).toBe('Discard unsaved changes?');
    expect(confirm?.body).toContain('a.ts');
    void confirm?.onConfirm();
    expect(useStore.getState().editor?.path).toBe('/w/b.ts');
    // The same file (a problem row with a line) keeps the edits and needs no question.
    useStore.setState({ editor: { path: '/w/b.ts', sessionId: null }, editorDirty: true, confirm: null });
    useStore.getState().openEditor('/w/b.ts', null, 12);
    expect(useStore.getState().confirm).toBeNull();
    expect(useStore.getState().editor?.line).toBe(12);
    // Nothing unsaved: it simply opens.
    useStore.setState({ editorDirty: false });
    useStore.getState().openEditor('/w/c.ts', null);
    expect(useStore.getState().editor?.path).toBe('/w/c.ts');
  });

  it('saves a file with a byte order mark with the mark kept', () => {
    // Monaco's getValue() drops the BOM unless asked to keep it; the editor used to save BOM files without it.
    const seen: unknown[] = [];
    const ed = { getValue: (o?: { preserveBOM: boolean; lineEnding: string }) => (seen.push(o), o?.preserveBOM ? '\uFEFFa\r\n' : 'a\r\n') };
    expect(editorText(ed)).toBe('\uFEFFa\r\n');
    expect(splitBom('\uFEFFa\r\n')).toEqual({ bom: '\uFEFF', text: 'a\r\n' });
    expect(splitBom('a')).toEqual({ bom: '', text: 'a' });
    expect(seen).toEqual([{ preserveBOM: true, lineEnding: '' }]);
  });

  it('says why a file cannot open instead of "does not exist yet"', () => {
    expect(readFailure(new Error("ENOENT: no such file or directory, stat 'C:\\w\\a.ts'"))).toBeNull();
    expect(readFailure(new Error('The file is too large to open in ADE.'))).toBe('The file is too large to open in ADE.');
    expect(readFailure(new Error("EISDIR: illegal operation on a directory, read"))).toBe('This is a folder, not a file.');
    expect(readFailure(new Error('That path is outside every workspace and worktree.'))).toMatch(/outside every workspace/);
  });
});

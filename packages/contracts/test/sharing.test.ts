import { describe, expect, it } from 'vitest';
import { EXPORT_MAX_BYTES, SkillFilePath, exportItemName, parseExport, serialiseExport, type ExportItem } from '../src/sharing.ts';

const items: ExportItem[] = [
  { kind: 'workflow', name: 'Review', file: 'review.yaml', definition: { name: 'Review', nodes: [] } },
  { kind: 'runConfig', name: 'Tests', command: ['pnpm', 'test'], cwd: 'apps/web' },
  { kind: 'command', name: 'Lint', command: 'pnpm lint' },
  { kind: 'lesson', text: 'Use pnpm, not npm.', route: 'first-prompt', pattern: 'npm *', enabled: true },
  { kind: 'rule', decision: 'allow', toolKind: 'read', pattern: '*' },
  { kind: 'promptBox', title: 'Context', text: 'We use React.', w: 320, h: 200 },
];

const envelope = (over: Record<string, unknown>) => JSON.stringify({ format: 'ade-export', version: 1, exportedAt: '2026-11-30T10:00:00.000Z', items: [], ...over });

describe('export envelope (HI-15)', () => {
  it('round-trips every kind through the file text', () => {
    const text = serialiseExport(items, new Date('2026-11-30T10:00:00.000Z'));
    expect(text.endsWith('}\n')).toBe(true);
    expect(text).not.toContain('\r');
    expect(text).toContain('\n  "format": "ade-export"');
    const parsed = parseExport(text);
    expect(parsed).toEqual({ ok: true, envelope: { format: 'ade-export', version: 1, exportedAt: '2026-11-30T10:00:00.000Z', items } });
  });

  it('accepts a byte order mark', () => {
    expect(parseExport(`\uFEFF${envelope({})}`).ok).toBe(true);
  });

  it.each([
    ['not json', '{ nope', 'This file is not valid JSON.'],
    ['another JSON file', JSON.stringify({ name: 'package', version: '1.0.0' }), 'This file is not an ADE export.'],
    ['an array', '[]', 'This file is not an ADE export.'],
    ['a newer version', envelope({ version: 2 }), 'Version 2 is newer than this ADE supports. Update ADE and try again.'],
    ['no version', envelope({ version: 'one' }), 'This ADE export has no valid version.'],
    ['an unknown kind', envelope({ items: [{ kind: 'session' }] }), 'Item 1 has an unknown kind "session".'],
    ['an extra field', envelope({ items: [{ kind: 'command', name: 'a', command: 'b', token: 'x' }] }), 'Item 1 (saved commands) is not valid'],
    ['an absolute folder', envelope({ items: [{ kind: 'runConfig', name: 'a', command: ['b'], cwd: '/home/someone' }] }), 'must be relative to the workspace'],
    ['a Windows folder', envelope({ items: [{ kind: 'runConfig', name: 'a', command: ['b'], cwd: 'C:/Users/x' }] }), 'must be relative to the workspace'],
    ['a folder outside', envelope({ items: [{ kind: 'runConfig', name: 'a', command: ['b'], cwd: 'a/../../x' }] }), 'must stay inside the workspace'],
    ['a bad workflow file', envelope({ items: [{ kind: 'workflow', name: 'a', file: '../x.yaml', definition: {} }] }), 'must be a .yaml file name'],
    ['an extra top-level field', envelope({ secrets: {} }), 'This ADE export is damaged'],
  ])('refuses %s with a readable error', (_what, text, error) => {
    const parsed = parseExport(text);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error).toContain(error);
  });

  it('refuses files over the size cap', () => {
    const parsed = parseExport(envelope({ items: [{ kind: 'promptBox', title: 'x'.repeat(EXPORT_MAX_BYTES), text: '', w: 200, h: 100 }] }));
    expect(parsed).toEqual({ ok: false, error: 'This file is larger than 5 MB.' });
  });

  it('names items for the preview', () => {
    expect(items.map(exportItemName)).toEqual(['Review', 'Tests', 'Lint', 'Use pnpm, not npm.', 'Allow read: *', 'Context']);
    expect(exportItemName({ kind: 'promptBox', title: ' ', text: 'First line\nsecond', w: 200, h: 100 })).toBe('First line');
  });
});

describe('skill file paths (HI-15)', () => {
  it.each(['templates/notes.md', 'a/b/c.txt', '..notes', 'x.y/z'])('accepts %s', (p) => {
    expect(SkillFilePath.safeParse(p).success).toBe(true);
  });

  it.each([
    'x/Q:/escaped.txt',
    'Q:/escaped.txt',
    'Q:escaped.txt',
    'notes.md:stream',
    '/etc/passwd',
    '\\\\server\\share\\x',
    'a\\b.txt',
    'a/../../x',
    './x',
    'a//b',
    'SKILL.md',
    'x/.ade-managed',
  ])('refuses %s', (p) => {
    expect(SkillFilePath.safeParse(p).success).toBe(false);
  });
});

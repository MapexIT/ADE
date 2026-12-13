import { loader } from '@monaco-editor/react';
import { palette } from '@ade/ui';
import * as monaco from 'monaco-editor';
import editorWorker from 'monaco-editor/editor/editor.worker?worker';

// Monaco is bundled locally: no CDN, no remote content (rule 9).
self.MonacoEnvironment = { getWorker: () => new editorWorker() };
loader.config({ monaco });

/** A palette colour as Monaco token rules want it: hex without the `#`. */
const hex = (colour: string) => colour.replace('#', '');

/**
 * Syntax in three colours: whites and greys for text and punctuation, violet tones for keywords, types and
 * literals; font style tells comments and keys apart. Every scope vs-dark colours is listed, so none of its blue,
 * orange, green or teal shows through the inherited rules.
 */
const tokens = (style: { foreground: string; fontStyle?: string }, ...scopes: string[]) => scopes.map((token) => ({ token, foreground: hex(style.foreground), ...(style.fontStyle ? { fontStyle: style.fontStyle } : {}) }));
const TOKEN_RULES: monaco.editor.ITokenThemeRule[] = [
  ...tokens({ foreground: palette.ink }, '', 'identifier', 'variable', 'variable.parameter'),
  ...tokens({ foreground: palette.ink, fontStyle: 'italic' }, 'emphasis'),
  ...tokens({ foreground: palette.ink, fontStyle: 'bold' }, 'strong'),
  ...tokens({ foreground: palette.white, fontStyle: 'underline' }, 'invalid'),
  ...tokens({ foreground: palette.inkFaint, fontStyle: 'italic' }, 'comment', 'comment.doc'),
  ...tokens({ foreground: palette.inkMuted }, 'delimiter', 'delimiter.html', 'delimiter.xml', 'operator', 'operator.scss', 'operator.sql', 'operator.swift', 'meta.scss', 'meta.tag'),
  ...tokens({ foreground: palette.accentSoft, fontStyle: 'bold' }, 'keyword', 'keyword.flow', 'keyword.json', 'keyword.flow.scss', 'predefined.sql', 'storage'),
  ...tokens({ foreground: palette.accentSoft }, 'variable.predefined', 'annotation', 'metatag', 'metatag.content.html', 'metatag.html', 'metatag.xml', 'metatag.php'),
  ...tokens({ foreground: palette.accent }, 'type', 'type.identifier', 'tag', 'tag.id.pug', 'tag.class.pug', 'namespace'),
  ...tokens({ foreground: palette.attention }, 'string', 'string.sql', 'string.value.json', 'string.escape', 'attribute.value', 'regexp'),
  ...tokens({ foreground: palette.attentionLine }, 'number', 'number.hex', 'number.float', 'constant', 'attribute.value.number.css', 'attribute.value.unit.css', 'attribute.value.hex.css'),
  ...tokens({ foreground: palette.inkSoft, fontStyle: 'italic' }, 'key', 'string.key.json', 'attribute.name'),
];

monaco.editor.defineTheme('ade-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: TOKEN_RULES,
  colors: {
    'editor.background': palette.surfaceSunken,
    'editor.foreground': palette.ink,
    'editorLineNumber.foreground': palette.inkFaint,
    'editorLineNumber.activeForeground': palette.accentSoft,
    'editor.selectionBackground': '#3b2a63',
    'editor.inactiveSelectionBackground': '#2a2042',
    'editor.lineHighlightBackground': palette.surface,
    'editor.lineHighlightBorder': '#00000000',
    'editorCursor.foreground': palette.accent,
    'editorIndentGuide.background1': palette.line,
    'editorIndentGuide.activeBackground1': palette.lineStrong,
    'editorWidget.background': palette.surfaceRaised,
    'editorWidget.border': palette.lineStrong,
    'editorSuggestWidget.selectedBackground': palette.accentTint,
    focusBorder: palette.accent,
    // Three colours: additions are violet, deletions are white.
    'diffEditor.insertedTextBackground': '#8b5cf640',
    'diffEditor.insertedLineBackground': palette.accentTint,
    'diffEditor.removedTextBackground': '#ffffff26',
    'diffEditor.removedLineBackground': '#1c1c21',
    'scrollbarSlider.background': '#3a3a4280',
    'scrollbarSlider.hoverBackground': '#52525b99',
  },

});

export const EDITOR_OPTIONS = {
  fontFamily: "'JetBrains Mono', ui-monospace, monospace",
  fontSize: 12.5,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  smoothScrolling: true,
  renderWhitespace: 'selection',
  automaticLayout: true,
} as const;

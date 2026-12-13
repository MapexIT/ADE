import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { palette } from '../src/palette.ts';

// UI-R1: the documented colour pairs keep their WCAG 2 contrast (text 4.5:1, control borders and indicators 3:1).
const css = readFileSync(fileURLToPath(new URL('../src/tokens.css', import.meta.url)), 'utf8');
const token = (name: string): string => {
  const m = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`).exec(css);
  if (!m) throw new Error(`token --${name} is missing or not a hex colour`);
  return m[1]!.toLowerCase();
};

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const ratio = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

const SURFACES = ['bg', 'surface', 'surface-raised', 'surface-sunken'];

describe('token contrast (WCAG 2)', () => {
  it('body, muted and soft violet text reach 4.5:1 on every surface and tint', () => {
    for (const fg of ['ink', 'ink-muted', 'accent-soft', 'attention', 'attention-line']) {
      for (const bg of [...SURFACES, 'accent-tint', 'attention-tint', 'danger-tint']) {
        expect(ratio(token(fg), token(bg)), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('white text reaches 4.5:1 on the primary fill and on its hover', () => {
    expect(ratio(token('accent-ink'), token('accent-strong'))).toBeGreaterThanOrEqual(4.5);
    expect(ratio(token('accent-ink'), token('accent-hover'))).toBeGreaterThanOrEqual(4.5);
  });

  it('control borders and the focus ring reach 3:1 against every surface', () => {
    for (const bg of SURFACES) {
      expect(ratio(token('line-control'), token(bg)), `line-control on ${bg}`).toBeGreaterThanOrEqual(3);
      expect(ratio(token('accent'), token(bg)), `focus ring on ${bg}`).toBeGreaterThanOrEqual(3);
    }
  });

  it('quiet code text (comments, line numbers) reaches 4.5:1 on code and surface backgrounds', () => {
    for (const bg of SURFACES) expect(ratio(palette.inkDim, token(bg)), `inkDim on ${bg}`).toBeGreaterThanOrEqual(4.5);
  });

  it('palette.ts keeps the same values as tokens.css', () => {
    const pairs: [keyof typeof palette, string][] = [
      ['bg', 'bg'],
      ['surface', 'surface'],
      ['surfaceRaised', 'surface-raised'],
      ['surfaceSunken', 'surface-sunken'],
      ['line', 'line'],
      ['lineStrong', 'line-strong'],
      ['lineControl', 'line-control'],
      ['ink', 'ink'],
      ['inkMuted', 'ink-muted'],
      ['accent', 'accent'],
      ['accentStrong', 'accent-strong'],
      ['accentHover', 'accent-hover'],
      ['accentTint', 'accent-tint'],
      ['accentSoft', 'accent-soft'],
      ['attention', 'attention'],
      ['attentionLine', 'attention-line'],
    ];
    for (const [key, name] of pairs) expect(palette[key], key).toBe(token(name));
  });
});

/**
 * The tokens from tokens.css as hex values, for libraries that draw on a canvas or need literal colours
 * (xterm.js, Monaco, React Flow). Black, white and violet only. Keep in step with tokens.css.
 */
export const palette = {
  bg: '#09090b',
  surface: '#111114',
  surfaceRaised: '#1a1a1f',
  surfaceSunken: '#050506',
  line: '#24242a',
  lineStrong: '#3a3a42',
  lineControl: '#6b6b76',
  ink: '#fafafa',
  inkMuted: '#a1a1aa',
  inkFaint: '#71717a',
  /** Quiet text that still reads at 4.5:1 or more on every surface (code comments, line numbers). */
  inkDim: '#8a8a94',
  accent: '#8b5cf6',
  accentStrong: '#7c3aed',
  accentHover: '#6d28d9',
  accentTint: '#1d1530',
  accentSoft: '#c4b5fd',
  attention: '#ddd6fe',
  attentionLine: '#a78bfa',
  white: '#ffffff',
  // Canvas-only mixes (charts and the terminal), still black, white and violet.
  /** Body text a step below ink, for long terminal output. Same as --danger-line. */
  inkSoft: '#e4e4e7',
  /** A grey between line-strong and ink-faint, for a quiet busy phase. */
  lineHeavy: '#52525b',
  /** The violet a step darker than accent-strong, for a filled phase next to accent. */
  accentDeep: '#6d28d9',
  /** Selected text in the terminal: accent mixed into the sunken surface. */
  selection: '#3b2a63',
} as const;

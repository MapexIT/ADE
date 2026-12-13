import { cx, palette } from '@ade/ui';
import type { ActivityPhase } from '@ade/session-core';
import { CircleDashed, Cog, Hand, Lightbulb, Moon, PenLine, Square, SquareTerminal, Wrench, type LucideIcon } from 'lucide-react';
import { PHASE_STYLE } from './visuals.tsx';

/** Each phase has its own shape as well as its shade, so the legend never relies on five near-identical violets. */
const PHASE_ICON: Record<ActivityPhase, LucideIcon> = {
  starting: CircleDashed,
  working: Cog,
  thinking: Lightbulb,
  writing: PenLine,
  tool: Wrench,
  command: SquareTerminal,
  waiting: Hand,
  idle: Moon,
  stopped: Square,
};

/** Fills light enough to need a dark glyph on top. */
const LIGHT_FILLS = new Set<string>([palette.accentSoft, palette.ink, palette.attention]);

/**
 * A legend key for a phase: a 16 px tile in the phase's shade (the same as its bars) with the phase's own icon on
 * it. The words beside it carry the meaning; the tile is decoration for sighted readers and hidden from assistive
 * technology. The glyph is 12 px, the smallest size a lucide icon stays recognisable at (UI-R4).
 */
export function PhaseGlyph({ phase, className }: { phase: ActivityPhase; className?: string }) {
  const style = PHASE_STYLE[phase];
  const Icon = PHASE_ICON[phase];
  return (
    <span
      aria-hidden="true"
      className={cx('inline-flex size-4 shrink-0 items-center justify-center rounded-[var(--radius-small)] border border-line-strong/60', style.striped && 'ade-stripes', className)}
      style={{ backgroundColor: style.color, color: LIGHT_FILLS.has(style.color) ? palette.bg : palette.ink }}
    >
      <Icon className="size-3" strokeWidth={2.5} />
    </span>
  );
}

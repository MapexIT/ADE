import { z } from 'zod';

/**
 * PL-11 Session identity: every session has a mark (a shape and a fill, drawn in violet) and a short name, so two
 * sessions are never told apart by colour alone. The mark is chosen when the session is created and kept in a
 * `session.identity` event; renaming or picking another mark appends another one. The latest event wins.
 */

/** Eight silhouettes that stay distinct at 12 px. */
export const MarkShape = z.enum(['circle', 'square', 'triangle', 'diamond', 'hexagon', 'plus', 'star', 'crescent']);
export type MarkShape = z.infer<typeof MarkShape>;

/** How the shape is filled: solid violet, a violet outline, or outlined with the left half filled. */
export const MarkFill = z.enum(['solid', 'outline', 'half']);
export type MarkFill = z.infer<typeof MarkFill>;

export const SESSION_NAME_MAX = 60;

/** A name the user typed; null means "derive it from the work item, the first prompt or the branch". */
export const SessionCustomName = z.string().trim().min(1).max(SESSION_NAME_MAX).nullable();

export const SessionIdentity = z.object({
  shape: MarkShape,
  fill: MarkFill,
  name: SessionCustomName,
});
export type SessionIdentity = z.infer<typeof SessionIdentity>;

export const MARK_SHAPE_LABELS: Record<MarkShape, string> = {
  circle: 'Circle',
  square: 'Square',
  triangle: 'Triangle',
  diamond: 'Diamond',
  hexagon: 'Hexagon',
  plus: 'Plus',
  star: 'Star',
  crescent: 'Crescent',
};

export const MARK_FILL_LABELS: Record<MarkFill, string> = { solid: 'Solid', outline: 'Outline', half: 'Half' };

/** The request behind Rename and Change mark. Fields left out keep their current value. */
export const SetSessionIdentity = z.object({
  sessionId: z.string().min(1).max(200),
  shape: MarkShape.optional(),
  fill: MarkFill.optional(),
  /** A string renames; null goes back to the derived name. */
  name: z.string().trim().max(SESSION_NAME_MAX).nullable().optional(),
});
export type SetSessionIdentity = z.infer<typeof SetSessionIdentity>;

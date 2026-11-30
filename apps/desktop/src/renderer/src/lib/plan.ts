import { PlanFile, PlanTask, type PlanCheckStatus, type PlanCounts, type PlanFileName, type PlanTaskState, type SessionState } from '@ade/contracts';

/** PL-08: wording and editing helpers for the Plan page. Pure, so they are unit tested. */

export const STATE_WORD: Record<PlanTaskState, string> = {
  blocked: 'Blocked',
  ready: 'Ready',
  queued: 'Queued',
  working: 'Working',
  'needs-you': 'Needs you',
  'to-review': 'To review',
  landed: 'Landed',
};

export const CHECK_WORD: Record<PlanCheckStatus, string> = {
  passes: 'Passes',
  fails: 'Fails',
  'out-of-date': 'Out of date',
  'not-run': 'Not run',
  'not-found': 'Check not found',
};

export const SESSION_WORD: Record<SessionState, string> = {
  queued: 'Queued',
  starting: 'Starting',
  working: 'Working',
  'waiting-on-user': 'Needs you',
  ready: 'Ready for review',
  interrupted: 'Interrupted',
  landed: 'Landed',
  discarded: 'Discarded',
};

/** "3 of 9 landed · 2 working · 1 needs you · 3 blocked": the parts that are not zero, landed always first. */
export function planHeadline(c: PlanCounts): string {
  if (!c.total) return 'No tasks yet';
  const parts = [`${c.landed} of ${c.total} landed`];
  if (c.working) parts.push(`${c.working} working`);
  if (c.needsYou) parts.push(`${c.needsYou} needs you`);
  if (c.toReview) parts.push(`${c.toReview} to review`);
  if (c.queued) parts.push(`${c.queued} queued`);
  if (c.ready) parts.push(`${c.ready} ready`);
  if (c.blocked) parts.push(`${c.blocked} blocked`);
  return parts.join(' · ');
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "Shares 4 files with T3". */
export const overlapText = (files: number, taskId: string) => `Shares ${plural(files, 'file')} with ${taskId}`;

/** The file name a new plan is saved under, from its title: lower case, dashes, `.yaml`. */
export function planFileName(title: string, taken: readonly string[] = []): PlanFileName {
  const base =
    title
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'plan';
  const names = new Set(taken.map((t) => t.toLowerCase()));
  let name = `${base}.yaml`;
  for (let i = 2; names.has(name); i++) name = `${base}-${i}.yaml`;
  return name;
}

export const emptyPlan = (title = 'New plan'): PlanFile => PlanFile.parse({ version: 1, title, goal: '', tasks: [] });

/** The next free id: T1, T2, ... */
export function nextTaskId(plan: Pick<PlanFile, 'tasks'>): string {
  const ids = new Set(plan.tasks.map((t) => t.id));
  let n = plan.tasks.length + 1;
  for (let i = 1; i <= n; i++) if (!ids.has(`T${i}`)) return `T${i}`;
  while (ids.has(`T${n}`)) n++;
  return `T${n}`;
}

export function addTask(plan: PlanFile, after: string[] = []): { plan: PlanFile; id: string } {
  const id = nextTaskId(plan);
  const task = PlanTask.parse({ id, title: `Task ${id}`, after });
  return { plan: { ...plan, tasks: [...plan.tasks, task] }, id };
}

/** Changes one task; a new id is carried into every other task's "After". */
export function updateTask(plan: PlanFile, id: string, patch: Partial<PlanTask>): PlanFile {
  const renamed = patch.id && patch.id !== id ? patch.id : null;
  return {
    ...plan,
    tasks: plan.tasks.map((t) => {
      if (t.id === id) return { ...t, ...patch };
      return renamed && t.after.includes(id) ? { ...t, after: t.after.map((a) => (a === id ? renamed : a)) } : t;
    }),
  };
}

/** Removes a task and every "After" that named it. */
export function removeTask(plan: PlanFile, id: string): PlanFile {
  return { ...plan, tasks: plan.tasks.filter((t) => t.id !== id).map((t) => (t.after.includes(id) ? { ...t, after: t.after.filter((a) => a !== id) } : t)) };
}

/** "Run T3 first": `taskId` now comes after `first`. */
export function runFirst(plan: PlanFile, taskId: string, first: string): PlanFile {
  return { ...plan, tasks: plan.tasks.map((t) => (t.id === taskId && !t.after.includes(first) ? { ...t, after: [...t.after, first] } : t)) };
}

/** Lines of a textarea as a list: trimmed, without blanks or repeats. */
export const linesOf = (text: string) => text.split(/\r?\n/).map((l) => l.trim()).filter((l, i, all) => l && all.indexOf(l) === i);

/** Zod's complaints about an edited plan, in words ("T2 paths.0: stay inside the repository"). */
export function draftIssues(plan: unknown): string[] {
  const parsed = PlanFile.safeParse(plan);
  if (parsed.success) return [];
  const tasks = (plan as { tasks?: { id?: string }[] })?.tasks ?? [];
  return parsed.error.issues.map((i) => {
    const [first, index, ...rest] = i.path;
    if (first === 'tasks' && typeof index === 'number') return `${tasks[index]?.id || `Task ${index + 1}`} ${rest.join('.') || 'task'}: ${i.message}`;
    return `${i.path.join('.') || 'Plan'}: ${i.message}`;
  });
}

/** Tasks grouped by wave (wave 0, tasks with an error, last as "No wave"). */
export function byWave<T extends { wave: number }>(items: readonly T[]): { wave: number; items: T[] }[] {
  const waves = [...new Set(items.map((i) => i.wave))].sort((a, b) => (a || Infinity) - (b || Infinity));
  return waves.map((wave) => ({ wave, items: items.filter((i) => i.wave === wave) }));
}

/** Arrow keys between cards: Up and Down within the visual order, Left and Right to the neighbouring wave. */
export function moveCard(columns: readonly (readonly string[])[], current: string, key: string, layout: 'waves' | 'list'): string | null {
  const flat = columns.flat();
  if (!flat.length) return null;
  const at = flat.indexOf(current);
  if (at === -1) return flat[0]!;
  if (layout === 'list' || key === 'ArrowUp' || key === 'ArrowDown') {
    if (key === 'ArrowDown' || key === 'ArrowRight') return flat[Math.min(flat.length - 1, at + 1)]!;
    if (key === 'ArrowUp' || key === 'ArrowLeft') return flat[Math.max(0, at - 1)]!;
    if (key === 'Home') return flat[0]!;
    if (key === 'End') return flat.at(-1)!;
    return null;
  }
  const col = columns.findIndex((c) => c.includes(current));
  const row = columns[col]!.indexOf(current);
  if (key === 'Home') return flat[0]!;
  if (key === 'End') return flat.at(-1)!;
  const target = key === 'ArrowRight' ? col + 1 : key === 'ArrowLeft' ? col - 1 : col;
  const column = columns[target];
  if (!column?.length) return current;
  return column[Math.min(row, column.length - 1)]!;
}

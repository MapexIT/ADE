/**
 * CO-15 bulk start: the pure parts shared by the dialog (preview) and the host (start). Prompt templates with
 * `{placeholder}` fields, the task list, the branch names and their collisions. No I/O.
 */

/** At most this many sessions or workflow runs per bulk start. */
export const BULK_LIMIT = 50;

export type BulkSource = 'work-items' | 'tasks';

/** The placeholders each source fills. Anything else in `{braces}` is flagged before start. */
export const BULK_PLACEHOLDERS: Record<BulkSource, readonly string[]> = {
  'work-items': ['title', 'description', 'acceptance', 'id', 'url'],
  tasks: ['task'],
};

/** The default templates: for work items exactly what a single start sends today (CO-02), for tasks the line. */
export const DEFAULT_BULK_TEMPLATE: Record<BulkSource, string> = {
  'work-items': '{title}\n\n{description}',
  tasks: '{task}',
};

const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

/** Every placeholder name in the template, in order of first use. */
export function templatePlaceholders(template: string): string[] {
  const seen = new Set<string>();
  for (const m of template.matchAll(PLACEHOLDER)) seen.add(m[1]!);
  return [...seen];
}

/** Placeholders the source does not fill, so the user sees them before anything starts. */
export function unknownPlaceholders(template: string, source: BulkSource): string[] {
  const known = new Set(BULK_PLACEHOLDERS[source]);
  return templatePlaceholders(template).filter((p) => !known.has(p));
}

/**
 * Fills known placeholders; unknown ones stay as written (the dialog refuses to start while there are any). Runs of
 * three or more line breaks left by empty fields collapse to one blank line, and the ends are trimmed.
 */
export function renderTemplate(template: string, values: Record<string, string>): string {
  return template
    .replace(PLACEHOLDER, (whole, name: string) => (Object.hasOwn(values, name) ? (values[name] ?? '') : whole))
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * `{acceptance}`: the "Acceptance criteria" section of a description (a heading or a bold or plain line, up to the
 * next heading), or the rest of the line after "Acceptance criteria:". Empty when the description has none.
 */
export function acceptanceOf(description: string): string {
  const lines = description.split(/\r?\n/);
  const start = lines.findIndex((l) => /^\s*(#{1,6}\s*)?(\*\*|__)?\s*acceptance criteria\s*:?\s*(\*\*|__)?\s*:?/i.test(l));
  if (start < 0) return '';
  const inline = lines[start]!.replace(/^\s*(#{1,6}\s*)?(\*\*|__)?\s*acceptance criteria\s*:?\s*(\*\*|__)?\s*:?/i, '').trim();
  const rest: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (/^\s*#{1,6}\s/.test(l) || /^\s*(\*\*|__)[^*_]+(\*\*|__)\s*:?\s*$/.test(l)) break;
    rest.push(l);
  }
  return [inline, ...rest].join('\n').trim();
}

/** The values a work item fills. `id` is the item's reference (`sc-123`, `owner/name#12`). */
export function workItemValues(item: { ref: string; title: string; description: string; url: string | null }): Record<string, string> {
  return { title: item.title, description: item.description, acceptance: acceptanceOf(item.description), id: item.ref, url: item.url ?? '' };
}

/** One task per line: blank lines are ignored and list markers (`- `, `* `, `1. `) are dropped. */
export function parseTaskList(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:[-*•]|\d{1,3}[.)])\s+/, '').trim())
    .filter(Boolean);
}

/** The same rule as `slugify` in `@ade/git`, which names every session branch (a test keeps the two equal). */
export function branchSlug(text: string, max = 40): string {
  const slug = text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
  return slug || 'session';
}

/** CO-03: a work item's branch, the same name a single start gives it (`agent/sc-123-fix-login`). */
export const workItemBranch = (ref: string, title: string) => `agent/${branchSlug(ref, 20)}-${branchSlug(title, 30)}`;

/** A task line's branch, named from the line. */
export const taskBranch = (task: string) => `agent/${branchSlug(task, 40)}`;

/** A branch name ADE accepts from the renderer: `agent/` and a slug. */
export const BRANCH_NAME = /^agent\/[a-z0-9][a-z0-9-]{0,99}$/;

/**
 * Makes every name distinct: a name already taken (by another item in the list, an existing session or a branch in
 * the repository) gets `-2`, `-3`, and so on. Order is kept, so the first item keeps the plain name.
 */
export function uniqueBranches(names: readonly string[], taken: Iterable<string> = []): string[] {
  const used = new Set(taken);
  return names.map((name) => {
    let candidate = name;
    for (let n = 2; used.has(candidate); n++) candidate = `${name}-${n}`;
    used.add(candidate);
    return candidate;
  });
}

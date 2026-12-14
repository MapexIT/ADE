import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PLAN_CONFLICT_MESSAGE, PLAN_LIMITS, PlanFile, PlanFileName, RpcError } from '@ade/contracts';
import { parse, parseDocument, stringify } from 'yaml';
import type { Database } from './db.ts';

/** Plans live in the checkout, next to workflows (WF-03), so they are shared through the repository. */
export const PLANS_DIR = ['.ade', 'plans'] as const;

/** A parsed plan file, or why it could not be read, in words. */
export type ParsedPlan = { plan: PlanFile; error: null } | { plan: null; error: string };

/** Reads and validates one plan's YAML (zod, like workflows). Pure apart from the YAML parser. */
export function parsePlan(text: string): ParsedPlan {
  let raw: unknown;
  try {
    raw = parse(text);
  } catch (err) {
    return { plan: null, error: `The YAML is invalid: ${(err as Error).message.split('\n')[0]}` };
  }
  const parsed = PlanFile.safeParse(raw);
  if (!parsed.success) return { plan: null, error: parsed.error.issues.map((i) => `${i.path.join('.') || 'plan'}: ${i.message}`).join('; ') };
  return { plan: parsed.data, error: null };
}

/** The YAML Save writes: empty defaults are left out so the file stays short; reading puts them back. */
export function planYaml(plan: PlanFile): string {
  const tasks = plan.tasks.map((t) => ({
    id: t.id,
    title: t.title,
    ...(t.brief ? { brief: t.brief } : {}),
    ...(t.paths.length ? { paths: t.paths } : {}),
    ...(t.after.length ? { after: t.after } : {}),
    ...(t.doneWhen.checks.length || t.doneWhen.notes ? { doneWhen: { checks: t.doneWhen.checks, ...(t.doneWhen.notes ? { notes: t.doneWhen.notes } : {}) } } : {}),
    ...(t.agent ? { agent: t.agent } : {}),
    ...(t.done ? { done: true } : {}),
  }));
  return stringify({ version: 1, title: plan.title, ...(plan.goal ? { goal: plan.goal } : {}), tasks }, { lineWidth: 0 });
}

/**
 * The YAML library writes LF and drops a byte order mark; a file written on Windows with CRLF (or a BOM) keeps both,
 * so "Mark done in file" changes one line in Git, not every line.
 */
export function keepFileStyle(original: string, written: string): string {
  const crlf = /\r\n/.test(original);
  const out = crlf ? written.replace(/\r?\n/g, '\r\n') : written;
  return original.startsWith('\uFEFF') && !out.startsWith('\uFEFF') ? `\uFEFF${out}` : out;
}

/** SHA-256 of a plan file's bytes (hex): Save and Mark done compare it to notice changes made outside the page. */
export function planHash(bytes: string | Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** The refusal when the file on disk is not the one the page loaded. */
const conflict = () => new RpcError('conflict', PLAN_CONFLICT_MESSAGE);

/** The plan files of a checkout: `.ade/plans/*.yaml`. Only names that pass `PlanFileName` are ever touched. */
export class PlanStore {
  constructor(private readonly root: (workspaceId: string) => string) {}

  private dir(workspaceId: string) {
    return join(this.root(workspaceId), ...PLANS_DIR);
  }

  private file(workspaceId: string, path: string) {
    if (!PlanFileName.safeParse(path).success) throw new RpcError('invalid', 'That is not a plan file name.');
    return join(this.dir(workspaceId), path);
  }

  async names(workspaceId: string): Promise<string[]> {
    const files = await readdir(this.dir(workspaceId)).catch(() => [] as string[]);
    return files.filter((f) => PlanFileName.safeParse(f).success).sort().slice(0, PLAN_LIMITS.plans);
  }

  /** The file's text and the hash of its bytes. */
  async load(workspaceId: string, path: string): Promise<{ text: string; hash: string }> {
    const bytes = await readFile(this.file(workspaceId, path)).catch(() => {
      throw new RpcError('not_found', `There is no plan ${path} in .ade/plans.`);
    });
    return { text: bytes.toString('utf8'), hash: planHash(bytes) };
  }

  async text(workspaceId: string, path: string): Promise<string> {
    return (await this.load(workspaceId, path)).text;
  }

  async read(workspaceId: string, path: string): Promise<ParsedPlan> {
    return parsePlan(await this.text(workspaceId, path));
  }

  /** The hash of the file as it is on disk now; null when it is gone. */
  async hash(workspaceId: string, path: string): Promise<string | null> {
    return readFile(this.file(workspaceId, path)).then(planHash, () => null);
  }

  /**
   * Writes the plan and returns the hash of what it wrote. `create` refuses to replace a file that already exists.
   * With `expectedHash`, a file that changed on disk (or went away) since it was loaded is refused with `conflict`.
   */
  async write(workspaceId: string, path: string, plan: PlanFile, create: boolean, expectedHash: string | null = null): Promise<string> {
    const file = this.file(workspaceId, path);
    if (!create && expectedHash && (await this.hash(workspaceId, path)) !== expectedHash) throw conflict();
    await mkdir(this.dir(workspaceId), { recursive: true });
    const text = planYaml(plan);
    await writeFile(file, text, { encoding: 'utf8', flag: create ? 'wx' : 'w' }).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'EEXIST') throw new RpcError('exists', `A plan called ${path} already exists. Choose another title.`);
      throw err;
    });
    return planHash(text);
  }

  /**
   * "Mark done in file": sets `done: true` on one task and keeps the rest of the file (comments too) as it was. With
   * `expectedHash`, a file that changed on disk since it was loaded is refused with `conflict`.
   */
  async markDone(workspaceId: string, path: string, taskId: string, expectedHash: string | null = null): Promise<void> {
    const file = this.file(workspaceId, path);
    const { text, hash } = await this.load(workspaceId, path);
    if (expectedHash && hash !== expectedHash) throw conflict();
    const doc = parseDocument(text);
    const tasks = doc.toJS() as { tasks?: { id?: unknown }[] } | null;
    const index = tasks?.tasks?.findIndex((t) => typeof t?.id === 'string' && t.id.trim() === taskId) ?? -1;
    if (index < 0) throw new RpcError('not_found', `There is no task ${taskId} in this plan.`);
    doc.setIn(['tasks', index, 'done'], true);
    await writeFile(file, keepFileStyle(text, doc.toString({ lineWidth: 0 })), 'utf8');
  }

  async remove(workspaceId: string, path: string): Promise<void> {
    await rm(this.file(workspaceId, path), { force: true });
  }
}

export interface PlanLink {
  sessionId: string;
  workspaceId: string;
  planPath: string;
  taskId: string;
  /** The prerequisite's session this one started on top of. */
  onTopOf: string | null;
  createdAt: string;
}

interface LinkRow {
  session_id: string;
  workspace_id: string;
  plan_path: string;
  task_id: string;
  on_top_of: string | null;
  created_at: string;
}

const toLink = (r: LinkRow): PlanLink => ({
  sessionId: r.session_id,
  workspaceId: r.workspace_id,
  planPath: r.plan_path,
  taskId: r.task_id,
  onTopOf: r.on_top_of,
  createdAt: r.created_at,
});

/** Repository for `plan_links` (the migration after `session_seen`): one row per session that works on a plan task. */
export class PlanLinkRepo {
  constructor(private readonly db: Database) {}

  /** Links a session to a task; a session linked elsewhere moves. */
  set(link: Omit<PlanLink, 'createdAt'>): void {
    this.db.run(
      `INSERT INTO plan_links (session_id, workspace_id, plan_path, task_id, on_top_of, created_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(session_id) DO UPDATE SET workspace_id = excluded.workspace_id, plan_path = excluded.plan_path, task_id = excluded.task_id, on_top_of = excluded.on_top_of`,
      link.sessionId,
      link.workspaceId,
      link.planPath,
      link.taskId,
      link.onTopOf,
      new Date().toISOString(),
    );
  }

  get(sessionId: string): PlanLink | null {
    const r = this.db.get<LinkRow>('SELECT * FROM plan_links WHERE session_id = ?', sessionId);
    return r ? toLink(r) : null;
  }

  forPlan(workspaceId: string, planPath: string): PlanLink[] {
    return this.db.all<LinkRow>('SELECT * FROM plan_links WHERE workspace_id = ? AND plan_path = ? ORDER BY created_at', workspaceId, planPath).map(toLink);
  }

  remove(sessionId: string): boolean {
    return this.db.run('DELETE FROM plan_links WHERE session_id = ?', sessionId).changes > 0;
  }

  removePlan(workspaceId: string, planPath: string): number {
    return this.db.run('DELETE FROM plan_links WHERE workspace_id = ? AND plan_path = ?', workspaceId, planPath).changes;
  }
}

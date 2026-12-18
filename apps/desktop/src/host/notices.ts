import { gitHubOpenUrl, Notice } from '@ade/contracts';
import type { Database } from './db.ts';

const DAY = 24 * 60 * 60 * 1000;
/** AP-15: how long a notification is kept: deleted by the user sooner, or on its own after 30 days. */
export const NOTICE_DAYS = 30;
/** The newest kept; a burst beyond it drops the oldest. */
export const NOTICE_LIMIT = 500;

type Row = Record<string, unknown>;
const toNotice = (r: Row): Notice | null => {
  const n = Notice.safeParse({ id: Number(r.id), at: String(r.at), title: String(r.title), body: String(r.body), sessionId: r.session_id ? String(r.session_id) : null, reviewUrl: r.review_url ? String(r.review_url) : null, openUrl: gitHubOpenUrl(r.open_url), seen: Number(r.seen) === 1 });
  return n.success ? n.data : null;
};

/** AP-15: every notification ADE gave, kept for the notifications drawer. */
export class NoticeStore {
  constructor(private readonly db: Database) {}

  /** `seen`: it already went to the desktop (notifications not muted), so it is not new in the drawer later. */
  add(n: { title: string; body: string; sessionId?: string | null; reviewUrl?: string | null; openUrl?: string | null; seen?: boolean }, at = new Date().toISOString()): void {
    this.db.run('INSERT INTO notices (at, title, body, session_id, review_url, open_url, seen) VALUES (?, ?, ?, ?, ?, ?, ?)', at, n.title.slice(0, 500), n.body.slice(0, 4000), n.sessionId || null, n.reviewUrl ?? null, gitHubOpenUrl(n.openUrl), n.seen ? 1 : 0);
    this.db.run('DELETE FROM notices WHERE id NOT IN (SELECT id FROM notices ORDER BY id DESC LIMIT ?)', NOTICE_LIMIT);
  }

  /** Deletes what is older than 30 days; true when something went. */
  prune(now = Date.now()): boolean {
    return this.db.run('DELETE FROM notices WHERE at < ?', new Date(now - NOTICE_DAYS * DAY).toISOString()).changes > 0;
  }

  list(): Notice[] {
    return this.db.all<Row>('SELECT * FROM notices ORDER BY id DESC').flatMap((r) => toNotice(r) ?? []);
  }

  remove(ids: readonly number[] | 'all'): void {
    if (ids === 'all') this.db.run('DELETE FROM notices');
    else for (const id of ids) this.db.run('DELETE FROM notices WHERE id = ?', id);
  }

  seen(ids: readonly number[] | 'all'): void {
    if (ids === 'all') this.db.run('UPDATE notices SET seen = 1 WHERE seen = 0');
    else for (const id of ids) this.db.run('UPDATE notices SET seen = 1 WHERE id = ?', id);
  }
}

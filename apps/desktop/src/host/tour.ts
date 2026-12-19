import { RpcError, TOUR_LIMITS, type CoverageView, type SensitiveView, type SessionEventOf, type TourView } from '@ade/contracts';
import { buildTour, tourCoverage, tourFacts, type TourFile } from '@ade/session-core';
import type { Repositories } from './repositories.ts';

type ReviewedEvent = Omit<SessionEventOf<'tour.reviewed'>, 'sessionId' | 'seq' | 'ts'>;

export interface TourDeps {
  repos: Repositories;
  /** `TraceService.tourFiles`: the change set traced, with each file's text now. */
  files(sessionId: string): Promise<{ files: TourFile[]; cut: number }>;
  /** RV-18's findings (null when they cannot be read: the tour then has no sensitive stops and says so). */
  sensitive(sessionId: string): Promise<SensitiveView>;
  /** RV-25's view. */
  coverage(sessionId: string): Promise<CoverageView>;
  /** `SessionService.record`: stores and publishes an event. */
  record(sessionId: string, event: ReviewedEvent): unknown;
}

/**
 * RV-27: the review tour of one session, computed on demand from the trace (RV-17), the session's events, RV-18's
 * findings and RV-25's coverage, with no model call. Only `tour.reviewed` events are stored: the progress per stop.
 */
export class TourService {
  constructor(private readonly deps: TourDeps) {}

  async get(sessionId: string): Promise<TourView> {
    const s = this.deps.repos.sessions.require(sessionId);
    if (!s.worktreePath || !s.baseCommit) throw new RpcError('no_worktree', 'This session has no worktree.');
    const notes: string[] = [];
    const [{ files, cut }, findings, coverage] = await Promise.all([
      this.deps.files(sessionId),
      this.deps.sensitive(sessionId).then(
        (v) => v.findings.filter((f) => !f.expected),
        () => {
          notes.push('Sensitive changes could not be read, so no stop is marked sensitive.');
          return [];
        },
      ),
      this.deps.coverage(sessionId).then(
        (v) => v.coverage,
        () => null,
      ),
    ]);
    if (cut) notes.push(`${cut} changed file${cut === 1 ? ' is' : 's are'} beyond what the tour traces; they are still in the Files view.`);
    const view = buildTour({ files, facts: tourFacts(this.deps.repos.events.list(sessionId)), findings, coverage: tourCoverage(coverage) });
    return { ...view, notes: [...notes, ...view.notes].slice(0, 10) };
  }

  /**
   * Marks (or unmarks) stops as reviewed as they are now. Marking also settles the marks of stops of the same files
   * that are gone (a later turn rewrote them), so those files stop reading "Changed since you reviewed".
   */
  async mark(sessionId: string, keys: string[], on: boolean): Promise<TourView> {
    const view = await this.get(sessionId);
    const byKey = new Map(view.stops.map((s) => [s.key, s]));
    const asked = [...new Set(keys)];
    if (on) {
      const stops = asked.flatMap((k) => (byKey.has(k) ? [byKey.get(k)!] : []));
      if (!stops.length) throw new RpcError('not_found', 'That stop is no longer in the tour. Review has been reloaded.');
      const marks = tourFacts(this.deps.repos.events.list(sessionId)).marks;
      const paths = new Set(stops.flatMap((s) => s.items.map((i) => i.path)));
      const gone = [...marks.keys()].filter((k) => !byKey.has(k) && k.includes('@') && paths.has(k.slice(0, k.lastIndexOf('@'))));
      if (gone.length) this.deps.record(sessionId, { type: 'tour.reviewed', stops: gone.slice(0, TOUR_LIMITS.mark).map((key) => ({ key, fingerprint: '' })), on: false });
      this.deps.record(sessionId, { type: 'tour.reviewed', stops: stops.map((s) => ({ key: s.key, fingerprint: s.fingerprint })), on: true });
    } else {
      this.deps.record(sessionId, { type: 'tour.reviewed', stops: asked.map((key) => ({ key, fingerprint: '' })), on: false });
    }
    return this.get(sessionId);
  }
}

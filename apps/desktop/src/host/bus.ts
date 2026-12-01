import type { LimitWindow, UsageView } from '@ade/contracts';
import type { AgentInstallState, BulkChanged, BaselineChanged, StaleReadsChanged, NeedsYouItem, PlanChanged, PrChanged, Session, SessionEvent, TelegramStatus, WorkflowRunView } from '@ade/contracts';

export interface HostEvents {
  'session.event': SessionEvent;
  'session.changed': { workspaceId: string; session: Session };
  'inbox.changed': NeedsYouItem[];
  'workflow.run': WorkflowRunView;
  /** `target: 'inbox'` for notifications without a session (pull requests): clicking opens Needs you. */
  notify: { sessionId: string; title: string; body: string; target?: 'inbox' };
  'telegram.status': TelegramStatus;
  'agents.install': AgentInstallState;
  /** PL-06: a trial changed; the page reloads it. */
  'integrate.changed': { workspaceId: string; trialId: string };
  /** PL-08: a plan file or one of its tasks' sessions changed; the page reloads it. */
  'plans.changed': PlanChanged;
  /** RV-19: a pull request was refreshed or acted on; the page reloads its board. */
  'pullRequests.changed': PrChanged;
  /** RV-20: a base run started, moved on or finished; Review reloads the session's baseline. */
  'baseline.changed': BaselineChanged;
  /** RV-21: a search over a session's turn checkpoints started, probed a point or ended. */
  'turnSearch.changed': { sessionId: string; configId: string };
  /** WA-13: an agent's usage report with a context window size, as it arrives (during a turn too). Host-internal. */
  'context.usage': { sessionId: string; turnId: string | null; used: number; size: number };
  /** ST-08: every usage report as it arrives (cost so far, a limit window). Host-internal. */
  'usage.report': { sessionId: string; turnId: string | null; costUsd: number | null; limit: LimitWindow | null };
  /** ST-08: usage per CLI changed (throttled to twice a second by the usage service). */
  'usage.changed': UsageView;
  /** SR-11: a session's usage limit or armed resume changed. */
  'quota.changed': { sessionId: string };
  /** CN-11: a measurement finished or a worktree action ended; the page reloads. */
  'worktrees.changed': { workspaceId: string };
  /** PL-10: a session's stale reads changed; the chip, card and Review line reload them. */
  'staleReads.changed': StaleReadsChanged;
  /** CO-15: a bulk run changed; `run` is null once dismissed. */
  'bulk.changed': BulkChanged;
}

type Listener<T> = (payload: T) => void;

/** In-process Observer hub. Services publish; the RPC layer and tests subscribe. */
export class EventBus {
  private readonly listeners = new Map<keyof HostEvents, Set<Listener<never>>>();

  on<K extends keyof HostEvents>(topic: K, listener: Listener<HostEvents[K]>): () => void {
    const set = this.listeners.get(topic) ?? new Set();
    set.add(listener as Listener<never>);
    this.listeners.set(topic, set);
    return () => set.delete(listener as Listener<never>);
  }

  emit<K extends keyof HostEvents>(topic: K, payload: HostEvents[K]): void {
    for (const l of this.listeners.get(topic) ?? []) {
      try {
        (l as Listener<HostEvents[K]>)(payload);
      } catch (err) {
        console.error(`[host] listener for ${topic} failed`, err);
      }
    }
  }
}

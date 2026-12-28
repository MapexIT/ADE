import type { LoopChanged } from '@ade/contracts'; // PL-22
import type { RemoteSignInPrompt, RemoteStatus } from '@ade/contracts'; // HI-17
import type { SentinelView } from '@ade/contracts'; // CO-17
import type { StayAwakeSettings } from '@ade/contracts'; // PL-16
import type { AsideChunk, GitHubWatchStatus, BenchChanged, LandingsChanged, LimitWindow, TerritoryChanged, UsageView } from '@ade/contracts';
import type { Notice } from '@ade/contracts'; // AP-15
import type { AttentionStatus } from '@ade/contracts'; // AP-17
import type { NotifyKind } from './attention-windows.ts'; // AP-17
import type { AgentInstallState, BulkChanged, BaselineChanged, CoverageChanged, StaleReadsChanged, NeedsYouItem, PlanChanged, PrChanged, Session, SessionEvent, TelegramStatus, WorkflowRunView } from '@ade/contracts';

export interface HostEvents {
  /** HI-17: a remote host's connection changed. */
  'remote.status': RemoteStatus;
  /** HI-17: ssh asks something in ADE's sign-in dialog, and when that prompt closes. */
  'remote.prompt': RemoteSignInPrompt;
  'remote.promptClosed': { id: string };
  /** CN-13: something in a repository's Git waits for the user, or no longer does. */
  'gitTrust.changed': Record<string, never>;
  'sentinel.changed': SentinelView; // CO-17
  'session.event': SessionEvent;
  'session.connecting': { sessionId: string; since: string | null }; // WA-14
  'session.changed': { workspaceId: string; session: Session };
  'inbox.changed': NeedsYouItem[];
  'notices.changed': Notice[]; // AP-15
  /** AP-07: the GitHub CLI state and what the pull request check used, after each round. */
  'github.watchStatus': GitHubWatchStatus;
  'workflow.run': WorkflowRunView;
  /**
   * A notification, as an emitter gives it. `target: 'inbox'` for notifications without a session (pull requests):
   * clicking opens Needs you. `kind` (AP-17) says whether it may wait for the next attention window; none, or one not
   * in attention-windows.ts, never waits.
   */
  notify: { sessionId: string; title: string; body: string; target?: 'inbox'; reviewUrl?: string; openUrl?: string; kind?: NotifyKind };
  /**
   * AP-17: a notification on its way to the desktop, the drawer and Telegram, after the attention window let it
   * through. `summary`: one that stands for held items, which went to the drawer on their own; clicking it opens it.
   */
  'notify.deliver': { sessionId: string; title: string; body: string; target?: 'inbox' | 'notices'; reviewUrl?: string; openUrl?: string; kind?: NotifyKind; summary?: boolean };
  /** AP-17: the attention windows' state changed. */
  'attention.changed': AttentionStatus;
  'telegram.status': TelegramStatus;
  'agents.install': AgentInstallState;
  'agents.changed': Record<string, never>; // ST-01
  /** PL-06: a trial changed; the page reloads it. */
  'integrate.changed': { workspaceId: string; trialId: string };
  /** PL-08: a plan file or one of its tasks' sessions changed; the page reloads it. */
  'plans.changed': PlanChanged;
  /** RV-19: a pull request was refreshed or acted on; the page reloads its board. */
  'pullRequests.changed': PrChanged;
  /** RV-20: a base run started, moved on or finished; Review reloads the session's baseline. */
  'baseline.changed': BaselineChanged;
  /** RV-25: a coverage run was queued, moved on or finished; Review reloads the session's untested changes. */
  'coverage.changed': CoverageChanged;
  /** RV-21: a search over a session's turn checkpoints started, probed a point or ended. */
  'turnSearch.changed': { sessionId: string; configId: string };
  /**
   * WA-13: an agent's usage report, as it arrives (during a turn too). `used` and `size` are both set or both null
   * (WA-14: a report with only a cost); `costUsd` is null when no cost in USD was sent. Published to the renderer as
   * the throttled `session.usage` topic.
   */
  'context.usage': { sessionId: string; turnId: string | null; used: number | null; size: number | null; costUsd: number | null };
  /** ST-08: a plan limit window an agent reported with a usage report (Claude Code's `_claude/rateLimit`). Host-internal. */
  'usage.report': { sessionId: string; turnId: string | null; limit: LimitWindow };
  /** ST-08: usage per CLI changed (throttled to twice a second by the usage service). */
  'usage.changed': UsageView;
  /** SR-11: a session's usage limit or armed resume changed. */
  'quota.changed': { sessionId: string };
  /** CN-11: a measurement finished or a worktree action ended; the page reloads. */
  'worktrees.changed': { workspaceId: string };
  'git.changed': { workspaceId: string }; // HI-18
  /** PL-10: a session's stale reads changed; the chip, card and Review line reload them. */
  'staleReads.changed': StaleReadsChanged;
  /** CO-15: a bulk run changed; `run` is null once dismissed. */
  'bulk.changed': BulkChanged;
  /** RV-22: something landed, was taken back or landed again, or a Try without run moved on. */
  'landings.changed': LandingsChanged;
  /** PL-12: a drift pass changed the findings, or Intended was pressed. */
  'drift.changed': { workspaceId: string };
  /** PL-21: the waiting review of a workspace may have changed; the meter reloads. */
  'reviewBudget.changed': { workspaceId: string };
  /** HI-16: a bench run changed; `run` is null once deleted. */
  'bench.changed': BenchChanged;
  /** PL-22: a loop changed; `run` is null once deleted. */
  'loops.changed': LoopChanged;
  /** PL-15: the territory of a workspace may have changed; an open Territory page reloads. */
  'territory.changed': TerritoryChanged;
  /** RV-26: a workspace's trial started, moved to another turn or stopped; the banner reloads. */
  'trial.changed': { workspaceId: string };
  /** SR-12: a piece of a running aside's answer (never stored; the whole answer is, at the end). */
  'aside.chunk': AsideChunk;
  /** A setting was saved through `settings.set`. */
  'settings.changed': { key: string };
  /** PL-16: the stay-awake setting was saved; main decides the hold again. Host-internal. */
  'awake.setting': StayAwakeSettings;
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

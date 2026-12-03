import type { WorkItem, WorkItemRole } from '@ade/contracts';

/**
 * A source of work items (CO-01). Implementations talk to a connector's MCP server; the panel only sees
 * this interface, so adding a connector never touches the UI.
 */
export interface WorkItemProvider {
  readonly source: WorkItem['source'];
  connected(): Promise<boolean>;
  /** Items for `role`; for 'team' each item's group is its team's name. */
  list(query?: string, role?: WorkItemRole): Promise<WorkItem[]>;
  /** RV-24: one item by its reference, when the source can look one up directly. */
  get?(ref: string): Promise<WorkItem | null>;
}

/** Registry of connected providers. Unconnected sources answer with an empty list, never an error. */
export class WorkItemService {
  private readonly providers = new Map<WorkItem['source'], WorkItemProvider>();

  register(provider: WorkItemProvider): void {
    this.providers.set(provider.source, provider);
  }

  unregister(source: WorkItem['source']): void {
    this.providers.delete(source);
  }

  async sources(): Promise<{ source: WorkItem['source']; connected: boolean }[]> {
    const all: WorkItem['source'][] = ['shortcut', 'github'];
    return Promise.all(all.map(async (source) => ({ source, connected: (await this.providers.get(source)?.connected().catch(() => false)) ?? false })));
  }

  /**
   * RV-24: one item by its reference (`sc-123`, `owner/name#12`): looked up directly where the source can, else found
   * among the user's own items. Null when it is not found or the source is not connected; never throws.
   */
  async get(ref: string): Promise<WorkItem | null> {
    const source: WorkItem['source'] | null = /^sc-\d+$/.test(ref) ? 'shortcut' : /^[\w.-]+\/[\w.-]+#\d+$/.test(ref) ? 'github' : null;
    const p = source ? this.providers.get(source) : undefined;
    if (!p) return null;
    try {
      const direct = p.get ? await p.get(ref) : null;
      if (direct) return direct;
      return (await p.list(undefined, 'owner')).find((i) => i.ref === ref) ?? null;
    } catch {
      return null;
    }
  }

  async list(source: WorkItem['source'], query?: string, role: WorkItemRole = 'owner'): Promise<WorkItem[]> {
    const p = this.providers.get(source);
    if (!p) return [];
    const items = await p.list(query, role);
    const q = query?.trim().toLowerCase();
    return q ? items.filter((i) => i.title.toLowerCase().includes(q) || i.ref.toLowerCase().includes(q)) : items;
  }
}

import type { SentinelItem } from '@ade/contracts';
import type { SentinelComment, SentinelSnapshot } from '@ade/session-core';
import type { ShortcutActions } from '../shortcut-actions.ts';

/** CO-17: what the Sentinel reads from Shortcut, through the hosted MCP server. */
export interface ShortcutReader {
  me(): Promise<string>;
  story(id: number): Promise<{ name: string; description: string; state: string; completed: boolean; updatedAt: string }>;
  /** The newest comments, not the deleted ones. */
  storyComments(id: number): Promise<{ id: string; url: string | null; author: string; text: string; at: string }[]>;
}

export type SentinelShortcut = Pick<ShortcutActions, 'comment' | 'ownedStories'> & ShortcutReader;

export const storyIdOf = (ref: string) => Number(/^sc-(\d+)$/.exec(ref)?.[1] ?? Number.NaN);

/** CO-17: Shortcut for the Sentinel. Comments are only read when the story changed, which a new comment does too. */
export class ShortcutSource {
  constructor(private readonly client: () => SentinelShortcut | null) {}

  private require(): SentinelShortcut {
    const c = this.client();
    if (!c) throw new Error('Shortcut is not connected. Add your Shortcut token in Settings, Setup and connectors.');
    return c;
  }

  get connected(): boolean {
    return !!this.client();
  }

  who(): Promise<string> {
    return this.require().me();
  }

  async read(ref: string, knownUpdate: string | null): Promise<{ snapshot: SentinelSnapshot; updatedAt: string }> {
    const c = this.require();
    const id = storyIdOf(ref);
    const story = await c.story(id);
    const comments =
      story.updatedAt === knownUpdate
        ? null
        : (await c.storyComments(id)).map((x): SentinelComment => ({ ...x, trusted: true, where: 'comment' }));
    return {
      updatedAt: story.updatedAt,
      // Everyone in a Shortcut workspace is a member of it.
      snapshot: { title: story.name, body: story.description.replace(/\r\n/g, '\n'), state: story.state, bodyTrusted: true, author: null, closed: story.completed, comments, pull: null },
    };
  }

  async comment(ref: string, text: string): Promise<void> {
    await this.require().comment(storyIdOf(ref), text);
  }

  /** The stories the user owns. */
  async list(): Promise<SentinelItem[]> {
    return (await this.require().ownedStories()).flatMap((s) =>
      s.url ? [{ source: 'shortcut' as const, kind: 'story' as const, ref: `sc-${s.id}`, title: s.name, url: s.url, state: String(s.state ?? 'Unknown'), repo: null, projectItemId: null, project: null }] : [],
    );
  }
}

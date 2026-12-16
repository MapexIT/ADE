import { redactCommand, redactKnownSecrets, type NewSessionEvent, type ToolContent } from '@ade/contracts';

const content = (items: readonly ToolContent[]): ToolContent[] => items.map((c) => (c.type === 'text' ? { ...c, text: redactKnownSecrets(c.text) } : c));

/**
 * Rule 7: the event as ADE keeps and shows it, with the secrets in commands masked. The agent still runs what it
 * asked for, and workspace rules are matched on the request itself before it is stored. Diffs are left whole, since
 * they say what is in the files. A plan keeps its text but for secrets of a known form.
 */
export function maskedEvent(e: NewSessionEvent): NewSessionEvent {
  switch (e.type) {
    case 'tool.call':
    case 'tool.update': {
      const background = e.background ? { background: { ...e.background, command: e.background.command === null ? null : redactCommand(e.background.command) } } : {};
      return { ...e, title: e.title === null ? null : redactCommand(e.title), content: e.content === null ? null : content(e.content), ...background } as NewSessionEvent;
    }
    case 'command.started':
      return { ...e, command: redactCommand(e.command) };
    case 'permission.requested': {
      const detail = e.detail === null ? null : e.kind === 'switch_mode' ? redactKnownSecrets(e.detail) : redactCommand(e.detail);
      return { ...e, title: redactCommand(e.title), detail, options: e.options.map((o) => ({ ...o, name: redactCommand(o.name) })) };
    }
    default:
      return e;
  }
}

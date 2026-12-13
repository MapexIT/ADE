import { CornerDownLeft } from 'lucide-react';
import { Tooltip } from '../Tooltip.tsx';

/**
 * ST-11: the agent's suggested next prompt, under the chat box. Its text also shows in the empty box as a hint; Tab in
 * the box or this button puts it in the box to edit or send. Said in words, so the hint is never only grey text.
 */
export function PromptSuggestionHint({ id, suggestion, onUse }: { id: string; suggestion: string; onUse: () => void }) {
  return (
    <div id={id} className="flex min-w-0 items-center gap-2 text-[12px] text-ink-muted" data-testid="prompt-suggestion">
      <span className="shrink-0">Suggested by the agent:</span>
      <Tooltip label={suggestion}><span className="min-w-0 truncate text-ink">
        {suggestion}
      </span></Tooltip>
      <button
        type="button"
        onClick={onUse}
        className="ml-auto flex min-h-7 shrink-0 items-center gap-1.5 rounded-[var(--radius-small)] border border-line px-2 text-ink hover:border-accent hover:bg-accent-tint focus-visible:outline-2 focus-visible:outline-accent"
      >
        <CornerDownLeft className="size-3.5" aria-hidden="true" />
        Use suggestion
        <kbd className="rounded-[var(--radius-small)] border border-line px-1 font-mono text-[11px] text-ink-muted">Tab</kbd>
      </button>
    </div>
  );
}

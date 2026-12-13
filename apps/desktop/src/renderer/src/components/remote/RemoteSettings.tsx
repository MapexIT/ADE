import { REMOTE_MAX_BACKOFF, RemoteMaxBackoffSeconds, remoteWaitWords } from '@ade/contracts';
import { cx, SectionLabel } from '@ade/ui';
import { Field, inputClass } from '../Modal.tsx';

export interface RemoteReconnectDraft {
  maxBackoffSeconds: number;
  autoReconnect: boolean;
}

/** Why the typed maximum wait cannot be saved, in words, or null. Pure. */
export function remoteSettingsError(draft: RemoteReconnectDraft): string | null {
  return RemoteMaxBackoffSeconds.safeParse(draft.maxBackoffSeconds).success
    ? null
    : `The longest wait must be a whole number of seconds from ${REMOTE_MAX_BACKOFF.min} to ${REMOTE_MAX_BACKOFF.max}.`;
}

/** HI-17: how ADE reconnects to remote workspaces: on or off, and the longest wait between attempts. */
export function RemoteSettingsSection({ value, onChange }: { value: RemoteReconnectDraft; onChange: (next: RemoteReconnectDraft) => void }) {
  const error = remoteSettingsError(value);
  const hint = error
    ? null
    : `From ${REMOTE_MAX_BACKOFF.min} to ${REMOTE_MAX_BACKOFF.max} seconds; the default is ${REMOTE_MAX_BACKOFF.default} (5 minutes). ADE waits 1 s, then 2 s, 4 s and so on, doubling up to ${remoteWaitWords(value.maxBackoffSeconds * 1000)}, and then keeps trying at that interval. A change applies to the next wait.`;
  return (
    <section className="flex flex-col gap-3">
      <SectionLabel>Remote workspaces</SectionLabel>
      <label className="flex min-h-11 items-start gap-2">
        <input type="checkbox" checked={value.autoReconnect} onChange={(e) => onChange({ ...value, autoReconnect: e.target.checked })} data-testid="set-remote-auto" className="mt-1 size-5 accent-[var(--accent)]" />
        <span>
          Reconnect automatically when the connection drops
          <span className="block text-[12px] text-ink-muted">Off: a lost connection stops and waits for you to press Reconnect now. A host key or sign-in problem always waits for you.</span>
        </span>
      </label>
      <Field label="Longest wait between reconnect attempts (seconds)" htmlFor="set-remote-backoff" hint={hint ?? undefined}>
        <input
          id="set-remote-backoff"
          type="number"
          min={REMOTE_MAX_BACKOFF.min}
          max={REMOTE_MAX_BACKOFF.max}
          step={1}
          value={Number.isFinite(value.maxBackoffSeconds) ? value.maxBackoffSeconds : ''}
          disabled={!value.autoReconnect}
          aria-invalid={!!error}
          aria-describedby={error ? 'set-remote-backoff-error' : undefined}
          onChange={(e) => onChange({ ...value, maxBackoffSeconds: e.target.value === '' ? Number.NaN : Number(e.target.value) })}
          className={cx(inputClass, !value.autoReconnect && 'opacity-60')}
        />
      </Field>
      {error ? (
        <p id="set-remote-backoff-error" role="alert" className="m-0 text-[12px] font-semibold text-ink">
          {error}
        </p>
      ) : null}
    </section>
  );
}

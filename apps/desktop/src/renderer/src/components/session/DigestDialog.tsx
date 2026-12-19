import { Button, Waiting } from '@ade/ui';
import type { SessionDigest } from '@ade/contracts';
import { redactedSentence } from '@ade/session-core';
import { useEffect, useId, useState } from 'react';
import { host, main } from '../../lib/bridge.ts';
import { useDigestUi } from '../../lib/session-tools.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { Modal } from '../Modal.tsx';

const FORMATS = {
  html: {
    label: 'Web page (HTML)',
    sentence: 'One file that opens in any browser, offline, and prints well',
  },
  markdown: { label: 'Markdown', sentence: 'Plain text for a pull request, an issue or a chat' },
} as const;

/**
 * HI-21: saves a session digest to a file the user picks: prompts and final answers, plan, approvals, checks and the
 * diff, redacted. It says what was redacted before anything is saved; nothing is uploaded.
 */
export function DigestDialog({ sessionId }: { sessionId: string }) {
  const open = useDigestUi((s) => s.sessionId === sessionId);
  const close = useDigestUi((s) => s.close);
  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && close()}
      title="Save session digest"
      description="One file for someone who does not use ADE. It is saved where you choose; nothing is uploaded."
    >
      {open ? <DigestBody sessionId={sessionId} onDone={close} /> : null}
    </Modal>
  );
}

function DigestBody({ sessionId, onDone }: { sessionId: string; onDone: () => void }) {
  const id = useId();
  const toast = useStore((s) => s.toast);
  const [digest, setDigest] = useState<SessionDigest | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [format, setFormat] = useState<keyof typeof FORMATS>('html');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    host.call('sessions.digest', { sessionId }).then(
      (d) => live && setDigest(d),
      (e: unknown) => live && setFailed(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
  }, [sessionId]);

  const save = async () => {
    if (!digest) return;
    setBusy(true);
    const saved = await attempt(() =>
      main('main.saveText', {
        title: 'Save session digest',
        defaultName: format === 'html' ? digest.htmlName : digest.markdownName,
        content: format === 'html' ? digest.html : digest.markdown,
        format,
      }),
    );
    setBusy(false);
    if (saved?.path) {
      toast(`Session digest saved to ${saved.path}.`);
      onDone();
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <section aria-label="What the digest holds" className="flex flex-col gap-1.5 text-[13px]">
        <p className="m-0">
          The session's name, agent, workspace name, times and cost; each prompt with the agent's final
          answer; the plan; the approvals; the checks and their results; and every change, by file.
        </p>
        <p className="m-0 text-ink-muted">
          Never included: the steps in between, environment variables, connector data and the workspace's full
          path.
        </p>
      </section>
      <p
        role="status"
        aria-live="polite"
        className="m-0 rounded-[var(--radius)] border border-accent bg-accent-tint px-3 py-2 text-[13px]"
        data-testid="digest-redacted"
      >
        {failed ? (
          `The digest could not be made: ${failed}`
        ) : digest ? (
          <>
            <strong>{redactedSentence(digest.redacted)}.</strong> Secrets, tokens, local paths and user names
            in paths are replaced with placeholders in every text and in the diff.
          </>
        ) : (
          <Waiting>Preparing the digest and redacting it…</Waiting>
        )}
      </p>
      <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
        <legend className="mb-1 text-[13px] font-semibold">Format</legend>
        {(Object.keys(FORMATS) as (keyof typeof FORMATS)[]).map((f) => (
          <label key={f} className="flex items-start gap-2 text-[13px]">
            <input
              type="radio"
              name={`${id}-format`}
              className="mt-0.5 size-4 accent-[var(--accent)]"
              checked={format === f}
              onChange={() => setFormat(f)}
            />
            <span>
              {FORMATS[f].label}
              <span className="block text-[12px] text-ink-muted">{FORMATS[f].sentence}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="flex flex-wrap justify-end gap-2">
        <Button onClick={onDone}>Cancel</Button>
        <Button variant="primary" busy={busy} disabled={!digest} onClick={() => void save()}>
          Save…
        </Button>
      </div>
    </div>
  );
}

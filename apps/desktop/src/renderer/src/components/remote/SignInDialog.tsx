import { Eye, EyeOff, Fingerprint, KeyRound } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { RemoteSignInPrompt } from '@ade/contracts';
import { Button, cx } from '@ade/ui';
import { host } from '../../lib/bridge.ts';
import { useRemote } from '../../lib/remote.ts';
import { useStore } from '../../lib/store.ts';
import { inputClass, Modal } from '../Modal.tsx';

/** What the dialog is called and what the answer field is, by what ssh asks. Pure. */
export function signInWords(p: Pick<RemoteSignInPrompt, 'kind' | 'host'>): { title: string; field: string | null } {
  switch (p.kind) {
    case 'password':
      return { title: `Sign in to ${p.host}`, field: 'Password' };
    case 'passphrase':
      return { title: `Unlock your key for ${p.host}`, field: 'Passphrase' };
    case 'code':
      return { title: `Verification for ${p.host}`, field: 'Code' };
    case 'secret':
      return { title: `Sign in to ${p.host}`, field: 'Answer' };
    case 'host-key':
      return { title: `Check the host key of ${p.host}`, field: null };
    case 'confirm':
      return { title: `ssh asks you to confirm (${p.host})`, field: null };
    case 'notice':
      return { title: `ssh needs you (${p.host})`, field: null };
  }
}

/**
 * HI-17: ssh's sign-in questions, asked in ADE instead of a terminal: a password, a key passphrase, a one-time code,
 * or whether to trust a host key. The prompt is shown word for word as ssh gave it. The answer lives only in this
 * dialog's input until it is sent to ssh; it is cleared at once and kept nowhere.
 */
export function SignInDialog() {
  const prompt = useRemote((s) => s.prompts[0] ?? null);
  if (!prompt) return null;
  return <SignInPromptDialog key={prompt.id} prompt={prompt} />;
}

function SignInPromptDialog({ prompt }: { prompt: RemoteSignInPrompt }) {
  const [value, setValue] = useState('');
  const [shown, setShown] = useState(false);
  const [sent, setSent] = useState(false);
  const words = signInWords(prompt);

  const send = (answer: string | null) => {
    setSent(true);
    setValue('');
    host.call('remote.answer', { id: prompt.id, answer }).then(
      ({ ok }) => {
        // The prompt is gone already (ssh gave up or the attempt ended): the dialog closes with it.
        if (!ok) useRemote.setState((s) => ({ prompts: s.prompts.filter((p) => p.id !== prompt.id) }));
      },
      (err: Error) => {
        setSent(false);
        useStore.getState().toast(err.message, 'danger');
      },
    );
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!sent && words.field) send(value);
  };
  const cancel = () => {
    if (!sent) send(prompt.kind === 'host-key' || prompt.kind === 'confirm' ? 'no' : null);
  };

  const footer =
    prompt.kind === 'host-key' ? (
      <>
        <Button onClick={() => send('no')} disabled={sent}>
          Do not trust
        </Button>
        <Button variant="primary" onClick={() => send('yes')} busy={sent} icon={<Fingerprint className="size-4" aria-hidden="true" />}>
          Trust and connect
        </Button>
      </>
    ) : prompt.kind === 'confirm' ? (
      <>
        <Button onClick={() => send('no')} disabled={sent}>
          No
        </Button>
        <Button variant="primary" onClick={() => send('yes')} busy={sent}>
          Yes
        </Button>
      </>
    ) : prompt.kind === 'notice' ? (
      <Button onClick={() => send(null)} disabled={sent}>
        Close
      </Button>
    ) : (
      <>
        <Button onClick={() => send(null)} disabled={sent}>
          Cancel
        </Button>
        <Button variant="primary" type="submit" form="remote-sign-in-form" busy={sent} disabled={sent} icon={<KeyRound className="size-4" aria-hidden="true" />}>
          Sign in
        </Button>
      </>
    );

  return (
    <Modal
      open
      onOpenChange={(open) => !open && cancel()}
      title={words.title}
      description={prompt.kind === 'host-key' ? 'ssh has not connected to this computer before.' : 'ssh asks for this to connect. ADE passes your answer to ssh and keeps it nowhere.'}
      icon={<KeyRound className="size-5 text-accent-soft" aria-hidden="true" />}
      footer={footer}
    >
      <form id="remote-sign-in-form" onSubmit={submit} className="flex flex-col gap-4" data-testid="remote-sign-in">
        <figure className="m-0 flex flex-col gap-1.5">
          <figcaption className="text-[12px] font-semibold text-ink-muted">ssh asks</figcaption>
          <pre data-testid="remote-sign-in-prompt" className="m-0 max-h-48 overflow-auto rounded-[var(--radius)] border border-line bg-surface-sunken p-3 font-mono text-[12px] whitespace-pre-wrap text-ink">
            {prompt.text}
          </pre>
        </figure>
        {prompt.repeat && words.field ? (
          <p role="alert" className="m-0 rounded-[var(--radius)] border border-accent bg-accent-tint p-3 text-ink">
            That {words.field.toLowerCase()} was not accepted. Try again.
          </p>
        ) : null}
        {prompt.kind === 'host-key' ? (
          <div className="flex flex-col gap-2">
            {prompt.fingerprint ? (
              <p className="m-0 flex flex-col gap-1">
                <span className="text-[12px] font-semibold text-ink-muted">Fingerprint</span>
                <code data-testid="remote-sign-in-fingerprint" className="font-mono text-[13px] break-all text-accent-soft">
                  {prompt.fingerprint}
                </code>
              </p>
            ) : null}
            <p className="m-0 text-ink-muted">
              Trust it only if this fingerprint matches the one for {prompt.host} from whoever runs that computer. ssh then remembers the key in your known_hosts file. If the key ever changes, ADE refuses to connect and says so.
            </p>
          </div>
        ) : null}
        {words.field ? (
          <div className="flex flex-col gap-1.5">
            <label htmlFor="remote-sign-in-answer" className="text-[12px] font-semibold text-ink-muted">
              {words.field}
            </label>
            <div className="flex gap-2">
              <input
                id="remote-sign-in-answer"
                type={shown ? 'text' : 'password'}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                disabled={sent}
                autoFocus
                autoComplete="off"
                spellCheck={false}
                maxLength={4096}
                className={cx(inputClass, 'min-w-0 flex-1 font-mono')}
              />
              <Button
                aria-pressed={shown}
                aria-controls="remote-sign-in-answer"
                onClick={() => setShown((x) => !x)}
                icon={shown ? <EyeOff className="size-4" aria-hidden="true" /> : <Eye className="size-4" aria-hidden="true" />}
              >
                {shown ? 'Hide' : 'Show'}
              </Button>
            </div>
          </div>
        ) : null}
        {prompt.kind === 'password' || prompt.kind === 'passphrase' ? (
          <p className="m-0 text-[12px] text-ink-muted">
            To connect without typing this, use an SSH key held by ssh-agent: create one with ssh-keygen, add its public key (the .pub file) to ~/.ssh/authorized_keys on {prompt.host}, and add the key to ssh-agent (on Windows, the OpenSSH Authentication Agent service).
          </p>
        ) : null}
      </form>
    </Modal>
  );
}

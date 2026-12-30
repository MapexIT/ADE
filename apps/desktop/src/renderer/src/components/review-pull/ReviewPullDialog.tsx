import { ArrowRight, Play, SlidersHorizontal } from 'lucide-react';
import type { AgentId, ReviewPull, Session, Skill } from '@ade/contracts';
import { reviewChoices, reviewPrompt, reviewTitle } from '@ade/session-core';
import { Button, cx, Waiting } from '@ade/ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useAgentCommands } from '../../lib/agent-commands.ts';
import { host } from '../../lib/bridge.ts';
import { preferredAgentId } from '../../lib/default-agent.ts';
import { useAgentsHere } from '../../lib/agents-here.ts';
import { inAgentOrder, textPrompt } from '../../lib/format.ts';
import { lastReviewChoice, rememberReviewChoice, rewritten, skillsToLoad, startingChoice } from '../../lib/review-pull.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { Field, inputClass, Modal } from '../Modal.tsx';
import { AgentQuotaLine } from '../NewSessionDialog.tsx';
import { OpenRepositoryButton } from '../OpenRepositoryButton.tsx';
import { PullFacts } from './PullFacts.tsx';
import { SkillPicker } from './SkillPicker.tsx';

/** Switches to the session's workspace when needed and opens it; false when the user stayed (an unsaved plan). */
async function openReviewSession(at: Pick<Session, 'id' | 'workspaceId'>): Promise<boolean> {
  if (useStore.getState().workspaceId !== at.workspaceId) await useStore.getState().selectWorkspace(at.workspaceId);
  if (useStore.getState().workspaceId !== at.workspaceId) return false;
  useStore.getState().selectSession(at.id);
  useStore.getState().set({ tab: 'sessions' });
  return true;
}

/** AP-14: opened from a review request, its desktop notification or its toast. */
export function ReviewPullDialog() {
  const url = useStore((s) => s.reviewPullUrl);
  return url ? <ReviewPullWindow key={url} url={url} /> : null;
}

function ReviewPullWindow({ url }: { url: string }) {
  const set = useStore((s) => s.set);
  const openWorkspaces = useStore((s) => s.workspaces);
  const close = () => set({ reviewPullUrl: null });

  const [pull, setPull] = useState<ReviewPull | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [attemptNo, setAttemptNo] = useState(0);
  const [pickedWorkspace, setPickedWorkspace] = useState<string | null>(null);
  const [pickedAgent, setPickedAgent] = useState<AgentId | null>(null);
  const [skills, setSkills] = useState<{ workspaceId: string; list: Skill[] } | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [last] = useState(lastReviewChoice);
  /** The message as the user edited it, and the one ADE had written then. */
  const [edited, setEdited] = useState<{ from: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // Closing the window while the commits are fetched stops the start: nothing may open after Cancel.
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  // Asked again when a repository is opened from here, so its folder is found.
  const openIds = openWorkspaces.map((w) => w.id).join(' ');
  useEffect(() => {
    let live = true;
    setFailed(null);
    host
      .call('github.reviewPull', { url })
      .then((p) => live && setPull(p))
      .catch((err: Error) => live && setFailed(err.message));
    return () => {
      live = false;
    };
  }, [url, openIds, attemptNo]);

  const homes = pull?.workspaces ?? [];
  const current = useStore((s) => s.workspaceId);
  const workspaceId = [pickedWorkspace, current].find((id) => homes.some((w) => w.id === id)) ?? homes[0]?.id ?? null;
  const { agents: agentsThere } = useAgentsHere(!!workspaceId, workspaceId);
  const agents = useMemo(() => inAgentOrder(agentsThere), [agentsThere]);
  useEffect(() => {
    if (!workspaceId) return;
    let live = true;
    void attempt(() => host.call('skills.list', { workspaceId })).then((list) => live && setSkills({ workspaceId, list: list ?? [] }));
    return () => {
      live = false;
    };
  }, [workspaceId]);

  const ready = agents.filter((a) => a.health === 'ready');
  const agentId = ready.find((a) => a.id === pickedAgent)?.id ?? (preferredAgentId(ready) || null);
  const agent = ready.find((a) => a.id === agentId) ?? null;
  const { commands } = useAgentCommands(agentId);
  const choices = useMemo(() => (agentId && skills && skills.workspaceId === workspaceId ? reviewChoices(skills.list, commands, agentId) : null), [agentId, skills, workspaceId, commands]);
  const chosen = choices ? startingChoice(choices, picked, last) : null;
  const choice = choices?.find((c) => c.key === chosen) ?? null;
  const written = pull ? reviewPrompt(pull, choice) : '';
  const prompt = edited ? rewritten(edited, written) : written;

  const blocked = !pull
    ? 'Reading the pull request.'
    : !workspaceId
      ? `Open your copy of ${pull.repo} first.`
      : !agent
        ? 'No agent is ready. Sign in to one first.'
        : !choices
          ? 'Looking for skills.'
          : chosen === null
            ? 'Choose a skill, or No skill.'
            : !prompt.trim()
              ? 'Write what the agent should do.'
              : null;

  /** The pull request's commits are fetched first; then the session starts, or New session opens with everything filled in. */
  const go = async (how: 'start' | 'options') => {
    if (blocked || !pull || !workspaceId || !agentId || !chosen) return;
    setBusy(true);
    try {
      const prepared = await host.call('github.prepareReview', { url, workspaceId, headSha: pull.headSha, base: pull.base });
      if (!here.current) return;
      rememberReviewChoice(chosen);
      const load = skillsToLoad(choice);
      const title = reviewTitle(pull);
      if (how === 'options') {
        if (useStore.getState().workspaceId !== workspaceId) await useStore.getState().selectWorkspace(workspaceId);
        if (useStore.getState().workspaceId !== workspaceId) return;
        return set({ reviewPullUrl: null, newSession: { agentId, prompt, title, baseRef: prepared.baseRef, profile: 'ask', reviewOf: url, ...(load.length ? { skills: load } : {}) } });
      }
      const session = await host.call('sessions.create', {
        workspaceId,
        agentId,
        title,
        prompt: textPrompt(prompt),
        permissionProfile: 'ask',
        baseRef: prepared.baseRef,
        reviewOf: url,
        ...(load.length ? { skills: load } : {}),
      });
      close();
      if (useStore.getState().workspaceId === session.workspaceId) useStore.getState().upsertSession(session);
      await openReviewSession(session);
    } catch (err) {
      if (!here.current) return;
      useStore.getState().toast((err as Error).message, 'danger');
      // Newer commits, or the request is gone: show what GitHub says now.
      if ((err as { code?: string }).code === 'stale') setAttemptNo((n) => n + 1);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      wide
      title="Review with a skill"
      description="Starts a session on this pull request's own commit, in a new worktree. The agent gives you the review in ADE and is told to post nothing on GitHub."
      footer={
        <>
          <span className="mr-auto self-center text-[12px] text-ink-muted" role="status">
            {failed && !pull ? '' : blocked}
          </span>
          <Button onClick={close}>Cancel</Button>
          <Button icon={<SlidersHorizontal className="size-4" aria-hidden="true" />} disabled={!!blocked || busy} onClick={() => void go('options')}>
            More options
          </Button>
          <Button variant="primary" icon={<Play className="size-4" aria-hidden="true" />} busy={busy} disabled={!!blocked || busy} onClick={() => void go('start')}>
            {busy ? 'Starting…' : 'Start review'}
          </Button>
        </>
      }
    >
      {failed ? (
        <div role="alert" className={cx('flex flex-col items-start gap-3', pull && 'mb-4')}>
          <p className="m-0">{failed}</p>
          <Button size="dense" onClick={() => setAttemptNo((n) => n + 1)}>
            Try again
          </Button>
        </div>
      ) : null}
      {!pull && !failed ? <Waiting>Reading the pull request from GitHub…</Waiting> : null}
      {pull ? (
        <div className="grid gap-4 md:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-4">
            <PullFacts pull={pull} />
            <Field label="First message" htmlFor="rp-prompt" hint="What the agent is sent; you can change it. The enabled lessons that apply here follow it." className="flex-1">
              <textarea
                id="rp-prompt"
                rows={7}
                value={prompt}
                onChange={(e) => setEdited({ from: written, text: e.target.value })}
                className={cx(inputClass, 'min-h-40 flex-1 resize-none py-2.5 font-mono text-[12px]')}
              />
            </Field>
          </div>
          <div className="flex min-w-0 flex-col gap-4">
            {pull.session ? (
              <div role="status" className="flex items-center gap-3 rounded-[var(--radius)] border border-accent bg-accent-tint p-3">
                <span className="min-w-0 flex-1">You already have a review session for this pull request.</span>
                <Button size="dense" className="shrink-0" icon={<ArrowRight className="size-4" aria-hidden="true" />} onClick={() => void openReviewSession(pull.session!).then((ok) => ok && close())}>
                  Open it
                </Button>
              </div>
            ) : null}
            {homes.length === 0 ? (
              <div role="status" className="flex flex-col items-start gap-2 rounded-[var(--radius)] border border-attention-line bg-attention-tint p-3">
                <span>
                  <span className="font-semibold">{pull.repo} is not open in ADE.</span> Open your copy of it, so the session gets a worktree there.
                </span>
                <OpenRepositoryButton />
              </div>
            ) : (
              <>
                {homes.length > 1 ? (
                  <Field label="Repository folder" htmlFor="rp-workspace">
                    <select id="rp-workspace" value={workspaceId ?? ''} onChange={(e) => setPickedWorkspace(e.target.value)} className={inputClass}>
                      {homes.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                ) : null}
                <div className="flex flex-col gap-1.5">
                  <Field label="Agent" htmlFor="rp-agent">
                    <select id="rp-agent" value={agentId ?? ''} disabled={!ready.length} onChange={(e) => setPickedAgent(e.target.value as AgentId)} className={inputClass}>
                      {ready.length ? null : <option value="">No agent is ready</option>}
                      {ready.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.label}
                        </option>
                      ))}
                    </select>
                  </Field>
                  {agentId ? <AgentQuotaLine agentId={agentId} /> : null}
                </div>
                {agent ? <SkillPicker agent={agent.label} choices={choices} chosen={chosen} onChoose={setPicked} onOpenSkills={() => set({ reviewPullUrl: null, tab: 'skills' })} /> : null}
                <p className="m-0 text-[12px] text-ink-muted">
                  This is someone else&apos;s code, so the agent asks before every edit and command. Your repository&apos;s setup commands run on it first. More options changes how the session runs.
                </p>
              </>
            )}
          </div>
        </div>
      ) : null}
    </Modal>
  );
}

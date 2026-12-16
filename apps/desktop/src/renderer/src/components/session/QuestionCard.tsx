import type { AgentQuestion, QuestionAnswers } from '@ade/contracts';
import { AUTO_ANSWERS_BY, isRecommended, recommendedAnswers, type TimelineItem } from '@ade/session-core';
import { Badge, Button } from '@ade/ui';
import { useId, useState } from 'react';
import { host } from '../../lib/bridge.ts';
import { agentLabel } from '../../lib/format.ts';
import { useKept } from '../../lib/kept.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { SessionLabel } from '../SessionMark.tsx';

type QuestionItem = Extract<TimelineItem, { kind: 'question' }>;

const labelOf = (q: AgentQuestion, value: string) => q.options.find((o) => o.value === value)?.label ?? value;

/** AP-10: the agent's questions. Waiting: one choice per question, the recommended one preselected. Answered: a line. */
export function QuestionCard({ item, sessionId }: { item: QuestionItem; sessionId: string }) {
  const session = useStore((s) => s.sessions[sessionId]);
  const [answers, setAnswers] = useKept<QuestionAnswers>(`answers:${item.requestId}`, () => recommendedAnswers(item.questions));
  const [busy, setBusy] = useState(false);
  // One radio group per card instance: the same question open in the timeline and in Peek must not share a group.
  const groupId = useId();

  if (item.outcome !== null) {
    const by = item.answeredBy === AUTO_ANSWERS_BY ? 'by Auto answers' : item.answeredBy === 'user' ? 'by you' : item.answeredBy === 'system' ? 'automatically' : '';
    const summary =
      item.outcome === 'answered'
        ? item.questions
            .map((q) => {
              const a = item.answers[q.id];
              return a === undefined ? null : Array.isArray(a) ? a.map((v) => labelOf(q, v)).join(', ') : labelOf(q, a);
            })
            .filter(Boolean)
            .join(' · ') || 'Nothing chosen'
        : item.outcome === 'skipped'
          ? 'Skipped'
          : 'Withdrawn';
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-[var(--radius)] border border-line bg-surface px-3 py-2" data-testid="question-answered">
        <span className="font-semibold">Question</span>
        <span className="min-w-0 truncate">{item.questions.length === 1 ? item.questions[0]!.text : item.message}</span>
        <span className="ml-auto text-ink-muted">
          {summary}
          {by ? ` · ${by}` : ''}
        </span>
      </div>
    );
  }

  const send = async (skip: boolean) => {
    setBusy(true);
    await attempt(() => host.call('sessions.answerQuestion', { sessionId, requestId: item.requestId, answers: skip ? {} : answers, skip }));
    setBusy(false);
  };
  const pick = (q: AgentQuestion, value: string, checked: boolean) =>
    setAnswers((prev) => {
      if (!q.multiSelect) return { ...prev, [q.id]: value };
      const now = new Set(Array.isArray(prev[q.id]) ? (prev[q.id] as string[]) : []);
      if (checked) now.add(value);
      else now.delete(value);
      return { ...prev, [q.id]: [...now] };
    });

  return (
    <section aria-label="Questions from the agent" className="flex flex-col gap-3 rounded-[var(--radius)] border-2 border-attention-line bg-attention-tint p-3" data-testid="question-card">
      <SessionLabel sessionId={sessionId} fallback="Session" className="text-[12px] text-ink-muted" nameClassName="font-semibold text-ink" />
      <div className="font-semibold text-attention">
        {session ? agentLabel(session.agentId) : 'The agent'} asks{item.questions.length > 1 ? `: ${item.message}` : ''}
      </div>
      {item.questions.map((q) => (
        <fieldset key={q.id} className="m-0 flex flex-col gap-1.5 border-0 p-0">
          <legend className="mb-1 p-0 font-semibold text-ink">
            {q.header ? <span className="mr-2 text-[12px] font-normal text-ink-muted">{q.header}</span> : null}
            {q.text}
            {q.multiSelect ? <span className="ml-2 text-[12px] font-normal text-ink-muted">Choose any</span> : null}
          </legend>
          {q.options.map((o) => {
            const current = answers[q.id];
            const checked = Array.isArray(current) ? current.includes(o.value) : current === o.value;
            return (
              <label key={o.value} className="flex min-h-9 cursor-pointer items-start gap-2 rounded-[var(--radius-small)] px-2 py-1.5 hover:bg-surface-raised">
                <input
                  type={q.multiSelect ? 'checkbox' : 'radio'}
                  name={`${groupId}-${item.requestId}-${q.id}`}
                  checked={checked}
                  onChange={(e) => pick(q, o.value, e.target.checked)}
                  className="mt-0.5 size-4 accent-[var(--accent)]"
                />
                <span className="flex min-w-0 flex-col">
                  <span className="flex items-center gap-2">
                    {o.label}
                    {isRecommended(o) ? <Badge>Recommended</Badge> : null}
                  </span>
                  {o.description ? <span className="text-[12px] text-ink-muted">{o.description}</span> : null}
                </span>
              </label>
            );
          })}
        </fieldset>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" disabled={busy} onClick={() => void send(false)}>
          Send answers
        </Button>
        <Button variant="secondary" disabled={busy} onClick={() => void send(true)}>
          Skip
        </Button>
      </div>
    </section>
  );
}

import type { QuestionReply, QuestionRequestInfo } from '@ade/acp-client';
import { RpcError, type AgentQuestion, type DistributiveOmit, type NewSessionEvent, type QuestionAnswers } from '@ade/contracts';
import { AUTO_ANSWERS_BY as AUTO_ANSWERS, autoAnswersOn, recommendedAnswers } from '@ade/session-core';

/** What the question desk needs from the session service. */
export interface QuestionDeskDeps {
  append(sessionId: string, event: DistributiveOmit<NewSessionEvent, 'sessionId'>): void;
  events(sessionId: string): readonly { type: string; enabled?: boolean }[];
  audit(sessionId: string, action: string, detail: Record<string, unknown>, actor: string): void;
  /** A question is waiting for the user: the session needs them. */
  waiting(sessionId: string, title: string): void;
  /** A question was answered; the session can go back to work when nothing else waits. */
  settled(sessionId: string): void;
}

interface Pending {
  info: QuestionRequestInfo;
  resolve: (reply: QuestionReply) => void;
  /** When the questions started to wait (Needs you shows how long). */
  since: string;
}

/**
 * AP-10 and AP-11: the agent's questions. Each waits for the user, unless Auto Answers is on for the session, in which
 * case it is answered at once with the recommended option of every question (and logged as answered by Auto Answers).
 * Switching Auto Answers on also answers the questions already waiting.
 */
export class QuestionDesk {
  private readonly pending = new Map<string, Map<string, Pending>>();
  private readonly auto = new Map<string, boolean>();

  constructor(private readonly deps: QuestionDeskDeps) {}

  isAutoAnswers(sessionId: string): boolean {
    let on = this.auto.get(sessionId);
    if (on === undefined) {
      on = autoAnswersOn(this.deps.events(sessionId));
      this.auto.set(sessionId, on);
    }
    return on;
  }

  setAutoAnswers(sessionId: string, enabled: boolean): void {
    if (this.isAutoAnswers(sessionId) !== enabled) {
      this.auto.set(sessionId, enabled);
      this.deps.append(sessionId, { type: 'auto_answers.changed', enabled });
      this.deps.audit(sessionId, 'session.autoAnswers', { enabled }, 'user');
    }
    if (enabled) for (const p of [...(this.pending.get(sessionId)?.values() ?? [])]) this.finish(sessionId, p.info.requestId, { outcome: 'answered', answers: recommendedAnswers(p.info.questions) }, AUTO_ANSWERS);
  }

  /** The questions waiting for the user in a session, with when each started to wait (for Needs you). */
  waitingIn(sessionId: string): { info: QuestionRequestInfo; since: string }[] {
    return [...(this.pending.get(sessionId)?.values() ?? [])].map((p) => ({ info: p.info, since: p.since }));
  }

  /** How many questions wait for the user in a session. */
  count(sessionId: string): number {
    return this.pending.get(sessionId)?.size ?? 0;
  }

  ask(sessionId: string, info: QuestionRequestInfo, signal: AbortSignal): Promise<QuestionReply> {
    this.deps.append(sessionId, { type: 'question.asked', requestId: info.requestId, message: info.message, questions: info.questions });
    if (this.isAutoAnswers(sessionId)) {
      const reply: QuestionReply = { outcome: 'answered', answers: recommendedAnswers(info.questions) };
      this.record(sessionId, info, reply, AUTO_ANSWERS);
      return Promise.resolve(reply);
    }
    return new Promise<QuestionReply>((resolve) => {
      let list = this.pending.get(sessionId);
      if (!list) this.pending.set(sessionId, (list = new Map()));
      list.set(info.requestId, { info, resolve, since: new Date().toISOString() });
      signal.addEventListener('abort', () => this.finish(sessionId, info.requestId, { outcome: 'cancelled' }, 'system'), { once: true });
      this.deps.waiting(sessionId, info.questions.length === 1 ? info.questions[0]!.text : info.message);
    });
  }

  /** The user's answers, checked against the options asked; `skip` sends none. */
  answer(sessionId: string, requestId: string, answers: QuestionAnswers, skip: boolean): void {
    const p = this.pending.get(sessionId)?.get(requestId);
    if (!p) throw new RpcError('not_pending', 'Those questions are no longer waiting for an answer.');
    if (skip) {
      this.finish(sessionId, requestId, { outcome: 'skipped' }, 'user');
      return;
    }
    this.finish(sessionId, requestId, { outcome: 'answered', answers: checkedAnswers(p.info.questions, answers) }, 'user');
  }

  /** The agent went away (stopped or crashed): its questions are cancelled. */
  dropSession(sessionId: string): void {
    for (const p of [...(this.pending.get(sessionId)?.values() ?? [])]) this.finish(sessionId, p.info.requestId, { outcome: 'cancelled' }, 'system');
  }

  private finish(sessionId: string, requestId: string, reply: QuestionReply, by: string): void {
    const list = this.pending.get(sessionId);
    const p = list?.get(requestId);
    if (!list || !p) return;
    list.delete(requestId);
    if (!list.size) this.pending.delete(sessionId);
    this.record(sessionId, p.info, reply, by);
    this.deps.settled(sessionId);
    p.resolve(reply);
  }

  private record(sessionId: string, info: QuestionRequestInfo, reply: QuestionReply, by: string): void {
    const answers = reply.outcome === 'answered' ? reply.answers : {};
    this.deps.append(sessionId, { type: 'question.answered', requestId: info.requestId, outcome: reply.outcome, answers, answeredBy: by });
    this.deps.audit(sessionId, 'question.answered', { requestId: info.requestId, message: info.message, outcome: reply.outcome, answers }, by);
  }
}

/**
 * Keeps only answers to questions that were asked, with values among their options (one for a single choice, at least
 * one for several). A question left out is sent unanswered, as the agent's own UI allows. Throws on a value that was
 * never offered. Pure.
 */
export function checkedAnswers(questions: readonly AgentQuestion[], answers: QuestionAnswers): QuestionAnswers {
  const out: QuestionAnswers = {};
  for (const q of questions) {
    const given = answers[q.id];
    if (given === undefined) continue;
    const values = new Set(q.options.map((o) => o.value));
    const list = Array.isArray(given) ? given : [given];
    if (!list.length) continue;
    if (!q.multiSelect && list.length > 1) throw new RpcError('invalid_answer', `"${q.text}" takes one answer.`);
    if (list.some((v) => !values.has(v))) throw new RpcError('invalid_answer', `That is not one of the answers offered for "${q.text}".`);
    out[q.id] = q.multiSelect ? list : list[0]!;
  }
  return out;
}

import type { AgentQuestion, QuestionAnswers, QuestionOption } from '@ade/contracts';

/** Who answered when Auto Answers did, in events and the audit log. */
export const AUTO_ANSWERS_BY = 'auto-answers';

/**
 * AP-11: Claude Code's convention for a recommended option: it puts it first and ends its label with "(Recommended)".
 * An option is recommended when its label says so; otherwise the first option is.
 */
const RECOMMENDED = /\(\s*recommended\s*\)\s*$/i;

export const isRecommended = (option: QuestionOption): boolean => RECOMMENDED.test(option.label);

/** The option Auto Answers picks for a question: the one labelled recommended, else the first. Pure. */
export function recommendedOption(question: AgentQuestion): QuestionOption {
  return question.options.find(isRecommended) ?? question.options[0]!;
}

/** Answers for every question with its recommended option; a multi-select question gets that one option. Pure. */
export function recommendedAnswers(questions: readonly AgentQuestion[]): QuestionAnswers {
  const out: QuestionAnswers = {};
  for (const q of questions) {
    const pick = recommendedOption(q).value;
    out[q.id] = q.multiSelect ? [pick] : pick;
  }
  return out;
}

/** AP-11: whether Auto Answers is on, from the session's events (the last switch wins; off until switched on). Pure. */
export function autoAnswersOn(events: readonly { type: string; enabled?: boolean }[]): boolean {
  for (let i = events.length - 1; i >= 0; i--) if (events[i]!.type === 'auto_answers.changed') return events[i]!.enabled === true;
  return false;
}

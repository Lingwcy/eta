import { Schema } from "effect";
import type { UserAnswer, UserQuestion } from "@eta/harness/types";

export type { UserAnswer, UserQuestion } from "@eta/harness/types";

export const UserAnswersSchema = Schema.Array(
  Schema.Struct({
    questionId: Schema.String,
    optionIds: Schema.Array(Schema.String),
    text: Schema.optionalKey(Schema.String),
  }),
);

/** Questions an agent is waiting on. The user answers or skips them together. */
export interface QuestionRequest {
  readonly id: string;
  /** The waiting tool call, when Eta runs the tool itself. */
  readonly toolTaskId?: string;
  /** The local agent that asks, when it is not Eta's own. */
  readonly agent?: string;
  readonly questions: readonly UserQuestion[];
}

function validNumber(
  { integer, minimum, maximum }: NonNullable<UserQuestion["number"]>,
  text: string,
) {
  // Number() would also take an empty string and hexadecimal.
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text.trim())) return false;
  const value = Number(text);
  return (
    (integer ? Number.isSafeInteger(value) : Number.isFinite(value)) &&
    (minimum === undefined || value >= minimum) &&
    (maximum === undefined || value <= maximum)
  );
}

/** Whether an answer fits its question; a missing one fits only an optional question. */
export function acceptsAnswer(question: UserQuestion, answer: UserAnswer | undefined): boolean {
  const chosen = answer?.optionIds ?? [];
  const text = answer?.text?.trim() ?? "";
  if (!chosen.length && !text) return question.optional === true;
  if (
    new Set(chosen).size !== chosen.length ||
    chosen.some((id) => !question.options.some((option) => option.id === id))
  )
    return false;
  if (!question.multiple && chosen.length + (text ? 1 : 0) > 1) return false;
  if (!text) return true;
  return question.text === true && (!question.number || validNumber(question.number, text));
}

export function acceptsAnswers(
  questions: readonly UserQuestion[],
  answers: readonly UserAnswer[],
): boolean {
  return (
    new Set(answers.map((answer) => answer.questionId)).size === answers.length &&
    answers.every((answer) => questions.some((question) => question.id === answer.questionId)) &&
    questions.every((question) =>
      acceptsAnswer(
        question,
        answers.find((answer) => answer.questionId === question.id),
      ),
    )
  );
}

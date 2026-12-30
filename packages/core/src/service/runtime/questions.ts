import { randomUUID } from "node:crypto";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineExtension, defineTool, LiveDoc, ROOT_CONVERSATION_ID } from "@eta/agent";
import type { Harness } from "@eta/agent";
import { Type } from "typebox";
import { acceptsAnswers } from "../../shared/questions.ts";
import type { QuestionRequest, UserAnswer, UserQuestion } from "../../shared/questions.ts";
import { CoreError } from "../errors.ts";
import { InputsDoc } from "../runs/inputs.ts";

export const ASK_USER_TOOL_NAME = "ask_user";

export type QuestionOutcome =
  | { readonly type: "answered"; readonly answers: readonly UserAnswer[] }
  | { readonly type: "skipped" }
  /** The user sent a message instead; it reaches the agent once the call has ended. */
  | { readonly type: "message" }
  /** An automatic run, with nobody waiting for it. */
  | { readonly type: "unattended" };

const Text = Type.String({ minLength: 1, pattern: "\\S" });
const parameters = Type.Object(
  {
    questions: Type.Array(
      Type.Object(
        {
          question: Text,
          options: Type.Optional(
            Type.Array(
              Type.Object(
                { label: Text, description: Type.Optional(Type.String()) },
                { additionalProperties: false },
              ),
              { maxItems: 6, description: "Distinct answers to choose from, best one first." },
            ),
          ),
          multiple: Type.Optional(
            Type.Boolean({ description: "Several options may be chosen together." }),
          ),
        },
        { additionalProperties: false },
      ),
      { minItems: 1, maxItems: 4 },
    ),
  },
  { additionalProperties: false },
);

function describe(questions: readonly UserQuestion[], outcome: QuestionOutcome): string {
  if (outcome.type === "skipped")
    return "The user skipped these questions. Continue with your best judgment and state what you assumed; do not ask them again.";
  if (outcome.type === "message")
    return "The user sent a message instead of answering. It follows; read it before you continue.";
  if (outcome.type === "unattended")
    return "Nobody is available: this is an automatic scheduled run. Continue with your best judgment, avoid irreversible choices, and state what you assumed.";
  return questions
    .map((question) => {
      const answer = outcome.answers.find((item) => item.questionId === question.id);
      const chosen = question.options
        .filter((option) => answer?.optionIds.includes(option.id))
        .map((option) => option.label);
      const text = answer?.text?.trim();
      return `Q: ${question.question}\nA: ${[...chosen, ...(text ? [text] : [])].join("; ")}`;
    })
    .join("\n\n");
}

/**
 * Questions waiting for the user, from Eta's own tool and from local agents alike. They live only as
 * long as the call that asks: Eta's tool is replay-safe and asks again after a restart.
 */
export function createUserQuestions(harness: () => Harness, notify: () => void) {
  const pending = new Map<
    string,
    { request: QuestionRequest; finish: (outcome: QuestionOutcome) => void }
  >();

  /** A run counts as attended as soon as the user has written anything in it. */
  const unattended = async () => {
    const run = (await harness().snapshot(LiveDoc, ROOT_CONVERSATION_ID, BACKGROUND_CONTEXT))?.run;
    const records =
      (await harness().snapshot(InputsDoc, ROOT_CONVERSATION_ID, BACKGROUND_CONTEXT))?.records ??
      [];
    const inputs = run?.inputs ?? [];
    return (
      inputs.length > 0 &&
      inputs.every((id) =>
        records
          .find((record) => record.id === Number(id))
          ?.requestId.startsWith("schedule:automatic:"),
      )
    );
  };

  /** Rejects when `signal` aborts, so that a stopped call never looks answered. */
  const ask = async (
    request: Omit<QuestionRequest, "id">,
    signal?: AbortSignal,
  ): Promise<QuestionOutcome> => {
    if (await unattended()) return { type: "unattended" };
    signal?.throwIfAborted();
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const close = () => {
        pending.delete(id);
        signal?.removeEventListener("abort", abort);
        notify();
      };
      const abort = () => {
        close();
        reject(signal?.reason ?? new Error("Cancelled"));
      };
      pending.set(id, {
        request: { id, ...request },
        finish: (outcome) => {
          close();
          resolve(outcome);
        },
      });
      signal?.addEventListener("abort", abort, { once: true });
      notify();
    });
  };

  const tool = defineTool({
    name: ASK_USER_TOOL_NAME,
    description:
      'Ask the user up to 4 short questions and wait for the answers. Use it only when you cannot continue well without a decision, preference or fact that is the user\'s to give; look up what you can find yourself, and choose sensible defaults for the rest. Offer options where the likely answers are known. The user can always type another answer, so do not add an "other" option. Not for permission to run a tool: that is requested automatically. Never ask for passwords or other secrets.',
    parameters,
    // Only direct calls: a script's time limit would run out while the user thinks.
    callers: ["model"],
    replay: "safe",
    executionMode: "sequential",
    execute: async (args, api, context) => {
      const questions: UserQuestion[] = args.questions.map((item, index) => ({
        id: String(index),
        question: item.question,
        options: (item.options ?? []).map((option, position) => ({
          id: String(position),
          label: option.label,
          ...(option.description ? { description: option.description } : {}),
        })),
        ...(item.multiple ? { multiple: true } : {}),
        text: true,
      }));
      const outcome = await ask({ toolTaskId: String(api.taskId), questions }, context.abortSignal);
      return {
        output: [{ type: "text" as const, text: describe(questions, outcome) }],
        details: { outcome: outcome.type },
      };
    },
  });

  return {
    tool,
    extension: defineExtension({ name: "eta-user-questions", tools: [tool] }),
    ask,
    list: (): QuestionRequest[] => Array.from(pending.values(), (item) => item.request),
    /** `null` skips the request. */
    answer(id: string, answers: readonly UserAnswer[] | null) {
      const item = pending.get(id);
      if (!item) throw new CoreError({ code: "NotFound", message: "提问不存在或已结束" });
      if (answers && !acceptsAnswers(item.request.questions, answers))
        throw new CoreError({ code: "InvalidInput", message: "回答与问题不匹配" });
      item.finish(answers ? { type: "answered", answers } : { type: "skipped" });
    },
    /** A sent message answers in its own way; without this it would wait behind the question. */
    supersede() {
      for (const item of pending.values()) item.finish({ type: "message" });
    },
  };
}

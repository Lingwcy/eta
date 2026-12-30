import type { UserAnswer, UserQuestion } from "../types.ts";
import { contentText } from "./children.ts";
import { objects, record, string, type Fields } from "./peer.ts";

/** One request for the user, and how its agent wants the outcome. No answers means nobody answered. */
export interface AcpQuestion {
  readonly questions: readonly UserQuestion[];
  readonly reply: (answers: readonly UserAnswer[] | undefined) => Fields;
}

const FORM_METHOD = "elicitation/create";
const MAX_QUESTIONS = 20;
const MAX_OPTIONS = 100;
const OTHER = "other";
const OTHER_SUFFIXES = ["__other", "_custom", "_other"];

interface Choice {
  readonly value: string | number | boolean;
  readonly label: string;
  readonly description?: string;
}

/** The fixed answers of a form field; undefined when it takes typed text. */
function fieldChoices(field: Fields): Choice[] | undefined {
  if (field.type === "boolean")
    return [
      { value: true, label: "Yes" },
      { value: false, label: "No" },
    ];
  const source = field.type === "array" ? record(field.items) : field;
  const listed = objects(source?.oneOf ?? source?.anyOf).flatMap((item) => {
    const value = item.const;
    if (typeof value !== "string" && typeof value !== "number") return [];
    const description = string(item.description);
    return [
      {
        value,
        label: string(item.title) ?? String(value),
        ...(description ? { description } : {}),
      },
    ];
  });
  if (listed.length) return listed;
  if (!Array.isArray(source?.enum)) return field.type === "array" ? [] : undefined;
  const names = Array.isArray(source.enumNames) ? source.enumNames : [];
  return source.enum.flatMap((value: unknown, index) =>
    typeof value === "string" || typeof value === "number"
      ? [{ value, label: string(names[index]) ?? String(value) }]
      : [],
  );
}

/**
 * An `elicitation/create` form. A free-text field named after a choice field, such as `q1_other`,
 * is that question's own text box rather than another question.
 */
function formQuestion(params: Fields, message = string(params.message)): AcpQuestion | undefined {
  const schema = record(params.requestedSchema);
  const properties = record(schema?.properties);
  if (params.mode !== "form" || !properties) return;
  const required = new Set(Array.isArray(schema?.required) ? schema.required : []);
  const fields = new Map(
    Object.entries(properties).flatMap(([key, value]) => {
      const field = record(value);
      return field ? [[key, field] as const] : [];
    }),
  );
  const isText = (key: string) => {
    const field = fields.get(key);
    return field?.type === "string" && !required.has(key) && !fieldChoices(field) && !field.format;
  };
  const companions = new Map<string, string>();
  for (const [key, field] of fields) {
    if (field.type === "boolean" || !fieldChoices(field)) continue;
    const other = OTHER_SUFFIXES.map((suffix) => key + suffix).find(isText);
    if (other) companions.set(key, other);
  }
  const hidden = new Set(companions.values());
  const rows = [...fields]
    .filter(([key]) => !hidden.has(key))
    .map(([key, field], index) => {
      const other = companions.get(key);
      const all = fieldChoices(field);
      // The text box stands in for a listed "other".
      const listsOther = other !== undefined && all?.some((choice) => choice.value === OTHER);
      const choices = listsOther ? all?.filter((choice) => choice.value !== OTHER) : all;
      const preset = new Set([field.default].flat());
      const numeric = field.type === "number" || field.type === "integer";
      const title = string(field.title);
      const words = [index === 0 ? message : undefined, title, string(field.description)];
      const question: UserQuestion = {
        id: key,
        question: [...new Set(words.filter(Boolean))].join("\n\n") || key,
        options: (choices ?? []).map((choice, position) => ({
          id: String(position),
          label: preset.has(choice.value) ? `${choice.label} (Recommended)` : choice.label,
          ...(choice.description ? { description: choice.description } : {}),
        })),
        ...(field.type === "array" ? { multiple: true } : {}),
        ...(!choices || other ? { text: true } : {}),
        ...(required.has(key) ? {} : { optional: true }),
        ...(!choices && ["string", "number"].includes(typeof field.default)
          ? { initialText: String(field.default) }
          : {}),
        ...(numeric && !choices
          ? {
              number: {
                ...(field.type === "integer" ? { integer: true } : {}),
                ...(typeof field.minimum === "number" ? { minimum: field.minimum } : {}),
                ...(typeof field.maximum === "number" ? { maximum: field.maximum } : {}),
              },
            }
          : {}),
      };
      return { key, other, listsOther, choices, question };
    });
  if (
    !rows.length ||
    rows.length > MAX_QUESTIONS ||
    [...required].some((key) => !fields.has(String(key))) ||
    rows.some(
      ({ choices, question }) =>
        question.options.length > MAX_OPTIONS || (choices?.length === 0 && !question.text),
    )
  )
    return;
  return {
    questions: rows.map((row) => row.question),
    reply: (answers) => {
      if (!answers) return { action: "cancel" };
      const content: [string, unknown][] = [];
      for (const { key, other, listsOther, choices, question } of rows) {
        const answer = answers.find((item) => item.questionId === key);
        const text = answer?.text?.trim() ? answer.text : undefined;
        if (!choices) {
          if (text !== undefined) content.push([key, question.number ? Number(text) : text]);
          continue;
        }
        const values = (answer?.optionIds ?? []).flatMap((id) => choices[Number(id)]?.value ?? []);
        if (text !== undefined && other) {
          content.push([other, text]);
          if (listsOther) values.push(OTHER);
        }
        if (values.length) content.push([key, question.multiple ? values : values[0]]);
      }
      return { action: "accept", content: Object.fromEntries(content) };
    },
  };
}

/** Standard ACP forms. One Eta cannot show, or a link to open, is cancelled rather than left open. */
export function elicitationQuestion(method: string, params: Fields): AcpQuestion | undefined {
  if (method !== FORM_METHOD) return;
  return formQuestion(params) ?? { questions: [], reply: () => ({ action: "cancel" }) };
}

/** Antigravity opens its forms with only a count; each field's title is the real question. */
export function antigravityQuestion(method: string, params: Fields): AcpQuestion | undefined {
  if (
    method === FORM_METHOD &&
    /^The agent has (?:a question|\d+ questions)\.$/.test(String(params.message))
  )
    return formQuestion(params, "");
  const call = record(params.toolCall);
  return method === "session/request_permission" &&
    (String(call?.toolCallId).startsWith("interaction_") ||
      /^ask(_user)?_question$/i.test(String(call?.name ?? call?.title)))
    ? permissionQuestion(params)
    : undefined;
}

/** A question sent as a permission request: one of its options is the answer. */
export function permissionQuestion(
  params: Fields,
  from: "title" | "content" = "title",
): AcpQuestion {
  const call = record(params.toolCall);
  const title = string(call?.title);
  const text = string(contentText(call?.content));
  const options = objects(params.options).flatMap((option) => {
    const id = string(option.optionId);
    return id ? [{ id, label: string(option.name) ?? id }] : [];
  });
  const question =
    (from === "title" ? (title ?? text) : (text ?? title)) ?? "The agent has a question";
  return {
    questions: options.length ? [{ id: "answer", question, options }] : [],
    reply: (answers) => {
      const optionId = answers?.[0]?.optionIds[0];
      return {
        outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" },
      };
    },
  };
}

export function cursorQuestion(method: string, params: Fields): AcpQuestion | undefined {
  if (
    method === "session/request_permission" &&
    objects(params.options).some((option) => option.optionId === "__ask_question_skip__")
  )
    return permissionQuestion(params, "content");
  if (method !== "cursor/ask_question") return;
  return {
    questions: objects(params.questions).flatMap((item) => {
      const id = string(item.id);
      const question = string(item.prompt);
      const options = objects(item.options).flatMap((option) => {
        const optionId = string(option.id);
        return optionId ? [{ id: optionId, label: string(option.label) ?? optionId }] : [];
      });
      return id && question && options.length
        ? [{ id, question, options, ...(item.allowMultiple === true ? { multiple: true } : {}) }]
        : [];
    }),
    reply: (answers) => ({
      outcome: answers
        ? {
            outcome: "answered",
            answers: answers.map((answer) => ({
              questionId: answer.questionId,
              selectedOptionIds: answer.optionIds,
            })),
          }
        : { outcome: "cancelled" },
    }),
  };
}

export function grokQuestion(method: string, params: Fields): AcpQuestion | undefined {
  const name = method.replace(/^_/, "");
  if (name === "x.ai/mcp/elicit") {
    // Name the server, since the request is its, not Grok's.
    const message = [params.serverName, params.message].filter(string).join(": ");
    const form = formQuestion(params, message);
    return {
      questions: form?.questions ?? [],
      reply: (answers) => {
        const { action, ...rest } = form?.reply(answers) ?? { action: "cancel" };
        return { outcome: action, ...rest };
      },
    };
  }
  if (name !== "x.ai/ask_user_question") return;
  const questions: UserQuestion[] = objects(params.questions).flatMap((item, index) => {
    const question = string(item.question);
    if (!question) return [];
    return [
      {
        id: String(index),
        question,
        options: objects(item.options).flatMap((option, position) => {
          const label = string(option.label);
          const description = string(option.description);
          return label
            ? [{ id: String(position), label, ...(description ? { description } : {}) }]
            : [];
        }),
        ...(item.multiSelect === true ? { multiple: true } : {}),
        text: true,
        optional: true,
      },
    ];
  });
  return {
    questions,
    reply: (answers) => {
      if (!answers) return { outcome: "cancelled" };
      const chosen: [string, unknown][] = [];
      const notes: [string, unknown][] = [];
      for (const { id, question, options, multiple } of questions) {
        const answer = answers.find((item) => item.questionId === id);
        const text = answer?.text?.trim();
        const labels = options
          .filter((option) => answer?.optionIds.includes(option.id))
          .map((option) => option.label);
        if (!labels.length && text) labels.push("Other");
        if (labels.length) chosen.push([question, multiple ? labels : labels[0]]);
        if (text) notes.push([question, { notes: text }]);
      }
      return {
        outcome: "accepted",
        answers: Object.fromEntries(chosen),
        ...(notes.length ? { annotations: Object.fromEntries(notes) } : {}),
      };
    },
  };
}

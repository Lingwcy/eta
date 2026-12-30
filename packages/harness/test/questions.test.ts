import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  antigravityQuestion,
  cursorQuestion,
  elicitationQuestion,
  grokQuestion,
  permissionQuestion,
} from "../src/acp/questions.ts";
import { createAntigravityAdapter } from "../src/adapters/antigravity.ts";
import type { HarnessRunRequest, UserQuestion } from "../src/types.ts";
import { agyFixture } from "./agy-fixture.ts";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
});

async function askTurn(askUser?: HarnessRunRequest["askUser"], signal?: AbortSignal) {
  const cwd = await mkdtemp(join(tmpdir(), "eta-question-test-"));
  cleanup.push(() => rm(cwd, { recursive: true, force: true }));
  const adapter = createAntigravityAdapter();
  cleanup.push(async () => adapter.dispose?.());
  const { bin, trace } = await agyFixture(cwd, "question");
  const run = adapter.runTurn(
    bin,
    { cwd, modelId: "neon", prompt: "go", sandboxMode: "danger-full-access", askUser, signal },
    () => {},
  );
  return { run, reply: async () => (await trace()).find((row) => row.id === 24)?.result, trace };
}

describe("questions during an ACP turn", () => {
  it("offers forms, shows the question and returns the choice", async () => {
    const seen: [string, readonly UserQuestion[]][] = [];
    const { run, reply, trace } = await askTurn(async (questions, _signal, agent) => {
      seen.push([agent, questions]);
      return [{ questionId: "q1", optionIds: ["1"] }];
    });
    await run;
    expect(seen).toEqual([
      [
        "Antigravity",
        [
          {
            id: "q1",
            question: "Do you prefer red or blue?",
            options: [
              { id: "0", label: "Red" },
              { id: "1", label: "Blue" },
            ],
            text: true,
            optional: true,
          },
        ],
      ],
    ]);
    expect(await reply()).toEqual({ action: "accept", content: { q1: "2" } });
    expect((await trace()).find((row) => row.method === "initialize")?.params).toMatchObject({
      clientCapabilities: { elicitation: { form: {} } },
    });
  });

  it("cancels the form when the user skips or nobody can answer", async () => {
    for (const askUser of [async () => undefined, undefined]) {
      const { run, reply } = await askTurn(askUser);
      await run;
      expect(await reply()).toEqual({ action: "cancel" });
    }
  });

  it("ends the wait when the turn is stopped", async () => {
    const controller = new AbortController();
    let waiting: AbortSignal | undefined;
    const { run } = await askTurn(
      (_questions, signal) =>
        new Promise((resolve) => {
          waiting = signal;
          signal.addEventListener("abort", () => resolve(undefined));
          controller.abort();
        }),
      controller.signal,
    );
    await run.catch(() => {});
    expect(waiting?.aborted).toBe(true);
  });
});

describe("question formats", () => {
  const form = (properties: object, required: string[] = []) =>
    elicitationQuestion("elicitation/create", {
      mode: "form",
      message: "Set up",
      requestedSchema: { type: "object", properties, required },
    })!;

  it("maps every form field type and returns typed values", () => {
    const question = form(
      {
        name: { type: "string", title: "Name", default: "eta" },
        count: { type: "integer", minimum: 1 },
        fast: { type: "boolean", default: true },
        tags: { type: "array", items: { enum: ["a", "b"], enumNames: ["A", "B"] } },
      },
      ["name"],
    );
    expect(question.questions).toMatchObject([
      { id: "name", question: "Set up\n\nName", text: true, initialText: "eta" },
      { id: "count", number: { integer: true, minimum: 1 }, optional: true },
      { id: "fast", options: [{ label: "Yes (Recommended)" }, { label: "No" }] },
      { id: "tags", multiple: true, options: [{ label: "A" }, { label: "B" }] },
    ]);
    expect(question.questions[0]!.optional).toBeUndefined();
    expect(
      question.reply([
        { questionId: "name", optionIds: [], text: "x" },
        { questionId: "count", optionIds: [], text: "3" },
        { questionId: "fast", optionIds: ["1"] },
        { questionId: "tags", optionIds: ["0", "1"] },
      ]),
    ).toEqual({
      action: "accept",
      content: { name: "x", count: 3, fast: false, tags: ["a", "b"] },
    });
  });

  it("returns a typed answer through the companion field", () => {
    const question = form({
      pick: { type: "string", enum: ["a", "other"] },
      pick__other: { type: "string" },
    });
    expect(question.questions).toHaveLength(1);
    expect(question.questions[0]!.options.map((option) => option.label)).toEqual(["a"]);
    expect(question.reply([{ questionId: "pick", optionIds: [], text: "c" }])).toEqual({
      action: "accept",
      content: { pick__other: "c", pick: "other" },
    });
  });

  it("keeps field names such as __proto__ as data", () => {
    const question = form(JSON.parse('{"__proto__":{"type":"string"}}'));
    const reply = question.reply([{ questionId: "__proto__", optionIds: [], text: "x" }]);
    expect(JSON.stringify(reply.content)).toBe('{"__proto__":"x"}');
  });

  it("cancels links and forms it cannot show", () => {
    for (const params of [{ mode: "url", url: "https://example.com" }, { mode: "form" }]) {
      const question = elicitationQuestion("elicitation/create", params)!;
      expect(question.questions).toEqual([]);
      expect(question.reply(undefined)).toEqual({ action: "cancel" });
    }
  });

  it("answers permission-style questions with the chosen option only", () => {
    const params = {
      toolCall: { toolCallId: "interaction_1", title: "Which one?" },
      options: [{ optionId: "x", name: "X" }],
    };
    const question = antigravityQuestion("session/request_permission", params)!;
    expect(question.questions).toEqual([
      { id: "answer", question: "Which one?", options: [{ id: "x", label: "X" }] },
    ]);
    expect(question.reply([{ questionId: "answer", optionIds: ["x"] }])).toEqual({
      outcome: { outcome: "selected", optionId: "x" },
    });
    expect(permissionQuestion(params).reply(undefined)).toEqual({
      outcome: { outcome: "cancelled" },
    });
    expect(
      antigravityQuestion("session/request_permission", {
        toolCall: { toolCallId: "1", name: "run_command" },
      }),
    ).toBeUndefined();
  });

  it("speaks Cursor's format", () => {
    const question = cursorQuestion("cursor/ask_question", {
      questions: [
        { id: "q", prompt: "Which?", allowMultiple: true, options: [{ id: "a", label: "A" }] },
      ],
    })!;
    expect(question.questions).toMatchObject([{ id: "q", multiple: true }]);
    expect(question.reply([{ questionId: "q", optionIds: ["a"] }])).toEqual({
      outcome: { outcome: "answered", answers: [{ questionId: "q", selectedOptionIds: ["a"] }] },
    });
    expect(question.reply(undefined)).toEqual({ outcome: { outcome: "cancelled" } });
  });

  it("speaks Grok's formats", () => {
    const question = grokQuestion("_x.ai/ask_user_question", {
      questions: [
        { question: "Which?", options: [{ label: "A" }, { label: "B" }] },
        { question: "Why?", options: [] },
      ],
    })!;
    expect(
      question.reply([
        { questionId: "0", optionIds: ["1"] },
        { questionId: "1", optionIds: [], text: "because" },
      ]),
    ).toEqual({
      outcome: "accepted",
      answers: { "Which?": "B", "Why?": "Other" },
      annotations: { "Why?": { notes: "because" } },
    });
    const elicit = grokQuestion("x.ai/mcp/elicit", {
      serverName: "db",
      message: "Which table?",
      mode: "form",
      requestedSchema: { properties: { table: { type: "string" } } },
    })!;
    expect(elicit.questions[0]!.question).toBe("db: Which table?");
    expect(elicit.reply([{ questionId: "table", optionIds: [], text: "t" }])).toEqual({
      outcome: "accept",
      content: { table: "t" },
    });
    expect(elicit.reply(undefined)).toEqual({ outcome: "cancel" });
  });
});

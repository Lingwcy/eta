import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import type { Message } from "@earendil-works/pi-ai";
import { getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";
import { Effect } from "effect";
import { afterEach, expect, test } from "vite-plus/test";
import { createCore } from "../../../src/client.ts";
import type { CoreClient } from "../../../src/client.ts";
import type { AgentMode, RuntimeSettings } from "../../../src/shared/runtime-settings.ts";
import { acceptsAnswer } from "../../../src/shared/questions.ts";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
});

async function fixture(
  agentMode: AgentMode = "codemode",
  questions = true,
  subagents?: RuntimeSettings["subagents"],
) {
  const directory = await mkdtemp(join(tmpdir(), "eta-questions-"));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const cwd = join(directory, "workspace");
  await mkdir(cwd);
  const provider = fauxProvider({
    provider: "ask-test",
    models: [{ id: "one" }],
    tokensPerSecond: 100000,
  });
  const titles = fauxProvider({ provider: "ask-test", models: [{ id: "one" }] });
  const models = createModels();
  models.setProvider({
    ...provider.provider,
    streamSimple: (model, context, options) =>
      (options?.sessionId?.endsWith(":title") ? titles : provider).provider.streamSimple(
        model,
        context,
        options,
      ),
  });
  const settings: RuntimeSettings = { defaultThinkingLevel: "off", agentMode, subagents };
  const open = async () => {
    const core = await createCore({
      dataRoot: join(directory, "data"),
      home: directory,
      models,
      settings: { read: Effect.succeed(settings), subscribe: () => () => {} },
      environment: { shutdown: "preserve", questions },
    });
    cleanup.push(() => core.close());
    return core;
  };
  const core = await open();
  const project = await core.registerProject(cwd);
  const thread = await core.createThread((await core.workspaces(project.id))[0]!.id);
  return { core, provider, open, id: thread.id };
}

const askCall = fauxAssistantMessage(
  fauxToolCall("ask_user", {
    questions: [{ question: "Which database?", options: [{ label: "SQLite" }, { label: "PG" }] }],
  }),
  { stopReason: "toolUse" },
);

const lastResult = (messages: readonly Message[]) => {
  const result = messages.findLast((message) => message.role === "toolResult");
  return result?.role === "toolResult"
    ? result.content.map((part) => (part.type === "text" ? part.text : "")).join("")
    : "";
};

async function pendingQuestion(core: CoreClient, id: string) {
  await expect
    .poll(async () => (await core.openThread(id)).snapshot.questions?.length, { timeout: 15000 })
    .toBe(1);
  return (await core.openThread(id)).snapshot;
}

const settled = (core: CoreClient, id: string, operation: string, status: string) =>
  expect
    .poll(async () => (await core.operation(id, operation)).status, { timeout: 15000 })
    .toBe(status);

test.each(["standard", "codemode"] as const)(
  "the model asks directly, waits and reads the answer in %s",
  async (mode) => {
    const { core, provider, id } = await fixture(mode);
    let answer = "";
    provider.setResponses([
      (context) => {
        const tools = getCurrentTools(context.messages).map((tool) => tool.name);
        expect(tools).toContain("ask_user");
        expect(tools.includes("codemode")).toBe(mode === "codemode");
        return askCall;
      },
      (context) => {
        answer = lastResult(context.messages);
        return fauxAssistantMessage("Done");
      },
    ]);
    const admission = await core.submit(id, "Set up storage");
    const snapshot = await pendingQuestion(core, id);
    expect(snapshot.operation).toMatchObject({
      waitingForApproval: true,
      runningTools: [expect.objectContaining({ toolName: "ask_user", status: "waiting" })],
    });
    const request = snapshot.questions![0]!;
    await expect(
      core.answerQuestion(id, request.id, [{ questionId: "0", optionIds: ["9"] }]),
    ).rejects.toMatchObject({ code: "InvalidInput" });
    const after = await core.answerQuestion(id, request.id, [
      { questionId: "0", optionIds: ["1"] },
    ]);
    expect(after.snapshot.questions ?? []).toEqual([]);
    await settled(core, id, admission.operationId, "completed");
    expect(answer).toBe("Q: Which database?\nA: PG");
    await expect(core.answerQuestion(id, request.id, null)).rejects.toMatchObject({
      code: "NotFound",
    });
  },
  30000,
);

test.each(["standard", "codemode"] as const)(
  "an orchestrator can ask in %s",
  async (mode) => {
    const { core, provider, id } = await fixture(mode, true, {
      mode: "orchestrator",
      maxDepth: 2,
      maxConcurrent: 2,
      presets: [],
    });
    provider.setResponses([askCall, fauxAssistantMessage("Done")]);
    const admission = await core.submit(id, "Plan");
    const request = (await pendingQuestion(core, id)).questions![0]!;
    await core.answerQuestion(id, request.id, [{ questionId: "0", optionIds: ["0"] }]);
    await settled(core, id, admission.operationId, "completed");
  },
  30000,
);

test.each(["standard", "codemode"] as const)(
  "a subagent has no question tool in %s",
  async (mode) => {
    const { core, provider, id } = await fixture(mode);
    let childTools: string[] | undefined;
    const spawn = { action: "spawn", name: "worker", message: "Work", wait: true };
    provider.setResponses([
      fauxAssistantMessage(
        mode === "standard"
          ? fauxToolCall("subagent", spawn)
          : fauxToolCall("codemode", {
              code: `text(await tools.subagent(${JSON.stringify(spawn)}))`,
            }),
        { stopReason: "toolUse" },
      ),
      (context) => {
        childTools = getCurrentTools(context.messages).map((tool) => tool.name);
        return fauxAssistantMessage("Child done");
      },
      fauxAssistantMessage("Done"),
      fauxAssistantMessage("Done"),
    ]);
    const admission = await core.submit(id, "Delegate");
    await settled(core, id, admission.operationId, "completed");
    expect(childTools?.length).toBeGreaterThan(0);
    expect(childTools).not.toContain("ask_user");
  },
  30000,
);

test("skipping, or sending a message instead, lets the agent go on", async () => {
  const { core, provider, id } = await fixture();
  const results: string[] = [];
  const next = (context: { messages: readonly Message[] }) => {
    results.push(lastResult(context.messages));
    return fauxAssistantMessage("Done");
  };
  provider.setResponses([askCall, next]);
  const first = await core.submit(id, "One");
  const skipped = (await pendingQuestion(core, id)).questions![0]!;
  await core.answerQuestion(id, skipped.id, null);
  await settled(core, id, first.operationId, "completed");
  expect(results[0]).toContain("skipped");

  provider.setResponses([askCall, next, next]);
  const second = await core.submit(id, "Two");
  await pendingQuestion(core, id);
  await core.submit(id, "Use MySQL", undefined, undefined, "steer");
  await settled(core, id, second.operationId, "completed");
  expect(results[1]).toContain("sent a message");
  expect((await core.openThread(id)).snapshot.questions ?? []).toEqual([]);
}, 40000);

test("stopping removes the question", async () => {
  const { core, provider, id } = await fixture();
  provider.setResponses([askCall]);
  const admission = await core.submit(id, "Stop me");
  await pendingQuestion(core, id);
  await core.stop(id);
  await settled(core, id, admission.operationId, "aborted");
  expect((await core.openThread(id)).snapshot.questions ?? []).toEqual([]);
}, 30000);

test("an unanswered question is asked again after a restart", async () => {
  const { core, provider, open, id } = await fixture();
  provider.setResponses([askCall, fauxAssistantMessage("Done")]);
  const admission = await core.submit(id, "Survive");
  await pendingQuestion(core, id);
  await core.close();
  const reopened = await open();
  await reopened.resume(id);
  const request = (await pendingQuestion(reopened, id)).questions![0]!;
  await reopened.answerQuestion(id, request.id, [
    { questionId: "0", optionIds: [], text: "DuckDB" },
  ]);
  await settled(reopened, id, admission.operationId, "completed");
}, 40000);

test("an automatic scheduled run never waits for an answer", async () => {
  const { core, provider, id } = await fixture();
  let result = "";
  provider.setResponses([
    askCall,
    (context) => {
      result = lastResult(context.messages);
      return fauxAssistantMessage("Done");
    },
  ]);
  const admission = await core.submit(id, "Nightly", "schedule:automatic:plan:1:1000");
  await settled(core, id, admission.operationId, "completed");
  expect(result).toContain("Nobody is available");
}, 30000);

test("a host without a way to answer does not offer the tool", async () => {
  const { core, provider, id } = await fixture("standard", false);
  let tools: string[] = [];
  provider.setResponses([
    (context) => {
      tools = getCurrentTools(context.messages).map((tool) => tool.name);
      return fauxAssistantMessage("Done");
    },
  ]);
  const admission = await core.submit(id, "Hello");
  await settled(core, id, admission.operationId, "completed");
  expect(tools.length).toBeGreaterThan(0);
  expect(tools).not.toContain("ask_user");
}, 30000);

test("answers must fit their question", () => {
  const options = [
    { id: "a", label: "A" },
    { id: "b", label: "B" },
  ];
  const single = { id: "q", question: "?", options };
  const answer = (optionIds: string[], text?: string) => ({
    questionId: "q",
    optionIds,
    ...(text === undefined ? {} : { text }),
  });
  expect(acceptsAnswer(single, answer(["a"]))).toBe(true);
  expect(acceptsAnswer(single, answer(["a", "b"]))).toBe(false);
  expect(acceptsAnswer(single, answer([], "typed"))).toBe(false);
  expect(acceptsAnswer(single, undefined)).toBe(false);
  expect(acceptsAnswer({ ...single, optional: true }, undefined)).toBe(true);
  expect(acceptsAnswer({ ...single, multiple: true, text: true }, answer(["a", "b"], "c"))).toBe(
    true,
  );
  const number = { id: "q", question: "?", options: [], text: true, number: { integer: true } };
  for (const [text, valid] of [
    ["3", true],
    ["3.5", false],
    ["0x10", false],
    ["NaN", false],
  ] as const)
    expect(acceptsAnswer(number, answer([], text))).toBe(valid);
});

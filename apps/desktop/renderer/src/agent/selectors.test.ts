import { HARNESS_TOOL_META_KEY } from "@eta/harness/types";
import { expect, test } from "vite-plus/test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { AgentSnapshot, SnapshotTool } from "@eta/core/agent/protocol";
import { getTools, indexTools, toolsForMessage } from "./selectors.ts";

function snapshot(): AgentSnapshot {
  return {
    configuration: {
      model: { provider: "test-provider", modelId: "test-model" },
      thinkingLevel: "off",
    },
    transcript: [
      {
        id: "assistant",
        type: "message",
        message: fauxAssistantMessage(
          fauxToolCall("read", { path: "example.txt" }, { id: "read-file" }),
          { stopReason: "toolUse" },
        ),
      },
    ],
    operation: null,
    lastResult: null,
    faulted: false,
  };
}

test.each([false, true])("retains settled tool results and error status (%s)", (isError) => {
  const value = snapshot();
  const content = [{ type: "text" as const, text: isError ? "File missing" : "File content" }];
  value.transcript.push({
    id: "result",
    type: "message",
    message: {
      role: "toolResult",
      toolCallId: "read-file",
      toolName: "read",
      content,
      details: { path: "example.txt" },
      isError,
      timestamp: 1,
    },
  });
  expect(getTools(value)).toEqual([
    {
      toolCallId: "read-file",
      toolName: "read",
      status: "settled",
      args: { path: "example.txt" },
      result: { content, details: { path: "example.txt" } },
      isError,
    },
  ]);
});

test("live tool progress overrides the transcript call without duplicating it", () => {
  const value = snapshot();
  const tool: SnapshotTool = {
    toolCallId: "read-file",
    toolName: "read",
    status: "running",
    args: { path: "example.txt" },
    result: { content: [{ type: "text", text: "Partial output" }] },
  };
  value.operation = {
    id: "run",
    kind: "run",
    status: "running",
    startedAt: 1,
    fromTipId: null,
    runningTools: [tool],
  };
  expect(getTools(value)).toEqual([tool]);
  value.operation = null;
  expect(getTools(value)[0]?.status).toBe("incomplete");
});

test("Code mode keeps nested call identity live and reconstructs completed and cancelled calls from history", () => {
  const value = snapshot();
  value.transcript = [
    {
      id: "code",
      type: "message",
      message: fauxAssistantMessage(
        fauxToolCall("codemode", { code: "await tools.read({path:'a'});" }, { id: "code-call" }),
        { stopReason: "toolUse" },
      ),
    },
    {
      id: "result",
      type: "message",
      message: {
        role: "toolResult",
        toolName: "codemode",
        toolCallId: "code-call",
        content: [],
        isError: false,
        timestamp: 2,
        details: {
          calls: [
            { id: 1, name: "read", args: '{"path":"a"}', status: "ok" },
            { id: 2, name: "bash", args: '{"command":"truncated...', status: "cancelled" },
            { id: 3, name: "read", args: "{}", status: "error", error: "missing" },
          ],
        },
      },
    },
  ];
  const tools = getTools(value);
  expect(
    tools.map(({ toolCallId, status, parentToolCallId }) => ({
      toolCallId,
      status,
      parentToolCallId,
    })),
  ).toEqual([
    { toolCallId: "code-call", status: "settled", parentToolCallId: undefined },
    { toolCallId: "code-call/c1", status: "settled", parentToolCallId: "code-call" },
    { toolCallId: "code-call/c2", status: "stopped", parentToolCallId: "code-call" },
    { toolCallId: "code-call/c3", status: "settled", parentToolCallId: "code-call" },
  ]);
  expect(tools[3]).toMatchObject({
    isError: true,
    result: { content: [{ type: "text", text: "missing" }] },
  });
  expect(toolsForMessage(indexTools(tools), ["code-call"])).toEqual(tools);
  expect(toolsForMessage(indexTools(tools), ["another-message"])).toEqual([]);
});

test("message tool selection follows explicit parent identities through multiple nesting levels", () => {
  const tools: SnapshotTool[] = [
    { toolCallId: "parent", toolName: "codemode", args: {}, status: "running" },
    {
      toolCallId: "nested",
      parentToolCallId: "parent",
      toolName: "other",
      args: {},
      status: "running",
    },
    {
      toolCallId: "leaf",
      parentToolCallId: "nested",
      toolName: "read",
      args: {},
      status: "waiting",
    },
    { toolCallId: "parent/unrelated", toolName: "read", args: {}, status: "running" },
  ];
  expect(toolsForMessage(indexTools(tools), ["parent"]).map((tool) => tool.toolCallId)).toEqual([
    "parent",
    "nested",
    "leaf",
  ]);
});

test("nested schedule results retain the receipt needed by the existing chat controls", () => {
  const value = snapshot();
  const receipt = {
    kind: "schedule",
    action: "create",
    requestId: "opaque",
    threadId: "thread",
    status: "applied",
    nextRunAt: null,
  };
  value.transcript = [
    {
      id: "schedule-script",
      type: "message",
      message: {
        role: "toolResult",
        toolCallId: "script",
        toolName: "codemode",
        isError: false,
        timestamp: 2,
        content: [],
        details: {
          calls: [
            {
              id: 1,
              name: "schedule",
              args: "{}",
              status: "ok",
              taskId: "nested-task",
              parentTaskId: "parent-task",
              result: { content: [{ type: "text", text: "Created plan" }], details: receipt },
            },
          ],
        },
      },
    },
  ];
  expect(getTools(value)[1]).toMatchObject({
    parentToolCallId: "script",
    taskId: "nested-task",
    parentTaskId: "parent-task",
    result: { details: receipt, content: [{ type: "text", text: "Created plan" }] },
  });
});

test("forked or stopped calls without results do not appear to be executing", () => {
  const value = snapshot();
  expect(getTools(value)[0]).toMatchObject({ toolCallId: "read-file", status: "incomplete" });
  value.operation = {
    id: "child-run",
    kind: "run",
    status: "running",
    startedAt: 2,
    fromTipId: null,
    runningTools: [{ status: "running", toolCallId: "child-read", toolName: "read", args: {} }],
  };
  expect(getTools(value).map(({ toolCallId, status }) => ({ toolCallId, status }))).toEqual([
    { toolCallId: "read-file", status: "incomplete" },
    { toolCallId: "child-read", status: "running" },
  ]);
});

test("cancelled tools retain partial output and show stopped rather than failed", () => {
  const value = snapshot();
  const content = [{ type: "text" as const, text: "Partial output before cancellation" }];
  value.transcript.push({
    id: "cancelled-result",
    type: "message",
    toolStatus: "stopped",
    message: {
      role: "toolResult",
      toolCallId: "read-file",
      toolName: "read",
      content,
      isError: true,
      timestamp: 2,
    },
  });
  expect(getTools(value)).toEqual([
    {
      toolCallId: "read-file",
      toolName: "read",
      args: { path: "example.txt" },
      status: "stopped",
      result: { content, details: undefined },
      isError: true,
    },
  ]);
});

test("streamed calls merge with pending, executing and terminal observations without duplication", () => {
  const value = snapshot();
  value.transcript = [];
  value.toolIntents = { call: "检查并发配置" };
  const message = fauxAssistantMessage(
    fauxToolCall("bash", { description: "检查并发配置", command: "" }, { id: "call" }),
    { stopReason: "pending" },
  );
  value.operation = {
    id: "run",
    kind: "run",
    status: "running",
    startedAt: 1,
    fromTipId: null,
    streamingMessage: message,
    runningTools: [],
  };
  expect(getTools(value)).toMatchObject([
    { toolCallId: "call", status: "generating", description: "检查并发配置" },
  ]);
  value.operation.runningTools = [
    { toolCallId: "call", toolName: "bash", args: { command: "git status" }, status: "pending" },
  ];
  expect(getTools(value)).toMatchObject([{ toolCallId: "call", status: "pending" }]);
  value.operation.runningTools[0]!.status = "running";
  value.transcript.push({ id: "saved", type: "message", message });
  expect(getTools(value)).toMatchObject([
    { toolCallId: "call", status: "running", args: { command: "git status" } },
  ]);
  value.transcript.push({
    id: "result",
    type: "message",
    message: {
      role: "toolResult",
      toolCallId: "call",
      toolName: "bash",
      content: [],
      isError: true,
      timestamp: 2,
    },
  });
  value.operation = null;
  expect(getTools(value)).toMatchObject([
    { toolCallId: "call", status: "settled", description: "检查并发配置", isError: true },
  ]);
});

test.each(["constructor", "toString", "__proto__"])(
  "does not treat inherited tool intent properties as summaries (%s)",
  (id) => {
    const value = snapshot();
    value.transcript = [
      {
        id: "assistant",
        type: "message",
        message: fauxAssistantMessage(fauxToolCall("read", { path: "special.txt" }, { id })),
      },
    ];
    value.toolIntents = JSON.parse("{}");
    expect(getTools(value)[0]).not.toHaveProperty("description");
  },
);

test("uses only own string summaries and preserves live description precedence", () => {
  const value = snapshot();
  value.transcript = [
    {
      id: "assistant",
      type: "message",
      message: fauxAssistantMessage(
        fauxToolCall("read", { path: "special.txt" }, { id: "constructor" }),
      ),
    },
  ];
  value.toolIntents = JSON.parse('{"constructor":"Saved summary"}');
  expect(getTools(value)[0]).toMatchObject({ description: "Saved summary" });

  value.toolIntents = JSON.parse('{"constructor":false}');
  expect(getTools(value)[0]).not.toHaveProperty("description");

  value.toolIntents = JSON.parse('{"constructor":"Saved summary"}');
  value.operation = {
    id: "run",
    kind: "run",
    status: "running",
    startedAt: 1,
    fromTipId: null,
    runningTools: [
      {
        toolCallId: "constructor",
        toolName: "read",
        args: { path: "special.txt" },
        status: "running",
        description: "Live summary",
      },
    ],
  };
  expect(getTools(value)[0]).toMatchObject({ description: "Live summary" });
});

test.each(["retry", "deferred", "aborting", "recovery", "faulted"])(
  "%s does not revive a stale streaming call",
  (phase) => {
    const value = snapshot();
    value.transcript = [];
    value.operation = {
      id: "run",
      kind: "run",
      status: phase === "aborting" ? "aborting" : "running",
      startedAt: 1,
      fromTipId: null,
      runningTools: [],
      streamingMessage: fauxAssistantMessage(
        fauxToolCall("write", { description: "保存文件" }, { id: "stale" }),
      ),
    };
    if (phase === "retry") value.operation.retry = { attempt: 2, maxAttempts: 4 };
    if (phase === "deferred") value.operation.deferred = { pollAt: 3 };
    if (phase === "recovery") value.recoveryRequired = true;
    if (phase === "faulted") value.faulted = true;
    expect(getTools(value)).toEqual([]);
  },
);

test("indexed message tools retain order, shared descendants and missing-parent calls", () => {
  const tools: SnapshotTool[] = [
    {
      toolCallId: "leaf",
      parentToolCallId: "nested",
      toolName: "read",
      args: {},
      status: "settled",
    },
    { toolCallId: "other", toolName: "bash", args: {}, status: "settled" },
    {
      toolCallId: "nested",
      parentToolCallId: "missing",
      toolName: "codemode",
      args: {},
      status: "running",
    },
    ...Array.from({ length: 5000 }, (_, index) => ({
      toolCallId: `unrelated:${index}`,
      toolName: "read",
      args: {},
      status: "settled" as const,
    })),
  ];
  const index = indexTools(tools);
  expect(
    toolsForMessage(index, ["missing", "other", "nested"]).map((tool) => tool.toolCallId),
  ).toEqual(["leaf", "other", "nested"]);
  expect(toolsForMessage(index, ["unrelated:4500"])).toEqual([tools[4503]]);
  expect(toolsForMessage(index, [])).toEqual([]);
});

test("cyclic nested tool identities cannot hang a message lookup", () => {
  const tools: SnapshotTool[] = [
    {
      toolCallId: "first",
      parentToolCallId: "second",
      toolName: "codemode",
      args: {},
      status: "running",
    },
    {
      toolCallId: "second",
      parentToolCallId: "first",
      toolName: "read",
      args: {},
      status: "running",
    },
  ];
  expect(toolsForMessage(indexTools(tools), ["second", "first"])).toEqual(tools);
});

test("native ACP calls show approval, failure details, and stopped state without leaking metadata", () => {
  const state = snapshot();
  const message = (status: string) =>
    fauxAssistantMessage(
      fauxToolCall(
        "bash",
        {
          command: "echo hi",
          [HARNESS_TOOL_META_KEY]: {
            rawName: "run_command",
            status,
            description: "echo hi",
            ...(status === "error" ? { output: "denied" } : {}),
          },
        },
        { id: "test-acp" },
      ),
    );
  state.operation = {
    id: "op",
    kind: "run",
    startedAt: 0,
    status: "running",
    fromTipId: null,
    runningTools: [],
    streamingMessage: message("pending"),
  };
  const tool = () => getTools(state).find((item) => item.toolCallId === "test-acp");
  expect(tool()?.status).toBe("pending");
  state.approvals = [
    {
      id: "a",
      toolTaskId: "acp:test-acp",
      conversationId: "1",
      tool: "bash",
      reason: "run",
      mode: "workspace-write",
      revision: 0,
      status: "pending",
      networkAccess: false,
      readableRoots: [],
      writableRoots: [],
      args: {},
    },
  ];
  expect(tool()?.status).toBe("waiting");
  state.operation = null;
  state.approvals = [];
  state.transcript = [{ type: "message", id: "failed", message: message("error") }];
  expect(tool()).toMatchObject({
    status: "settled",
    isError: true,
    result: { content: [{ type: "text", text: "denied" }] },
  });
  expect(tool()?.args).toEqual({ command: "echo hi" });
  state.transcript = [{ type: "message", id: "stopped", message: message("stopped") }];
  expect(tool()?.status).toBe("stopped");
});

test("reuses historical tool objects and codemode decoding across streaming ticks", () => {
  let callsReads = 0;
  const details = {
    get calls() {
      callsReads++;
      return [{ id: 1, name: "read", args: '{"path":"a.ts"}', status: "ok" as const }];
    },
  };
  const sharedTranscript: AgentSnapshot["transcript"] = [
    {
      id: "call-proto",
      type: "message",
      message: fauxAssistantMessage(fauxToolCall("read", { path: "p.ts" }, { id: "__proto__" })),
    },
    {
      id: "code-call",
      type: "message",
      message: fauxAssistantMessage(fauxToolCall("codemode", { code: "" }, { id: "cm-1" })),
    },
    {
      id: "code-result",
      type: "message",
      message: {
        role: "toolResult",
        toolCallId: "cm-1",
        toolName: "codemode",
        content: [],
        details,
        isError: false,
        timestamp: 2,
      },
    },
  ];
  const intents = JSON.parse('{"__proto__":"Proto intent","cm-1":"Run script"}') as Record<
    string,
    string
  >;

  let firstRun: SnapshotTool[] = [];
  for (let tick = 0; tick < 20; tick++) {
    const current: AgentSnapshot = {
      configuration: {
        model: { provider: "test-provider", modelId: "test-model" },
        thinkingLevel: "off",
      },
      transcript: sharedTranscript,
      toolIntents: { ...intents },
      operation: {
        id: "run",
        kind: "run",
        status: "running",
        startedAt: 10,
        fromTipId: null,
        runningTools: [],
        streamingMessage: fauxAssistantMessage(`Token ${tick}`, { timestamp: 10 }),
      },
      lastResult: null,
      faulted: false,
    };
    const tools = getTools(current);
    if (tick === 0) {
      firstRun = tools;
      expect(tools.map((item) => item.toolCallId)).toEqual(["__proto__", "cm-1", "cm-1/c1"]);
      expect(tools[0]?.description).toBe("Proto intent");
      expect(tools[1]?.description).toBe("Run script");
    } else {
      // Every settled historical tool keeps exact object identity across streaming ticks.
      expect(tools).toHaveLength(firstRun.length);
      for (let i = 0; i < firstRun.length; i++) {
        expect(tools[i]).toBe(firstRun[i]);
      }
    }
  }
  expect(callsReads).toBe(1);

  // Appending to a new transcript array still skips re-decoding previously decoded codemode details.
  const appended: AgentSnapshot = {
    configuration: {
      model: { provider: "test-provider", modelId: "test-model" },
      thinkingLevel: "off",
    },
    transcript: [
      ...sharedTranscript,
      {
        id: "later",
        type: "message",
        message: fauxAssistantMessage("Done", { timestamp: 20 }),
      },
    ],
    operation: null,
    lastResult: null,
    faulted: false,
  };
  expect(getTools(appended).map((item) => item.toolCallId)).toEqual([
    "__proto__",
    "cm-1",
    "cm-1/c1",
  ]);
  expect(callsReads).toBe(1);
});

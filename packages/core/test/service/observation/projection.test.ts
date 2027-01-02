import { Effect } from "effect";
import { expect, test, vi } from "vite-plus/test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { ConversationView } from "@eta/agent";
import type { SnapshotResponse } from "../../../src/agent/protocol.ts";
import { copySnapshot, ObservationService } from "../../../src/service/observation/index.ts";
import type { ThreadRuntime } from "../../../src/service/runtime/index.ts";

test("ObservationService caches history-derived indexes across streaming ticks and updates streaming toolIntents & runningTools accurately", async () => {
  const systemMessage = {
    role: "system" as const,
    content: "System",
    timestamp: 1,
    toolsAdded: [
      {
        name: "bash",
        description: "Run bash",
        parameters: {
          type: "object",
          properties: {
            description: { type: "string", description: "Intent summary" },
            command: { type: "string" },
          },
          required: ["command"],
          "x-eta-tool-intent": true,
        },
      },
      {
        name: "plain",
        description: "No intent support",
        parameters: { type: "object", properties: { value: { type: "string" } } },
      },
    ],
  };

  const assistantCall = fauxAssistantMessage(
    [
      fauxToolCall("bash", { description: "List files", command: "ls -la" }, { id: "call-1" }),
      fauxToolCall(
        "bash",
        { description: "Proto intent", command: "echo hi" },
        { id: "__proto__" },
      ),
    ],
    { stopReason: "toolUse", timestamp: 2 },
  );

  const initialEntries = [
    { id: 1, conversationId: 1, model: [systemMessage] },
    { id: 2, conversationId: 1, model: [assistantCall] },
  ];

  let listener: ((change: { kind: "value"; value: ConversationView }) => void) | undefined;
  const initialView = {
    docs: {
      "pi.live": {
        run: { inputs: [10], taskId: 100 },
        tools: [{ callId: "call-1", taskId: 200, name: "bash", status: "running" }],
      },
    },
    entries: initialEntries,
  } as unknown as ConversationView;

  const runtime = {
    conversation: {
      id: 1,
      watch: async () => ({
        value: initialView,
        start: (cb: (change: { kind: "value"; value: ConversationView }) => void) => {
          listener = cb;
        },
        stop: async () => {},
      }),
    },
    storage: { scanSubmissions: async () => ({ items: [] }) },
    ref: { metadata: { createdAt: 100 } },
    harness: { snapshot: async () => undefined },
    approvals: { list: async () => [], history: async () => [] },
    questions: { list: () => [] },
    sandbox: async () => ({ mode: "workspace-write" }),
    subagents: { list: async () => [] },
    watches: new Set(),
    changes: new Set(),
  } as unknown as ThreadRuntime;

  const observation = await Effect.runPromise(
    Effect.provide(ObservationService, ObservationService.layer),
  );

  const snapshots: SnapshotResponse[] = [];
  let streamError: Error | undefined;
  let waitResolve: (() => void) | undefined;
  let waitReject: ((error: Error) => void) | undefined;
  const waitForCount = (count: number) =>
    new Promise<void>((resolve, reject) => {
      if (streamError) {
        reject(streamError);
        return;
      }
      if (snapshots.length >= count) {
        resolve();
        return;
      }
      waitResolve = () => {
        if (snapshots.length >= count) {
          waitResolve = undefined;
          waitReject = undefined;
          resolve();
        }
      };
      waitReject = (error) => {
        waitResolve = undefined;
        waitReject = undefined;
        reject(error);
      };
    });

  const stop = await Effect.runPromise(
    observation.subscribe(
      runtime,
      (value) => {
        snapshots.push(value);
        waitResolve?.();
      },
      (message) => {
        streamError = new Error(message);
        waitReject?.(streamError);
      },
    ),
  );

  try {
    await waitForCount(1);
    const first = snapshots[0]!;
    expect(first.snapshot.operation?.runningTools[0]).toMatchObject({
      toolCallId: "call-1",
      toolName: "bash",
      args: { description: "List files", command: "ls -la" },
    });
    expect(first.snapshot.toolIntents).toMatchObject({ "call-1": "List files" });
    expect(Object.hasOwn(first.snapshot.toolIntents!, "__proto__")).toBe(true);
    expect(first.snapshot.toolIntents!["__proto__"]).toBe("Proto intent");
    const baseTokens = first.contextTokens;
    expect(baseTokens).toBeGreaterThan(0);

    // Pure streaming tick with unchanged entries: streams a new tool call AND overrides call-1 with a non-intent tool.
    listener?.({
      kind: "value",
      value: {
        docs: {
          "pi.live": {
            run: { inputs: [10], taskId: 100 },
            generation: {
              message: {
                role: "assistant",
                content: [
                  {
                    type: "toolCall",
                    id: "call-1",
                    name: "plain",
                    arguments: { value: "override" },
                  },
                  {
                    type: "toolCall",
                    id: "call-stream",
                    name: "bash",
                    arguments: { description: "Run tests", command: "vp test" },
                  },
                ],
                timestamp: 3,
              },
            },
          },
        },
        entries: initialEntries,
      } as unknown as ConversationView,
    });
    await waitForCount(2);
    const second = snapshots[1]!;
    expect(second.contextTokens).toBe(baseTokens);
    expect(second.snapshot.toolIntents!["call-1"]).toBeUndefined();
    expect(second.snapshot.toolIntents!["call-stream"]).toBe("Run tests");
    expect(second.snapshot.toolIntents!["__proto__"]).toBe("Proto intent");

    // Appending a new history entry invalidates the cached contextTokens.
    listener?.({
      kind: "value",
      value: {
        docs: {},
        entries: [
          ...initialEntries,
          {
            id: 3,
            conversationId: 1,
            model: [
              {
                role: "user",
                content: [{ type: "text", text: "x".repeat(400) }],
                timestamp: 4,
              },
            ],
          },
        ],
      } as unknown as ConversationView,
    });
    await waitForCount(3);
    expect(snapshots[2]!.contextTokens).toBeGreaterThan(baseTokens);
  } finally {
    stop();
  }
});

test("copySnapshot matches JSON semantics for Date/toJSON, functions, symbols, and non-finite numbers", () => {
  const input = {
    when: new Date("2027-01-02T00:00:00.000Z"),
    custom: { toJSON: () => ({ ok: true, count: Number.POSITIVE_INFINITY }) },
    omittedToJson: { toJSON: () => undefined },
    fn: () => "skip",
    sym: Symbol("skip"),
    nan: Number.NaN,
    arr: [1, undefined, () => "x", Symbol("y"), Number.NEGATIVE_INFINITY, new Date(0)],
  };

  const copied = copySnapshot(input);
  expect(copied).toEqual({
    when: "2027-01-02T00:00:00.000Z",
    custom: { ok: true, count: null },
    nan: null,
    arr: [1, null, null, null, null, "1970-01-01T00:00:00.000Z"],
  });
  // Structured-clone safe for Electron IPC.
  expect(structuredClone(copied)).toEqual(copied);
});

test("ObservationService.subscribe stops watching and isolates throwing onError on storage watch errors", async () => {
  let listener: ((change: { kind: "error"; error: Error }) => Promise<void>) | undefined;
  const watchStop = vi.fn(async () => {});
  const runtime = {
    conversation: {
      id: 1,
      watch: async () => ({
        value: { docs: {}, entries: [] } as unknown as ConversationView,
        start: (cb: (change: { kind: "error"; error: Error }) => Promise<void>) => {
          listener = cb;
        },
        stop: watchStop,
      }),
    },
    storage: { scanSubmissions: async () => ({ items: [] }) },
    ref: { metadata: { createdAt: 100 } },
    harness: { snapshot: async () => undefined },
    approvals: { list: async () => [], history: async () => [] },
    questions: { list: () => [] },
    sandbox: async () => ({ mode: "workspace-write" }),
    subagents: { list: async () => [] },
    watches: new Set(),
    changes: new Set(),
  } as unknown as ThreadRuntime;

  const observation = await Effect.runPromise(
    Effect.provide(ObservationService, ObservationService.layer),
  );
  const errors: string[] = [];
  await Effect.runPromise(
    observation.subscribe(
      runtime,
      () => {},
      (message) => {
        errors.push(message);
        throw new Error("consumer error handler threw");
      },
    ),
  );

  expect(runtime.watches.size).toBe(1);
  expect(runtime.changes.size).toBe(1);

  await expect(
    listener!({ kind: "error", error: new Error("storage watch failed") }),
  ).resolves.toBeUndefined();
  expect(errors).toEqual(["Error: storage watch failed"]);
  expect(runtime.watches.size).toBe(0);
  expect(runtime.changes.size).toBe(0);
  expect(watchStop).toHaveBeenCalledOnce();
});

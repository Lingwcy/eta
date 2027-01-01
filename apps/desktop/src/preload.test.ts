import { beforeEach, expect, test, vi } from "vite-plus/test";
import type { AgentEvent, DesktopBridge } from "./bridge.ts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionResponse } from "@eta/core/agent/protocol";
import type { ImageAttachment } from "@eta/core/images/types";
import { BotStore } from "../../bot/src/store.ts";
import { ThreadAgentClient } from "../renderer/src/agent/client.ts";
import { DraftThread } from "../renderer/src/agent/draft-thread.ts";

const transport = vi.hoisted(() => ({
  invoke: vi.fn(),
  send: vi.fn(),
  getPathForFile: vi.fn(),
  events: new Set<(event: unknown, payload: unknown) => void>(),
  expose: vi.fn(),
}));
vi.mock("electron", () => ({
  contextBridge: { exposeInMainWorld: transport.expose },
  webUtils: { getPathForFile: transport.getPathForFile },
  ipcRenderer: {
    invoke: transport.invoke,
    send: transport.send,
    on: (_name: string, listener: (event: unknown, payload: unknown) => void) => {
      transport.events.add(listener);
    },
    removeListener: (_name: string, listener: (event: unknown, payload: unknown) => void) => {
      transport.events.delete(listener);
    },
  },
}));
let bridge: DesktopBridge;
beforeEach(async () => {
  vi.resetModules();
  transport.events.clear();
  transport.invoke.mockReset();
  transport.send.mockClear();
  transport.getPathForFile.mockReset();
  transport.expose.mockClear();
  await import("./preload.ts");
  bridge = transport.expose.mock.calls[0]![1] as DesktopBridge;
});
test("independent subscriptions survive another listener unsubscribing, and ignore old epochs", () => {
  const first: AgentEvent[] = [];
  const second: AgentEvent[] = [];
  const off1 = bridge.subscribe("thread", (event) => first.push(event));
  const off2 = bridge.subscribe("thread", (event) => second.push(event));
  const token1 = transport.send.mock.calls[0]![2];
  const token2 = transport.send.mock.calls[1]![2];
  expect(token1).not.toBe(token2);
  const event: AgentEvent = { type: "error", message: "current event" };
  const emit = (subscriptionId: unknown) => {
    for (const listener of transport.events)
      listener({}, { sessionId: "thread", subscriptionId, event });
  };
  emit(token1);
  expect(first).toEqual([event]);
  expect(second).toEqual([]);
  off1();
  emit(token1);
  emit(token2);
  expect(first).toEqual([event]);
  expect(second).toEqual([event]);
  expect(transport.send.mock.calls.at(-1)).toEqual(["agent:unwatch", token1]);
  off2();
  expect(transport.events.size).toBe(0);
});

test("invoke decodes success values and preserves domain error metadata", async () => {
  transport.invoke.mockResolvedValueOnce({ ok: true, value: { id: "thread" } });
  await expect(bridge.openThread("thread")).resolves.toEqual({ id: "thread" });
  transport.invoke.mockResolvedValueOnce({
    ok: false,
    error: { code: "Busy", message: "Workspace busy", retryable: true },
  });
  await expect(bridge.submit("thread", "Hello")).rejects.toMatchObject({
    code: "Busy",
    retryable: true,
    message: "Workspace busy",
  });
});

test("initial thread reads return the error DTO without throwing across contextBridge", async () => {
  const reply = { ok: false, error: { code: "BotRequestFailed", message: "502", retryable: true } };
  transport.invoke.mockResolvedValueOnce(reply);
  await expect(bridge.openThreadReply!("thread")).resolves.toEqual(reply);
  expect(transport.invoke).toHaveBeenLastCalledWith("eta:command", { type: "open", id: "thread" });
});

const opened: SessionResponse = {
  id: "thread",
  model: {
    provider: "test",
    id: "one",
    name: "One",
    contextWindow: 10000,
    thinkingLevels: ["off"],
  },
  contextTokens: 0,
  snapshot: {
    configuration: { model: { provider: "test", modelId: "one" }, thinkingLevel: "off" },
    transcript: [],
    operation: null,
    lastResult: null,
    faulted: false,
  },
};

test.each([
  { kind: "client", dto: true, definite: false, ipc: "none" },
  { kind: "draft", dto: true, definite: false, ipc: "none" },
  { kind: "client", dto: false, definite: false, ipc: "none" },
  { kind: "draft", dto: false, definite: false, ipc: "none" },
  { kind: "client", dto: true, definite: true, ipc: "none" },
  { kind: "draft", dto: true, definite: true, ipc: "none" },
  { kind: "client", dto: true, definite: false, ipc: "before" },
  { kind: "draft", dto: true, definite: false, ipc: "before" },
  { kind: "client", dto: true, definite: false, ipc: "after" },
  { kind: "draft", dto: true, definite: false, ipc: "after" },
])(
  "$kind submission crosses the reply boundary (DTO=$dto, definite=$definite, IPC=$ipc)",
  async ({ kind, dto, definite, ipc }) => {
    const root = await mkdtemp(join(tmpdir(), "eta-submit-reply-"));
    const store = new BotStore(join(root, "bot.sqlite"));
    const requestIds: string[] = [];
    let executions = 0;
    const admission = { operationId: "run", kind: "run" as const, startedAt: 1 };
    transport.invoke.mockImplementation(
      async (
        _channel: string,
        command: {
          type: string;
          id?: string;
          prompt?: string;
          images?: readonly ImageAttachment[];
          requestId?: string;
        },
      ) => {
        if (command.type === "open" || command.type === "create")
          return { ok: true, value: opened };
        if (command.type !== "submit") throw new Error("Unexpected command");
        const requestId = command.requestId!;
        requestIds.push(requestId);
        if (ipc === "before" && requestIds.length === 1) throw new Error("Controlled failure");
        // A definite rejection never reaches admission; an unknown outcome has already committed.
        const value =
          definite && requestIds.length === 1
            ? undefined
            : await store.request(
                "messages:" + command.id,
                requestId,
                JSON.stringify({ prompt: command.prompt, images: command.images }),
                async () => {
                  executions++;
                  return admission;
                },
              );
        // The receipt is committed, but Electron never delivers a reply DTO.
        if (ipc === "after" && requestIds.length === 1) throw new Error("Controlled failure");
        if (requestIds.length === 1)
          return {
            ok: false,
            error: {
              code: definite ? "Forbidden" : "BotRequestFailed",
              message: "Controlled failure",
              retryable: !definite,
            },
          };
        return { ok: true, value };
      },
    );
    // This models contextBridge's message-only rejected Error, not native Electron itself.
    const legacySubmit = vi.fn(async (...args: Parameters<DesktopBridge["submit"]>) => {
      try {
        return await bridge.submit(...args);
      } catch (error) {
        throw new Error(error instanceof Error ? error.message : String(error));
      }
    });
    const renderer = {
      ...bridge,
      submit: legacySubmit,
      submitReply:
        dto && bridge.submitReply
          ? async (...args: Parameters<DesktopBridge["submit"]>) =>
              structuredClone(await bridge.submitReply!(...args))
          : undefined,
    };
    const client = new ThreadAgentClient(renderer);
    const draft = new DraftThread("draft-key", renderer);
    const images = [
      { type: "image" as const, data: "aGVsbG8=", mimeType: "image/png", name: "shot.png" },
    ];
    const send =
      kind === "client"
        ? () => client.submit("Hello", structuredClone(images))
        : () => draft.submit("workspace", "Hello", structuredClone(images));
    try {
      if (kind === "client") await client.connect("thread");
      await expect(send()).rejects.toThrow("Controlled failure");
      expect(requestIds).toHaveLength(1);
      expect(executions).toBe(definite || ipc === "before" ? 0 : 1);
      await send();
      expect(requestIds).toHaveLength(2);
      if (dto && !definite) expect(requestIds[1]).toBe(requestIds[0]);
      else expect(requestIds[1]).not.toBe(requestIds[0]);
      expect(executions).toBe(dto || definite ? 1 : 2);
      expect(legacySubmit).toHaveBeenCalledTimes(dto ? 0 : 2);
      if (kind === "client") {
        const subscriptionId = transport.send.mock.calls.find(
          ([channel]) => channel === "agent:watch",
        )![2];
        for (const listener of transport.events)
          listener(
            {},
            {
              sessionId: "thread",
              subscriptionId,
              event: {
                type: "snapshot",
                value: {
                  snapshot: {
                    ...opened.snapshot,
                    lastResult: {
                      ...admission,
                      endedAt: 2,
                      status: "completed",
                      fromTipId: null,
                      tipId: null,
                    },
                  },
                  contextTokens: 0,
                },
              },
            },
          );
      }
      // Once an attempt succeeds, the next identical message is intentionally new work.
      await send();
      expect(requestIds[2]).not.toBe(requestIds[1]);
      expect(executions).toBe(dto || definite ? 2 : 3);
    } finally {
      client.dispose();
      await store.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("library listeners receive only the credential-change reason, not Electron events", () => {
  const listener = vi.fn();
  const off = bridge.subscribeLibrary(listener);
  const emit = (payload: unknown) => {
    for (const callback of transport.events) callback({ privateEvent: true }, payload);
  };
  emit("credentials");
  emit({ privateValue: "must-not-cross" });
  expect(listener.mock.calls).toEqual([["credentials"], [undefined]]);
  off();
  expect(transport.events.size).toBe(0);
});

test("terminal bridge invokes terminal:command, forwards fire-and-forget I/O, and cleans up event listeners", async () => {
  const session = {
    terminalId: "term-1",
    tabId: "tab-1",
    targetKind: "local" as const,
    shell: "/bin/zsh",
    cwd: "/tmp",
    status: "running" as const,
  };
  transport.invoke.mockResolvedValueOnce({ ok: true, value: session });
  await expect(
    bridge.terminal({
      type: "create",
      terminalId: "term-1",
      tabId: "tab-1",
      cols: 80,
      rows: 24,
      target: { kind: "local-home" },
    }),
  ).resolves.toEqual(session);
  expect(transport.invoke).toHaveBeenLastCalledWith("terminal:command", {
    type: "create",
    terminalId: "term-1",
    tabId: "tab-1",
    cols: 80,
    rows: 24,
    target: { kind: "local-home" },
  });

  transport.invoke.mockResolvedValueOnce({
    ok: false,
    error: { code: "WorkspaceUnavailable", message: "Cloud unsupported", retryable: true },
  });
  await expect(bridge.terminal({ type: "kill", terminalId: "term-1" })).rejects.toMatchObject({
    code: "WorkspaceUnavailable",
    retryable: true,
    message: "Cloud unsupported",
  });

  bridge.terminalWrite("term-1", "ls\n");
  bridge.terminalResize("term-1", 120, 40);
  bridge.terminalAck("term-1", 5000);
  expect(transport.send.mock.calls).toEqual([
    ["terminal:write", "term-1", "ls\n"],
    ["terminal:resize", "term-1", 120, 40],
    ["terminal:ack", "term-1", 5000],
  ]);

  const received: unknown[] = [];
  const off = bridge.subscribeTerminal((event) => received.push(event));
  const payload = { type: "data", terminalId: "term-1", data: "hi" };
  for (const callback of transport.events) callback({ privateEvent: true }, payload);
  expect(received).toEqual([payload]);
  off();
  expect(transport.events.size).toBe(0);
});

test("composer context and attachment bridge methods invoke expected IPC channels and handle webUtils safely", async () => {
  const searchResult = {
    status: "ready" as const,
    items: [{ path: "src/app.ts", name: "app.ts", kind: "file" as const }],
    truncated: false,
  };
  transport.invoke.mockResolvedValueOnce({ ok: true, value: searchResult });
  await expect(
    bridge.searchWorkspaceFiles!({ workspaceId: "ws-1", query: "app", limit: 20 }),
  ).resolves.toEqual(searchResult);
  expect(transport.invoke).toHaveBeenLastCalledWith("eta:command", {
    type: "search-workspace-files",
    input: { workspaceId: "ws-1", query: "app", limit: 20 },
  });

  const attachmentResult = {
    status: "ready" as const,
    kind: "text" as const,
    name: "notes.md",
    content: "hello",
    truncated: false,
    totalLines: 1,
    size: 5,
  };
  transport.invoke.mockResolvedValueOnce({ ok: true, value: attachmentResult });
  await expect(
    bridge.prepareAttachment!({ source: { path: "/tmp/notes.md" }, workspaceId: "ws-1" }),
  ).resolves.toEqual(attachmentResult);
  expect(transport.invoke).toHaveBeenLastCalledWith("eta:command", {
    type: "prepare-attachment",
    input: { source: { path: "/tmp/notes.md" }, workspaceId: "ws-1" },
  });

  transport.invoke.mockResolvedValueOnce({ ok: true, value: ["/tmp/a.ts", "/tmp/b.pdf"] });
  await expect(bridge.chooseFiles!({ cwd: "/repo", multiple: true })).resolves.toEqual([
    "/tmp/a.ts",
    "/tmp/b.pdf",
  ]);
  expect(transport.invoke).toHaveBeenLastCalledWith("eta:choose-files", {
    cwd: "/repo",
    multiple: true,
  });

  transport.invoke.mockResolvedValueOnce({ ok: true, value: ["/tmp/copied.txt"] });
  await expect(bridge.readClipboardFiles!()).resolves.toEqual(["/tmp/copied.txt"]);
  expect(transport.invoke).toHaveBeenLastCalledWith("eta:read-clipboard-files");

  const fakeFile = {} as File;
  transport.getPathForFile.mockReturnValueOnce("/Users/alice/file.ts");
  expect(bridge.getPathForFile!(fakeFile)).toBe("/Users/alice/file.ts");
  transport.getPathForFile.mockReturnValueOnce("");
  expect(bridge.getPathForFile!(fakeFile)).toBeNull();
  transport.getPathForFile.mockImplementationOnce(() => {
    throw new Error("not backed by disk");
  });
  expect(bridge.getPathForFile!(fakeFile)).toBeNull();
});

test("subscribe reconstructs snapshot-delta IPC events into full snapshot events and rejects sequence gaps", () => {
  const received: AgentEvent[] = [];
  const off = bridge.subscribe("thread-delta", (event) => received.push(event));
  const subscriptionId = transport.send.mock.calls.at(-1)![2];
  const emit = (event: unknown) => {
    for (const listener of transport.events)
      listener({}, { sessionId: "thread-delta", subscriptionId, event });
  };

  const entry1 = {
    id: "1:0",
    type: "message" as const,
    message: { role: "user" as const, content: "hello", timestamp: 1 },
  };
  const entry2 = {
    id: "2:0",
    type: "message" as const,
    message: {
      role: "assistant" as const,
      content: [{ type: "text" as const, text: "world" }],
      timestamp: 2,
    },
  };
  const baseSnapshot = {
    contextTokens: 12,
    snapshot: {
      ...opened.snapshot,
      transcript: [entry1],
    },
  };

  emit({ type: "snapshot", value: baseSnapshot });
  emit({
    type: "snapshot-delta",
    value: {
      version: 1,
      base: 0,
      revision: 1,
      contextTokens: 24,
      snapshot: {
        ...opened.snapshot,
        faulted: true,
      },
      transcript: {
        prefix: 1,
        suffix: 0,
        insert: [entry2],
      },
    },
  });

  expect(received).toHaveLength(2);
  expect(received[0]).toEqual({ type: "snapshot", value: baseSnapshot });
  expect(received[1]).toEqual({
    type: "snapshot",
    value: {
      contextTokens: 24,
      snapshot: {
        ...opened.snapshot,
        faulted: true,
        transcript: [entry1, entry2],
      },
    },
  });
  // Unchanged prefix entry keeps object identity across delta reconstruction.
  if (received[1]?.type === "snapshot") {
    expect(received[1].value.snapshot.transcript[0]).toBe(entry1);
  }

  // No-op transcript delta (pure streaming tick) preserves the transcript array reference itself.
  const beforeNoopTranscript =
    received[1]?.type === "snapshot" ? received[1].value.snapshot.transcript : undefined;
  emit({
    type: "snapshot-delta",
    value: {
      version: 1,
      base: 1,
      revision: 2,
      contextTokens: 25,
      snapshot: {
        ...opened.snapshot,
        faulted: false,
      },
      transcript: {
        prefix: 2,
        suffix: 0,
        insert: [],
      },
    },
  });
  expect(received).toHaveLength(3);
  if (received[2]?.type === "snapshot") {
    expect(received[2].value.snapshot.transcript).toBe(beforeNoopTranscript);
  }

  // Out-of-sequence delta reports an error instead of corrupting transcript state.
  emit({
    type: "snapshot-delta",
    value: {
      version: 1,
      base: 99,
      revision: 100,
      contextTokens: 30,
      snapshot: opened.snapshot,
      transcript: { prefix: 0, suffix: 0, insert: [] },
    },
  });
  expect(received[3]).toEqual({
    type: "error",
    message: "Snapshot delta sequence is out of sync.",
  });

  off();
});

test("custom provider bridge methods invoke eta:command with expected payloads", async () => {
  const summary = {
    id: "relay",
    name: "Relay",
    wireApi: "openai-responses" as const,
    baseUrl: "https://relay.example.com/v1",
    hasApiKey: true,
    keyOptional: false,
    headers: [],
    modelDiscovery: true,
    manualModels: [],
    discoveredModels: [],
    availableModelCount: 0,
  };
  transport.invoke
    .mockResolvedValueOnce({ ok: true, value: summary })
    .mockResolvedValueOnce({ ok: true, value: { ok: true, discoveredModels: [] } })
    .mockResolvedValueOnce({ ok: true, value: summary })
    .mockResolvedValueOnce({ ok: true, value: undefined });

  const saveInput = {
    name: "Relay",
    wireApi: "openai-responses" as const,
    baseUrl: "https://relay.example.com/v1",
    apiKey: "sk-test",
  };
  await expect(bridge.saveCustomProvider(saveInput)).resolves.toEqual(summary);
  expect(transport.invoke).toHaveBeenNthCalledWith(1, "eta:command", {
    type: "custom-provider-save",
    input: saveInput,
  });

  const testInput = {
    wireApi: "openai-responses" as const,
    baseUrl: "https://relay.example.com/v1",
    mode: "discover" as const,
  };
  await expect(bridge.testCustomProvider(testInput)).resolves.toEqual({
    ok: true,
    discoveredModels: [],
  });
  expect(transport.invoke).toHaveBeenNthCalledWith(2, "eta:command", {
    type: "custom-provider-test",
    input: testInput,
  });

  await expect(bridge.refreshCustomProvider("relay")).resolves.toEqual(summary);
  expect(transport.invoke).toHaveBeenNthCalledWith(3, "eta:command", {
    type: "custom-provider-refresh",
    id: "relay",
  });

  await expect(bridge.deleteCustomProvider("relay")).resolves.toBeUndefined();
  expect(transport.invoke).toHaveBeenNthCalledWith(4, "eta:command", {
    type: "custom-provider-delete",
    id: "relay",
  });
});

test("notification preload bridge invokes eta:notify, reports active thread, and filters open-thread events", async () => {
  const payload = {
    eventKey: "run:t1:op1:completed",
    threadId: "t1",
    kind: "completed" as const,
    title: "Chat",
    body: "Done",
  };
  transport.invoke.mockResolvedValueOnce({ ok: true, value: { delivered: true } });
  await expect(bridge.notifyThread!(payload)).resolves.toEqual({ delivered: true });
  expect(transport.invoke).toHaveBeenLastCalledWith("eta:notify", payload);

  bridge.setActiveThread!("t1");
  bridge.setActiveThread!(null);
  expect(transport.send).toHaveBeenNthCalledWith(1, "eta:active-thread", "t1");
  expect(transport.send).toHaveBeenNthCalledWith(2, "eta:active-thread", null);

  const openedThreads: string[] = [];
  const off = bridge.subscribeOpenThread!((threadId) => openedThreads.push(threadId));
  for (const listener of transport.events) {
    listener({}, "");
    listener({}, 42);
    listener({}, "t1");
  }
  expect(openedThreads).toEqual(["t1"]);
  off();
  expect(transport.events.size).toBe(0);
});

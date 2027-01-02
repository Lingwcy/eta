import { afterEach, expect, test, vi } from "vite-plus/test";
import { ipcMain } from "electron";
import type { DesktopApplication } from "../bootstrap.ts";
import type { SnapshotResponse } from "@eta/core/agent/protocol";
import { createAgentSubscriptions } from "./subscriptions.ts";

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return { ipcMain: new EventEmitter() };
});

afterEach(() => ipcMain.removeAllListeners());

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const snapshot: SnapshotResponse = {
  contextTokens: 0,
  snapshot: {
    configuration: { model: { provider: "test", modelId: "test" }, thinkingLevel: "off" },
    transcript: [],
    operation: null,
    lastResult: null,
    faulted: false,
  },
};

const sender = (id: number) => ({ id, isDestroyed: () => false, send: vi.fn() });
const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

test("unwatch during asynchronous setup cleans the late subscription without delivering snapshots", async () => {
  const pending = deferred<() => void>();
  let observe: Parameters<DesktopApplication["subscribe"]>[1] | undefined;
  const unsubscribe = vi.fn();
  const subscriptions = createAgentSubscriptions(() => ({
    subscribe: async (_id, next) => {
      observe = next;
      return pending.promise;
    },
  }));
  const contents = sender(1);
  ipcMain.emit("agent:watch", { sender: contents }, "thread", "subscription");
  await flush();
  ipcMain.emit("agent:unwatch", { sender: contents }, "subscription");
  observe?.(snapshot);
  pending.resolve(unsubscribe);
  await flush();
  expect(contents.send).not.toHaveBeenCalled();
  expect(unsubscribe).toHaveBeenCalledOnce();
  subscriptions.dispose();
});

test("reusing a subscription id rejects the previous stream's snapshots and cleanup", async () => {
  const requests: {
    next: Parameters<DesktopApplication["subscribe"]>[1];
    pending: ReturnType<typeof deferred<() => void>>;
  }[] = [];
  const subscriptions = createAgentSubscriptions(() => ({
    subscribe: async (_id, next) => {
      const pending = deferred<() => void>();
      requests.push({ next, pending });
      return pending.promise;
    },
  }));
  const contents = sender(1);
  ipcMain.emit("agent:watch", { sender: contents }, "old-thread", "subscription");
  await flush();
  ipcMain.emit("agent:unwatch", { sender: contents }, "subscription");
  ipcMain.emit("agent:watch", { sender: contents }, "new-thread", "subscription");
  await flush();
  requests[0]!.next(snapshot);
  requests[1]!.next(snapshot);
  expect(contents.send.mock.calls).toEqual([
    [
      "agent:event",
      {
        sessionId: "new-thread",
        subscriptionId: "subscription",
        event: { type: "snapshot", value: snapshot },
      },
    ],
  ]);
  const oldUnsubscribe = vi.fn();
  const newUnsubscribe = vi.fn();
  requests[0]!.pending.resolve(oldUnsubscribe);
  requests[1]!.pending.resolve(newUnsubscribe);
  await flush();
  expect(oldUnsubscribe).toHaveBeenCalledOnce();
  expect(newUnsubscribe).not.toHaveBeenCalled();
  subscriptions.disposeWindow(contents.id);
  expect(newUnsubscribe).toHaveBeenCalledOnce();
  subscriptions.dispose();
});

test("window cleanup leaves other windows' independent subscriptions active", async () => {
  const unsubscribed: string[] = [];
  const streams = new Map<string, Parameters<DesktopApplication["subscribe"]>[1]>();
  const subscriptions = createAgentSubscriptions(() => ({
    subscribe: async (id, next) => {
      streams.set(id, next);
      return () => {
        unsubscribed.push(id);
      };
    },
  }));
  const first = sender(1);
  const second = sender(2);
  ipcMain.emit("agent:watch", { sender: first }, "first", "same-id");
  ipcMain.emit("agent:watch", { sender: second }, "second", "same-id");
  await flush();
  subscriptions.disposeWindow(1);
  streams.get("first")?.(snapshot);
  streams.get("second")?.(snapshot);
  expect(unsubscribed).toEqual(["first"]);
  expect(first.send).not.toHaveBeenCalled();
  expect(second.send).toHaveBeenCalledWith("agent:event", {
    sessionId: "second",
    subscriptionId: "same-id",
    event: { type: "snapshot", value: snapshot },
  });
  subscriptions.dispose();
  expect(unsubscribed).toEqual(["first", "second"]);
});

test("late failure from a cancelled watch cannot tear down its replacement", async () => {
  const pending = deferred<() => void>();
  let replacement: Parameters<DesktopApplication["subscribe"]>[1] | undefined;
  let calls = 0;
  const unsubscribe = vi.fn();
  const subscriptions = createAgentSubscriptions(() => ({
    subscribe: async (_id, next) => {
      if (++calls === 1) return pending.promise;
      replacement = next;
      return unsubscribe;
    },
  }));
  const contents = sender(1);
  ipcMain.emit("agent:watch", { sender: contents }, "old", "subscription");
  await flush();
  ipcMain.emit("agent:unwatch", { sender: contents }, "subscription");
  ipcMain.emit("agent:watch", { sender: contents }, "new", "subscription");
  await flush();
  pending.reject(new Error("Old setup failed"));
  await flush();
  replacement?.(snapshot);
  expect(unsubscribe).not.toHaveBeenCalled();
  expect(contents.send.mock.calls).toEqual([
    [
      "agent:event",
      {
        sessionId: "new",
        subscriptionId: "subscription",
        event: { type: "snapshot", value: snapshot },
      },
    ],
  ]);
  subscriptions.dispose();
  expect(unsubscribe).toHaveBeenCalledOnce();
});

test("coalesces same-window watches for the same thread, replays latest snapshot to late joiners, and emits zero-stringify deltas", async () => {
  const stringifySpy = vi.spyOn(JSON, "stringify");
  let subscribeCalls = 0;
  let emitSnapshot: Parameters<DesktopApplication["subscribe"]>[1] | undefined;
  const unsubscribe = vi.fn();
  const subscriptions = createAgentSubscriptions(() => ({
    subscribe: async (_id, next) => {
      subscribeCalls++;
      emitSnapshot = next;
      return unsubscribe;
    },
  }));
  const contents = sender(1);
  const largeImage = "x".repeat(64 * 1024);
  const entry1 = {
    id: "1:0",
    type: "message" as const,
    message: {
      role: "user" as const,
      content: [{ type: "image" as const, data: largeImage, mimeType: "image/png" }],
      timestamp: 1,
    },
  };
  const snap1: SnapshotResponse = {
    ...snapshot,
    contextTokens: 10,
    snapshot: { ...snapshot.snapshot, transcript: [entry1] },
  };
  const entry2 = {
    id: "2:0",
    type: "message" as const,
    message: {
      role: "user" as const,
      content: [{ type: "text" as const, text: "Follow up" }],
      timestamp: 2,
    },
  };
  const snap2: SnapshotResponse = {
    ...snapshot,
    contextTokens: 20,
    snapshot: { ...snapshot.snapshot, transcript: [entry1, entry2] },
  };

  ipcMain.emit("agent:watch", { sender: contents }, "thread-1", "sub-a");
  ipcMain.emit("agent:watch", { sender: contents }, "thread-1", "sub-b");
  await flush();
  expect(subscribeCalls).toBe(1);

  void emitSnapshot?.(snap1);
  expect(contents.send.mock.calls).toEqual([
    [
      "agent:event",
      { sessionId: "thread-1", subscriptionId: "sub-a", event: { type: "snapshot", value: snap1 } },
    ],
    [
      "agent:event",
      { sessionId: "thread-1", subscriptionId: "sub-b", event: { type: "snapshot", value: snap1 } },
    ],
  ]);

  // Late joiner gets an immediate full snapshot baseline without opening another upstream stream.
  contents.send.mockClear();
  ipcMain.emit("agent:watch", { sender: contents }, "thread-1", "sub-c");
  await flush();
  expect(subscribeCalls).toBe(1);
  expect(contents.send.mock.calls).toEqual([
    [
      "agent:event",
      { sessionId: "thread-1", subscriptionId: "sub-c", event: { type: "snapshot", value: snap1 } },
    ],
  ]);

  // Subsequent upstream update sends compact snapshot-delta with unchanged prefix=1 and zero JSON.stringify calls.
  contents.send.mockClear();
  stringifySpy.mockClear();
  void emitSnapshot?.(snap2);
  expect(stringifySpy).not.toHaveBeenCalled();
  expect(contents.send.mock.calls).toHaveLength(3);
  for (const [, payload] of contents.send.mock.calls) {
    expect(payload.event.type).toBe("snapshot-delta");
    expect(payload.event.value.base).toBe(0);
    expect(payload.event.value.revision).toBe(1);
    expect(payload.event.value.contextTokens).toBe(20);
    expect(payload.event.value.transcript).toEqual({
      prefix: 1,
      suffix: 0,
      insert: [entry2],
    });
  }

  // Unwatching two of three subscribers leaves the shared upstream subscription alive.
  ipcMain.emit("agent:unwatch", { sender: contents }, "sub-a");
  ipcMain.emit("agent:unwatch", { sender: contents }, "sub-b");
  expect(unsubscribe).not.toHaveBeenCalled();

  // Unwatching the last subscriber tears down the upstream subscription.
  ipcMain.emit("agent:unwatch", { sender: contents }, "sub-c");
  expect(unsubscribe).toHaveBeenCalledOnce();

  stringifySpy.mockRestore();
  subscriptions.dispose();
});

test("dispose detaches ipcMain listeners, ignores destroyed senders, and isolates throwing unsubscribe hooks", async () => {
  const subscribe = vi.fn(async (id: string) => {
    if (id === "throws-on-close") {
      return () => {
        throw new Error("upstream teardown error");
      };
    }
    return secondUnsub;
  });
  const secondUnsub = vi.fn();
  const subscriptions = createAgentSubscriptions(() => ({ subscribe }));

  // Destroyed sender must not open an upstream subscription or throw on invalid input.
  const destroyed = { id: 9, isDestroyed: () => true, send: vi.fn() };
  ipcMain.emit("agent:watch", { sender: destroyed }, "thread-ignored", "sub-ignored");
  ipcMain.emit("agent:watch", { sender: destroyed }, "", "sub-invalid");
  await flush();
  expect(subscribe).not.toHaveBeenCalled();
  expect(destroyed.send).not.toHaveBeenCalled();

  // One throwing unsubscribe during dispose() must not prevent tearing down remaining streams.
  const w1 = sender(1);
  const w2 = sender(2);
  ipcMain.emit("agent:watch", { sender: w1 }, "throws-on-close", "sub-1");
  ipcMain.emit("agent:watch", { sender: w2 }, "healthy", "sub-2");
  await flush();
  expect(() => subscriptions.dispose()).not.toThrow();
  expect(secondUnsub).toHaveBeenCalledOnce();

  // After dispose(), ipcMain listeners are detached so new watch events do not invoke subscribe.
  subscribe.mockClear();
  ipcMain.emit("agent:watch", { sender: w2 }, "after-dispose", "sub-3");
  await flush();
  expect(subscribe).not.toHaveBeenCalled();
});

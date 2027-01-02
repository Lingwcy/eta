import { expect, test, vi } from "vite-plus/test";
import type { CoreClient } from "@eta/core";
import type { SnapshotResponse } from "@eta/core/agent/protocol";
import { createHttpApp } from "./http.ts";
import type { BotConfig } from "./config.ts";
import type { BotController } from "./controller.ts";
import type { BotProjects } from "./projects.ts";
import type { BotStore } from "./store.ts";

function createSseTestApp(subscribe: CoreClient["subscribe"]) {
  const shutdown = new AbortController();
  const config: BotConfig = {
    dataRoot: "/tmp/eta-bot-sse-data",
    adminToken: "secret-token",
    workspaceRoot: "/tmp/eta-bot-sse-workspaces",
    runtime: {
      agentMode: "standard",
      defaultThinkingLevel: "off",
    },
  };
  const app = createHttpApp({
    config,
    projects: {
      refreshForThread: async () => {},
    } as unknown as BotProjects,
    credentials: {
      list: async () => [],
      import: async () => {},
      remove: async () => {},
    },
    core: {
      subscribe,
    } as unknown as CoreClient,
    controller: {
      authorize: async () => {},
    } as unknown as BotController,
    store: {} as unknown as BotStore,
    workspaceProjects: new Map(),
    shutdown: shutdown.signal,
  });
  return { app, config, shutdown };
}

test("thread SSE flushes terminal error event before closing and detaches subscription", async () => {
  const unsubscribe = vi.fn();
  const { app, config } = createSseTestApp(async (_id, _onSnapshot, onError) => {
    queueMicrotask(() => onError("Stream exploded"));
    return unsubscribe;
  });

  const response = await app.request("/v1/threads/thread-1/events", {
    headers: { authorization: `Bearer ${config.adminToken}` },
  });
  expect(response.status).toBe(200);
  const body = await response.text();
  expect(body).toContain("event: error");
  expect(body).toContain(JSON.stringify({ message: "Stream exploded" }));
  expect(unsubscribe).toHaveBeenCalledOnce();
});

test("thread SSE detaches subscription returned after a synchronous onError while still flushing error", async () => {
  const unsubscribe = vi.fn();
  const { app, config } = createSseTestApp(async (_id, _onSnapshot, onError) => {
    onError("Immediate failure");
    return unsubscribe;
  });

  const response = await app.request("/v1/threads/thread-1/events", {
    headers: { authorization: `Bearer ${config.adminToken}` },
  });
  expect(response.status).toBe(200);
  const body = await response.text();
  expect(body).toContain("event: error");
  expect(body).toContain(JSON.stringify({ message: "Immediate failure" }));
  expect(unsubscribe).toHaveBeenCalledOnce();
});

test("thread SSE catches snapshot write failures and tears down subscription without unhandled rejection", async () => {
  const unsubscribe = vi.fn();
  let pushSnapshot: ((snapshot: SnapshotResponse) => void | Promise<void>) | undefined;
  const subscribed = Promise.withResolvers<void>();
  const { app, config } = createSseTestApp(async (_id, onSnapshot) => {
    pushSnapshot = onSnapshot;
    subscribed.resolve();
    return unsubscribe;
  });

  const response = await app.request("/v1/threads/thread-1/events", {
    headers: { authorization: `Bearer ${config.adminToken}` },
  });
  expect(response.status).toBe(200);
  await subscribed.promise;

  // Cancel the response stream so subsequent SSE writes fail or abort.
  await response.body?.cancel();
  await expect(
    Promise.resolve(
      pushSnapshot!({
        id: "thread-1",
        thread: { id: "thread-1", workspaceId: "ws-1", title: "T", createdAt: 1 },
        revision: 1,
        status: "idle",
        messages: [],
        tools: [],
      } as unknown as SnapshotResponse),
    ),
  ).resolves.toBeUndefined();
  expect(unsubscribe).toHaveBeenCalledOnce();
});

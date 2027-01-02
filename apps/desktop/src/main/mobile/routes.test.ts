import { Effect } from "effect";
import { expect, test, vi } from "vite-plus/test";
import type { SnapshotResponse } from "@eta/core/agent/protocol";
import { mobileRoutes } from "./routes.ts";

function createSnapshot(text: string): SnapshotResponse {
  return {
    contextTokens: 1,
    snapshot: {
      configuration: { model: { provider: "p", modelId: "m" }, thinkingLevel: "off" },
      transcript: [
        {
          id: "1:0",
          type: "message",
          message: { role: "user", content: text, timestamp: 1 },
        },
      ],
      operation: null,
      lastResult: null,
      faulted: false,
    },
  };
}

test("library events rolls back partial subscriptions on subscribe throw and isolates unsubscriber throws", async () => {
  const unsubCatalog = vi.fn(() => {
    throw new Error("catalog unsub boom");
  });
  const unsubCreds = vi.fn();
  const unsubRuns = vi.fn();
  const unsubSettings = vi.fn();

  // Case 1: runs.subscribe throws -> already-subscribed catalog & credentials must detach.
  const failingRoute = mobileRoutes({
    run: (eff) => Effect.runPromise(eff as Effect.Effect<never, never>),
    threads: {} as never,
    catalog: { subscribe: () => unsubCatalog } as never,
    credentials: { subscribe: () => unsubCreds },
    runs: {
      subscribe: () => {
        throw new Error("runs subscribe failed");
      },
    } as never,
    settings: { subscribe: () => unsubSettings } as never,
    models: {} as never,
  });

  await expect(
    failingRoute({
      path: "/v1/library/events",
      signal: new AbortController().signal,
      emit: async () => {},
    }),
  ).rejects.toThrow("runs subscribe failed");
  expect(unsubCatalog).toHaveBeenCalledOnce();
  expect(unsubCreds).toHaveBeenCalledOnce();

  // Case 2: abort calls every unsubscriber even if the first throws.
  unsubCatalog.mockClear();
  unsubCreds.mockClear();
  const controller = new AbortController();
  const workingRoute = mobileRoutes({
    run: (eff) => Effect.runPromise(eff as Effect.Effect<never, never>),
    threads: {} as never,
    catalog: { subscribe: () => unsubCatalog } as never,
    credentials: { subscribe: () => unsubCreds },
    runs: { subscribe: () => unsubRuns } as never,
    settings: { subscribe: () => unsubSettings } as never,
    models: {} as never,
  });

  await workingRoute({
    path: "/v1/library/events",
    signal: controller.signal,
    emit: async () => {},
  });
  controller.abort();
  expect(unsubCatalog).toHaveBeenCalledOnce();
  expect(unsubCreds).toHaveBeenCalledOnce();
  expect(unsubRuns).toHaveBeenCalledOnce();
  expect(unsubSettings).toHaveBeenCalledOnce();
});

test("thread events keeps delta revision atomic on stringify errors and rejects multi-segment operation/approval paths", async () => {
  let pushSnapshot: ((snapshot: SnapshotResponse) => void | Promise<void>) | undefined;
  const route = mobileRoutes({
    run: (eff) => Effect.runPromise(eff as Effect.Effect<never, never>),
    threads: {
      subscribe: (
        _id: string,
        onSnapshot: (snapshot: SnapshotResponse) => void | Promise<void>,
      ) => {
        pushSnapshot = onSnapshot;
        return Effect.succeed(() => {});
      },
      operation: vi.fn(),
      decideApproval: vi.fn(),
    } as never,
    catalog: {} as never,
    credentials: { subscribe: () => () => {} },
    runs: {} as never,
    settings: {} as never,
    models: {} as never,
  });

  const emitted: Array<{ event: string; data: string }> = [];
  await route({
    path: "/v1/threads/t1/events",
    signal: new AbortController().signal,
    emit: async (event, data) => {
      emitted.push({ event, data });
    },
  });

  await pushSnapshot!(createSnapshot("first"));
  expect(emitted).toHaveLength(1);
  expect(emitted[0]!.event).toBe("snapshot");

  // Serialization error must not advance revision or overwrite baseline.
  const bad = createSnapshot("bad");
  (bad.snapshot as unknown as Record<string, unknown>).badBigInt = 1n;
  expect(() => pushSnapshot!(bad)).toThrow();

  await pushSnapshot!(createSnapshot("second"));
  expect(emitted).toHaveLength(2);
  expect(emitted[1]!.event).toBe("snapshot-delta");
  const delta = JSON.parse(emitted[1]!.data) as { base: number; revision: number };
  expect(delta.base).toBe(0);
  expect(delta.revision).toBe(1);

  // Extra trailing path segments must be rejected.
  await expect(
    route({
      path: "/v1/threads/t1/operations/op1/extra",
      signal: new AbortController().signal,
      emit: async () => {},
    }),
  ).rejects.toMatchObject({ code: "InvalidInput" });
  await expect(
    route({
      path: "/v1/threads/t1/approvals/req1/extra",
      body: { approved: true },
      signal: new AbortController().signal,
      emit: async () => {},
    }),
  ).rejects.toMatchObject({ code: "InvalidInput" });
});

import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, ManagedRuntime } from "effect";
import { createModels, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { coreServices } from "../../../src/layer.ts";
import { RuntimeSettingsService } from "../../../src/service/settings/index.ts";
import { ProjectService } from "../../../src/service/projects/index.ts";
import { WorkspaceService } from "../../../src/service/workspaces/index.ts";
import { ThreadService } from "../../../src/service/threads/index.ts";
import { RuntimeRegistryService } from "../../../src/service/runtime/index.ts";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function fixture(options: { maxOpenRuntimes: number; idleEvictMs: number }) {
  const directory = await mkdtemp(join(tmpdir(), "eta-runtime-eviction-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const cwd = join(directory, "project");
  await mkdir(cwd);
  const provider = fauxProvider({
    provider: "eviction-test",
    models: [{ id: "one" }],
    tokensPerSecond: 10000,
  });
  const titles = fauxProvider({
    provider: "eviction-test",
    models: [{ id: "one" }],
    tokensPerSecond: 10000,
  });
  const models = createModels();
  models.setProvider({
    ...provider.provider,
    streamSimple: (model, context, options) =>
      options?.sessionId?.endsWith(":title")
        ? titles.provider.streamSimple(model, context, options)
        : provider.provider.streamSimple(model, context, options),
  });

  const runtime = ManagedRuntime.make(
    coreServices({
      dataRoot: join(directory, "data"),
      home: directory,
      models,
      settings: RuntimeSettingsService.of({
        read: Effect.succeed({
          agentMode: "standard",
          defaultThinkingLevel: "off",
          defaultSandboxMode: "danger-full-access",
        }),
        subscribe: () => () => {},
      }),
      environment: {
        userAgent: "eta-eviction-test",
        shutdown: "abortForeground",
        maxOpenRuntimes: options.maxOpenRuntimes,
        idleEvictMs: options.idleEvictMs,
      },
    }),
  );
  cleanups.push(() => runtime.dispose());

  const project = await runtime.runPromise(
    (await runtime.runPromise(ProjectService)).register({ rootPath: cwd }),
  );
  const workspace = (
    await runtime.runPromise((await runtime.runPromise(WorkspaceService)).list(project.id))
  )[0]!;
  const threads = await runtime.runPromise(ThreadService);
  const registry = await runtime.runPromise(RuntimeRegistryService);
  return { runtime, provider, workspace, threads, registry };
}

test("evicts oldest idle unsubscribed runtime beyond maxOpenRuntimes and allows clean reopen", async () => {
  const { runtime, provider, workspace, threads, registry } = await fixture({
    maxOpenRuntimes: 2,
    idleEvictMs: 0,
  });
  provider.setResponses([fauxAssistantMessage("Remembered")]);

  const t1 = await runtime.runPromise(threads.create(workspace.id));
  const admission = await runtime.runPromise(threads.submit(t1.id, "Persist me"));
  await expect
    .poll(
      async () =>
        (await runtime.runPromise(threads.operation(t1.id, admission.operationId))).status,
      { timeout: 5000 },
    )
    .toBe("completed");
  const record1 = await runtime.runPromise(registry.acquire(t1.thread.sessionRef));
  await expect.poll(() => record1.running).toBe(false);
  // Wait for any background title task on t1 to settle so t1 is genuinely idle.
  await expect
    .poll(async () => {
      const inspection = await record1.harness.inspect({} as never);
      return inspection.submissions.length + inspection.tasks.length;
    })
    .toBe(0);

  const t2 = await runtime.runPromise(threads.create(workspace.id));
  const t3 = await runtime.runPromise(threads.create(workspace.id));

  await expect
    .poll(async () => runtime.runPromise(registry.peek(t1.thread.sessionRef)), { timeout: 5000 })
    .toBeUndefined();
  expect(record1.disposed).toBe(true);
  expect(await runtime.runPromise(registry.peek(t2.thread.sessionRef))).toBeDefined();
  expect(await runtime.runPromise(registry.peek(t3.thread.sessionRef))).toBeDefined();

  // Re-opening the evicted thread succeeds seamlessly and preserves persisted history.
  const reopened = await runtime.runPromise(threads.open(t1.id));
  expect(
    reopened.snapshot.transcript.some(
      ({ message }) =>
        message.role === "user" && JSON.stringify(message.content).includes("Persist me"),
    ),
  ).toBe(true);
}, 20_000);

test("never evicts subscribed runtimes, and aborts eviction if a candidate is re-acquired while inspect is in flight", async () => {
  const { runtime, workspace, threads, registry } = await fixture({
    maxOpenRuntimes: 1,
    idleEvictMs: 0,
  });

  const t1 = await runtime.runPromise(threads.create(workspace.id));
  const stopSub = await runtime.runPromise(
    threads.subscribe(
      t1.id,
      () => {},
      () => {},
    ),
  );

  // While t1 has an active subscription, opening t2 must NOT evict t1.
  const t2 = await runtime.runPromise(threads.create(workspace.id));
  await new Promise((resolve) => setTimeout(resolve, 50));
  const record1 = await runtime.runPromise(registry.peek(t1.thread.sessionRef));
  expect(record1).toBeDefined();
  expect(record1!.disposed).toBe(false);

  // Unsubscribe t1, then hold t1's harness.inspect() to simulate a concurrent re-acquire mid-eviction.
  stopSub();
  const inspectEntered = Promise.withResolvers<void>();
  const inspectRelease = Promise.withResolvers<void>();
  const originalInspect = record1!.harness.inspect.bind(record1!.harness);
  vi.spyOn(record1!.harness, "inspect").mockImplementationOnce(async (ctx) => {
    inspectEntered.resolve();
    await inspectRelease.promise;
    return originalInspect(ctx);
  });

  try {
    // Re-acquiring t2 triggers eviction check on idle t1.
    await runtime.runPromise(registry.acquire(t2.thread.sessionRef));
    await inspectEntered.promise;

    // Before inspect finishes, t1 is re-acquired (bumping its recency epoch).
    const reacquired1 = await runtime.runPromise(registry.acquire(t1.thread.sessionRef));
    expect(reacquired1).toBe(record1);

    inspectRelease.resolve();
    await new Promise((resolve) => setTimeout(resolve, 50));

    // Ownership re-validation aborted t1's eviction because its epoch changed.
    expect(record1!.disposed).toBe(false);
    expect(await runtime.runPromise(registry.peek(t1.thread.sessionRef))).toBe(record1);
  } finally {
    inspectRelease.resolve();
  }
}, 20_000);

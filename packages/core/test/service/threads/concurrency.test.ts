import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ManagedRuntime } from "effect";
import { createModels, fauxProvider } from "@earendil-works/pi-ai";
import { afterEach, expect, test } from "vite-plus/test";
import { coreServices } from "../../../src/layer.ts";
import { RuntimeSettingsService } from "../../../src/service/settings/index.ts";
import { ProjectService } from "../../../src/service/projects/index.ts";
import { WorkspaceService } from "../../../src/service/workspaces/index.ts";
import { ThreadService } from "../../../src/service/threads/index.ts";
import { RuntimeRegistryService } from "../../../src/service/runtime/index.ts";
import { Effect } from "effect";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

test("slow operation on one thread does not block mutations on another thread, while same-thread mutations stay serialized", async () => {
  const directory = await mkdtemp(join(tmpdir(), "eta-thread-concurrency-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const cwd = join(directory, "project");
  await mkdir(cwd);

  const provider = fauxProvider({
    provider: "concurrency-test",
    models: [{ id: "one" }],
    tokensPerSecond: 10000,
  });
  const models = createModels();
  models.setProvider(provider.provider);

  let holdSessionId: string | undefined;
  const enteredGate = Promise.withResolvers<void>();
  const releaseGate = Promise.withResolvers<void>();

  const runtime = ManagedRuntime.make(
    coreServices({
      dataRoot: join(directory, "data"),
      home: directory,
      models,
      settings: RuntimeSettingsService.of({
        read: Effect.succeed({ agentMode: "standard", defaultThinkingLevel: "off" }),
        subscribe: () => () => {},
      }),
      environment: {
        userAgent: "eta-concurrency-test",
        shutdown: "abortForeground",
        extensions: async (ref) => {
          if (ref.metadata.id === holdSessionId) {
            enteredGate.resolve();
            await releaseGate.promise;
          }
          return [];
        },
      },
    }),
  );
  cleanups.push(() => runtime.dispose());

  try {
    const project = await runtime.runPromise(
      (await runtime.runPromise(ProjectService)).register({ rootPath: cwd }),
    );
    const workspace = (
      await runtime.runPromise((await runtime.runPromise(WorkspaceService)).list(project.id))
    )[0]!;
    const threads = await runtime.runPromise(ThreadService);
    const registry = await runtime.runPromise(RuntimeRegistryService);

    const threadA = await runtime.runPromise(threads.create(workspace.id));
    const threadB = await runtime.runPromise(threads.create(workspace.id));

    // Close threadA's runtime so the next open(threadA.id) re-enters extensions() and hits the gate.
    await runtime.runPromise(registry.close(threadA.thread.sessionRef));
    holdSessionId = threadA.thread.sessionRef.metadata.id;

    const events: string[] = [];
    const openA = runtime.runPromise(threads.open(threadA.id)).then((opened) => {
      events.push("openA");
      return opened;
    });
    await enteredGate.promise;

    // Queue a same-thread mutation on A; it must stay blocked until openA finishes.
    let renameADone = false;
    const renameA = runtime.runPromise(threads.rename(threadA.id, "Thread A Renamed")).then((t) => {
      renameADone = true;
      events.push("renameA");
      return t;
    });

    // Meanwhile, operations on thread B must complete immediately without waiting for thread A.
    const renamedB = await runtime.runPromise(threads.rename(threadB.id, "Thread B Renamed"));
    const openedB = await runtime.runPromise(threads.open(threadB.id));
    expect(renamedB.title).toBe("Thread B Renamed");
    expect(openedB.thread.title).toBe("Thread B Renamed");
    expect(renameADone).toBe(false);

    releaseGate.resolve();
    const [openedA, renamedA] = await Promise.all([openA, renameA]);
    expect(openedA.id).toBe(threadA.id);
    expect(renamedA.title).toBe("Thread A Renamed");
    expect(events).toEqual(["openA", "renameA"]);
  } finally {
    releaseGate.resolve();
  }
}, 15_000);

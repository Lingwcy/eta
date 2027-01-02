import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ManagedRuntime } from "effect";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels, fauxProvider, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { testServices } from "../../support/runtime.ts";
import { ProjectService } from "../../../src/service/projects/index.ts";
import { WorkspaceService } from "../../../src/service/workspaces/index.ts";
import { ThreadService } from "../../../src/service/threads/index.ts";
import { RunSupervisorService } from "../../../src/service/runs/index.ts";
import { RuntimeRegistryService } from "../../../src/service/runtime/index.ts";
import { InputsDoc, RecoveryDoc } from "../../../src/service/runs/inputs.ts";
import { ApprovalsDoc } from "../../../src/service/runtime/approval-doc.ts";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
});

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "eta-expiry-lifetime-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const cwd = join(directory, "project");
  await mkdir(cwd);
  const provider = fauxProvider({
    provider: "expiry-test",
    models: [{ id: "one" }, { id: "two" }],
    tokensPerSecond: 10000,
  });
  const titles = fauxProvider({
    provider: "expiry-test",
    models: [{ id: "one" }, { id: "two" }],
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
    testServices(join(directory, "data"), models, undefined, directory),
  );
  cleanups.push(() => runtime.dispose());
  const project = await runtime.runPromise(
    (await runtime.runPromise(ProjectService)).register({ rootPath: cwd }),
  );
  const workspace = (
    await runtime.runPromise((await runtime.runPromise(WorkspaceService)).list(project.id))
  )[0]!;
  const threads = await runtime.runPromise(ThreadService);
  const thread = await runtime.runPromise(threads.create(workspace.id));
  const registry = await runtime.runPromise(RuntimeRegistryService);
  const record = await runtime.runPromise(registry.acquire(thread.thread.sessionRef));
  return { runtime, provider, threads, thread, registry, record, directory, models };
}

test("legacy image fingerprints replay after reopen and backfill only after an exact match", async () => {
  const { runtime, provider, threads, thread, record, directory, models } = await fixture();
  const entered = Promise.withResolvers<void>();
  const response = Promise.withResolvers<ReturnType<typeof fauxAssistantMessage>>();
  provider.setResponses([
    (_context, options) => {
      entered.resolve();
      options?.signal?.addEventListener(
        "abort",
        () => response.resolve(fauxAssistantMessage("", { stopReason: "aborted" })),
        { once: true },
      );
      return response.promise;
    },
  ]);
  const image = {
    note: "legacy note",
    name: "legacy.png",
    mimeType: "image/png",
    data: "AA==",
    type: "image" as const,
  };
  const reordered = {
    type: image.type,
    data: image.data,
    mimeType: image.mimeType,
    name: image.name,
    note: image.note,
  };
  try {
    await runtime.runPromise(threads.submit(thread.id, "held", "root"));
    await entered.promise;
    const queued = await runtime.runPromise(
      threads.submit(thread.id, "draft", "legacy-image", [image], "followUp"),
    );
    const legacyHash = await record.conversation.commit(async (tx) => {
      const value = (await tx.doc(InputsDoc, record.conversation.id)).records.find(
        (item) => item.requestId === "legacy-image",
      )!;
      delete value.canonicalFingerprint;
      return value.fingerprint;
    }, BACKGROUND_CONTEXT);
    await runtime.dispose();
    const reopened = ManagedRuntime.make(
      testServices(join(directory, "data"), models, undefined, directory),
    );
    cleanups.push(() => reopened.dispose());
    const next = await reopened.runPromise(ThreadService);
    const current = await reopened.runPromise(
      (await reopened.runPromise(RuntimeRegistryService)).acquire(thread.thread.sessionRef),
    );
    await expect(
      reopened.runPromise(next.submit(thread.id, "draft", "legacy-image", [reordered], "followUp")),
    ).rejects.toMatchObject({ code: "InvalidInput" });
    const before = (await current.harness.snapshot(
      InputsDoc,
      current.conversation.id,
      BACKGROUND_CONTEXT,
    ))!.records.find((item) => item.requestId === "legacy-image")!;
    expect(before.fingerprint).toBe(legacyHash);
    expect(before.canonicalFingerprint).toBeUndefined();
    const replay = await reopened.runPromise(
      next.submit(thread.id, "draft", "legacy-image", [image], "followUp"),
    );
    expect(replay.operationId).toBe(queued.operationId);
    expect(replay.startedAt).toBe(queued.startedAt);
    const after = (await current.harness.snapshot(
      InputsDoc,
      current.conversation.id,
      BACKGROUND_CONTEXT,
    ))!.records.find((item) => item.requestId === "legacy-image")!;
    expect(after.fingerprint).toBe(legacyHash);
    expect(after.canonicalFingerprint).toEqual(expect.any(String));
    expect(
      (
        await reopened.runPromise(
          next.submit(thread.id, "draft", "legacy-image", [reordered], "followUp"),
        )
      ).operationId,
    ).toBe(queued.operationId);
    expect(provider.state.callCount).toBe(1);
  } finally {
    response.resolve(fauxAssistantMessage("cleanup"));
  }
}, 30_000);

test.each(["closed-before-expiry", "closed-during-expiry", "active-error", "active-success"])(
  "idle grant expiry respects its runtime lifetime: %s",
  async (mode) => {
    const { runtime, provider, threads, thread, registry, record } = await fixture();
    const logs: string[] = [];
    const consoleLog = vi.spyOn(console, "log").mockImplementation((...values) => {
      logs.push(values.map(String).join(" "));
    });
    const idle = record.conversation.waitForIdle.bind(record.conversation);
    const expire = record.approvals.expireRunGrants.bind(record.approvals);
    const release = Promise.withResolvers<void>();
    let entered = false;
    let crossed = false;
    let expirySettled = false;
    let expiryFailure: unknown;
    vi.spyOn(record.conversation, "waitForIdle").mockImplementation(async (...args) => {
      await idle(...args);
      if (mode === "closed-before-expiry" && !entered) {
        entered = true;
        await release.promise;
        crossed = true;
      }
    });
    vi.spyOn(record.approvals, "expireRunGrants").mockImplementation(async (...args) => {
      if (mode !== "closed-before-expiry") {
        entered = true;
        await release.promise;
      }
      try {
        await expire(...args);
        if (mode === "active-error") throw new Error("Controlled active expiry failure");
      } catch (error) {
        expiryFailure = error;
        throw error;
      } finally {
        expirySettled = true;
      }
    });
    try {
      provider.setResponses([fauxAssistantMessage("Completed ordinary work")]);
      const admission = await runtime.runPromise(threads.submit(thread.id, "Run ordinary work"));
      await expect.poll(() => entered, { timeout: 5000 }).toBe(true);
      expect(
        (await runtime.runPromise(threads.operation(thread.id, admission.operationId))).status,
      ).toBe("completed");
      const closed = mode.startsWith("closed-");
      if (closed) {
        await runtime.runPromise(registry.close(thread.thread.sessionRef));
        expect(record.disposed).toBe(true);
        await expect(
          Promise.resolve().then(() => record.harness.snapshot(ApprovalsDoc, BACKGROUND_CONTEXT)),
        ).rejects.toThrow(/closed/i);
      } else {
        const task = (
          await record.storage.scanTasks(
            { conversationId: record.conversation.id, status: "terminal" },
            1,
            undefined,
            BACKGROUND_CONTEXT,
          )
        ).items[0]!;
        await record.conversation.commit(async (tx) => {
          (await tx.doc(ApprovalsDoc)).runGrants = [
            {
              id: "legacy-expiry-proof",
              taskId: task.id,
              conversationId: String(record.conversation.id),
              revision: 1,
              readableRoots: [],
              writableRoots: [],
              by: "user",
            },
          ];
        }, BACKGROUND_CONTEXT);
        expect(
          (await record.harness.snapshot(ApprovalsDoc, BACKGROUND_CONTEXT))?.runGrants,
        ).toHaveLength(1);
      }
      release.resolve();
      await expect
        .poll(() => (mode === "closed-before-expiry" ? crossed : expirySettled), { timeout: 5000 })
        .toBe(true);
      await new Promise<void>((resolve) => setImmediate(resolve));
      const errors = logs.filter(
        (line) =>
          line.includes("Session is closed") || line.includes("Controlled active expiry failure"),
      );
      if (mode === "active-error")
        expect(errors).toEqual([expect.stringContaining("Controlled active expiry failure")]);
      else expect(errors).toEqual([]);
      if (mode === "closed-before-expiry") expect(expirySettled).toBe(false);
      if (mode === "closed-during-expiry") {
        expect(expiryFailure).toBeInstanceOf(Error);
        expect(String(expiryFailure)).toContain("Session is closed");
      }
      if (!closed) {
        await runtime.runPromise(registry.close(thread.thread.sessionRef));
        const reopened = await runtime.runPromise(registry.acquire(thread.thread.sessionRef));
        expect(
          (await reopened.harness.snapshot(ApprovalsDoc, BACKGROUND_CONTEXT))?.runGrants,
        ).toEqual([]);
      }
    } finally {
      release.resolve();
      await new Promise<void>((resolve) => setImmediate(resolve));
      consoleLog.mockRestore();
    }
  },
  15_000,
);

test("run grants and the execution lease survive the first receipt while a follow-up is running", async () => {
  const { runtime, provider, threads, thread, record } = await fixture();
  const first = Promise.withResolvers<ReturnType<typeof fauxAssistantMessage>>();
  const second = Promise.withResolvers<ReturnType<typeof fauxAssistantMessage>>();
  const reached = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const expire = vi.spyOn(record.approvals, "expireRunGrants");
  provider.setResponses([
    () => {
      entered.resolve();
      return first.promise;
    },
    () => {
      reached.resolve();
      return second.promise;
    },
  ]);
  try {
    const root = await runtime.runPromise(threads.submit(thread.id, "first", "first"));
    await entered.promise;
    const tasks = await record.storage.scanTasks(
      { conversationId: record.conversation.id, kind: "pi.generation" },
      1,
      undefined,
      BACKGROUND_CONTEXT,
    );
    await record.conversation.commit(async (tx) => {
      (await tx.doc(ApprovalsDoc)).runGrants = [
        {
          id: "queue-grant",
          taskId: tasks.items[0]!.id,
          conversationId: String(record.conversation.id),
          revision: 1,
          readableRoots: [],
          writableRoots: [],
          by: "user",
        },
      ];
    }, BACKGROUND_CONTEXT);
    await runtime.runPromise(
      threads.submit(thread.id, "afterwards", "follow", undefined, "followUp"),
    );
    first.resolve(fauxAssistantMessage("root done"));
    await reached.promise;
    expect((await runtime.runPromise(threads.operation(thread.id, root.operationId))).status).toBe(
      "completed",
    );
    expect(record.running).toBe(true);
    expect(expire).not.toHaveBeenCalled();
    expect(
      (await record.harness.snapshot(ApprovalsDoc, BACKGROUND_CONTEXT))?.runGrants,
    ).toHaveLength(1);
    second.resolve(fauxAssistantMessage("follow-up done"));
    await expect.poll(() => record.running).toBe(false);
    expect(expire).toHaveBeenCalledOnce();
    await expect
      .poll(
        async () => (await record.harness.snapshot(ApprovalsDoc, BACKGROUND_CONTEXT))?.runGrants,
      )
      .toEqual([]);
  } finally {
    first.resolve(fauxAssistantMessage("cleanup"));
    second.resolve(fauxAssistantMessage("cleanup"));
  }
}, 15000);

test("full recovery drafts stay out of hot metadata and retire when consumed", async () => {
  const { runtime, provider, threads, thread, record } = await fixture();
  const gates = Array.from({ length: 2 }, () => ({
    reached: Promise.withResolvers<void>(),
    finish: Promise.withResolvers<ReturnType<typeof fauxAssistantMessage>>(),
  }));
  const draft = "full recovery payload ".repeat(4000);
  const contexts: string[] = [];
  provider.setResponses(
    gates.map((gate) => (context, options) => {
      contexts.push(JSON.stringify(context.messages));
      gate.reached.resolve();
      options?.signal?.addEventListener(
        "abort",
        () => gate.finish.resolve(fauxAssistantMessage("", { stopReason: "aborted" })),
        { once: true },
      );
      return gate.finish.promise;
    }),
  );
  try {
    await runtime.runPromise(threads.submit(thread.id, "original", "root"));
    await gates[0]!.reached.promise;
    await runtime.runPromise(
      threads.submit(thread.id, draft, "constructor", undefined, "followUp"),
    );
    const metadata = await record.harness.snapshot(
      InputsDoc,
      record.conversation.id,
      BACKGROUND_CONTEXT,
    );
    expect(JSON.stringify(metadata).length).toBeLessThan(4096);
    expect(metadata?.records.find((item) => item.requestId === "constructor")?.prompt).toBe(
      draft.slice(0, 2000),
    );
    expect(
      (
        await record.harness.snapshot(
          RecoveryDoc,
          record.conversation.id,
          "constructor",
          BACKGROUND_CONTEXT,
        )
      )?.prompt,
    ).toBe(draft);
    gates[0]!.finish.resolve(fauxAssistantMessage("first done"));
    await gates[1]!.reached.promise;
    expect(contexts[1]).toContain(draft);
    expect(
      await record.harness.snapshot(
        RecoveryDoc,
        record.conversation.id,
        "constructor",
        BACKGROUND_CONTEXT,
      ),
    ).toBeUndefined();
    expect(
      (
        await record.harness.snapshot(InputsDoc, record.conversation.id, BACKGROUND_CONTEXT)
      )?.records.find((item) => item.requestId === "constructor")?.recoverable,
    ).toBe(false);
  } finally {
    for (const gate of gates) gate.finish.resolve(fauxAssistantMessage("cleanup"));
  }
});

test.each([false, true])(
  "quota failure settles the turn and permits another message (change model: %s)",
  async (changeModel) => {
    const { runtime, provider, threads, thread, record } = await fixture();
    let retriedModel: string | undefined;
    provider.setResponses([
      fauxAssistantMessage("", {
        stopReason: "error",
        errorMessage: "Subscription usage limit reached",
      }),
      (_context, _options, _state, model) => {
        retriedModel = model.id;
        return fauxAssistantMessage("Recovered");
      },
    ]);
    const failed = await runtime.runPromise(threads.submit(thread.id, "First message"));
    await expect.poll(() => record.running, { timeout: 10000 }).toBe(false);
    expect(
      await runtime.runPromise(threads.operation(thread.id, failed.operationId)),
    ).toMatchObject({
      status: "failed",
      error: "Subscription usage limit reached",
    });
    const snapshot = (await runtime.runPromise(threads.open(thread.id))).snapshot;
    expect(snapshot.operation).toBeNull();
    expect(snapshot.lastResult).toMatchObject({
      status: "failed",
      error: { message: "Subscription usage limit reached" },
    });
    expect(snapshot.faulted).toBe(false);
    expect(snapshot.recoveryRequired).toBe(false);
    expect(snapshot.blockedReason).toBeUndefined();
    if (changeModel) {
      const configured = await runtime.runPromise(
        threads.configure(thread.id, "expiry-test", "two", "off"),
      );
      expect(configured.snapshot.configuration.model.modelId).toBe("two");
    }
    const next = await runtime.runPromise(threads.submit(thread.id, "Next message"));
    await expect.poll(() => record.running, { timeout: 10000 }).toBe(false);
    expect((await runtime.runPromise(threads.operation(thread.id, next.operationId))).status).toBe(
      "completed",
    );
    expect((await runtime.runPromise(threads.open(thread.id))).snapshot.operation).toBeNull();
    expect(retriedModel).toBe(changeModel ? "two" : "one");
    expect(record.error).toBeUndefined();
  },
  20000,
);

test("a supervisor failure remains visible until a valid model configuration succeeds", async () => {
  const { runtime, provider, threads, thread, record } = await fixture();
  const entered = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<ReturnType<typeof fauxAssistantMessage>>();
  provider.setResponses([
    () => {
      entered.resolve();
      return answer.promise;
    },
    fauxAssistantMessage("Recovered"),
  ]);
  try {
    const first = await runtime.runPromise(threads.submit(thread.id, "First message"));
    await entered.promise;
    vi.spyOn(record.conversation, "waitForIdle").mockRejectedValueOnce(
      new Error("Controlled supervisor failure"),
    );
    answer.resolve(fauxAssistantMessage("Finished"));
    await expect.poll(() => record.running, { timeout: 10000 }).toBe(false);
    expect((await runtime.runPromise(threads.operation(thread.id, first.operationId))).status).toBe(
      "completed",
    );
    const failed = (await runtime.runPromise(threads.open(thread.id))).snapshot;
    expect(failed.operation).toBeNull();
    expect(failed.faulted).toBe(true);
    expect(failed.blockedReason).toBe("Controlled supervisor failure");
    await expect(
      runtime.runPromise(threads.configure(thread.id, "expiry-test", "missing", "off")),
    ).rejects.toMatchObject({ code: "ModelUnavailable" });
    expect((await runtime.runPromise(threads.open(thread.id))).snapshot.blockedReason).toBe(
      "Controlled supervisor failure",
    );
    const configured = await runtime.runPromise(
      threads.configure(thread.id, "expiry-test", "two", "off"),
    );
    expect(configured.snapshot.faulted).toBe(false);
    expect(configured.snapshot.blockedReason).toBeUndefined();
    const next = await runtime.runPromise(threads.submit(thread.id, "Next message"));
    await expect.poll(() => record.running, { timeout: 10000 }).toBe(false);
    expect((await runtime.runPromise(threads.operation(thread.id, next.operationId))).status).toBe(
      "completed",
    );
    expect(record.error).toBeUndefined();
  } finally {
    answer.resolve(fauxAssistantMessage("Cleanup"));
  }
}, 20000);

test("failed resume releases the execution lease and preserves recoveryRequired for retry", async () => {
  const { runtime, threads, thread, record } = await fixture();
  record.recoveryRequired = true;
  const wake = vi.spyOn(record.subagents, "wake").mockRejectedValueOnce(new Error("wake boom"));
  const harnessResume = vi.spyOn(record.harness, "resume");

  await expect(runtime.runPromise(threads.resume(thread.id))).rejects.toMatchObject({
    code: "StorageUnavailable",
  });
  expect(record.running).toBe(false);
  expect(record.recoveryRequired).toBe(true);
  expect(harnessResume).not.toHaveBeenCalled();

  // Subsequent resume succeeds cleanly because the lease was not leaked.
  wake.mockResolvedValueOnce(undefined);
  await runtime.runPromise(threads.resume(thread.id));
  await expect.poll(() => record.running, { timeout: 5000 }).toBe(false);
  expect(record.recoveryRequired).toBe(false);
  expect(harnessResume).toHaveBeenCalledTimes(1);
}, 15_000);

test("concurrent followUp admissions all block supervisor completion until admitted", async () => {
  const { runtime, provider, threads, thread, record } = await fixture();
  const runs = await runtime.runPromise(RunSupervisorService);
  const rootEntered = Promise.withResolvers<void>();
  const rootReply = Promise.withResolvers<ReturnType<typeof fauxAssistantMessage>>();
  provider.setResponses([
    () => {
      rootEntered.resolve();
      return rootReply.promise;
    },
    fauxAssistantMessage("follow-up 1 done"),
    fauxAssistantMessage("follow-up 2 done"),
  ]);

  const slowAgentEntered = Promise.withResolvers<void>();
  const releaseSlowAgent = Promise.withResolvers<void>();

  try {
    await runtime.runPromise(runs.submit(record, "root", "root-concurrent"));
    await rootEntered.promise;

    const originalAgent = record.conversation.agent.bind(record.conversation);
    let paused = false;
    vi.spyOn(record.conversation, "agent").mockImplementation(async (...args) => {
      const result = await originalAgent(...args);
      // Hold only the first concurrent followUp inside submit() before conversation.submit() runs.
      if (!paused) {
        paused = true;
        slowAgentEntered.resolve();
        await releaseSlowAgent.promise;
      }
      return result;
    });

    const slowFollowUp = runtime.runPromise(
      runs.submit(record, "first follow-up", "follow-slow", undefined, "followUp"),
    );
    await slowAgentEntered.promise;

    // A second concurrent followUp completes admission while the first is still preparing.
    const fastFollowUp = await runtime.runPromise(
      runs.submit(record, "second follow-up", "follow-fast", undefined, "followUp"),
    );
    expect(fastFollowUp.operationId).toBeTruthy();

    // Finish root + fast follow-up while the first follow-up is still gated; the lease must stay open.
    rootReply.resolve(fauxAssistantMessage("root done"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(record.running).toBe(true);

    releaseSlowAgent.resolve();
    const slowAdmitted = await slowFollowUp;
    expect(slowAdmitted.operationId).toBeTruthy();
    await expect.poll(() => record.running, { timeout: 10_000 }).toBe(false);
    expect(
      (await runtime.runPromise(threads.operation(thread.id, slowAdmitted.operationId))).status,
    ).toBe("completed");
  } finally {
    releaseSlowAgent.resolve();
    rootReply.resolve(fauxAssistantMessage("cleanup"));
  }
}, 20_000);

test("stop racing compact aborts supervision without releasing a newer lease", async () => {
  const { runtime, record } = await fixture();
  const runs = await runtime.runPromise(RunSupervisorService);
  const compactEntered = Promise.withResolvers<void>();
  const releaseCompact = Promise.withResolvers<void>();
  const originalCompact = record.conversation.compact.bind(record.conversation);
  vi.spyOn(record.conversation, "compact").mockImplementationOnce(async (...args) => {
    compactEntered.resolve();
    await releaseCompact.promise;
    return originalCompact(...args);
  });

  try {
    const compacting = runtime.runPromise(runs.compact(record));
    await compactEntered.promise;
    await runtime.runPromise(runs.stop(record));
    releaseCompact.resolve();
    await expect(compacting).rejects.toMatchObject({ code: "Busy" });
    expect(record.running).toBe(false);
  } finally {
    releaseCompact.resolve();
  }
}, 15_000);

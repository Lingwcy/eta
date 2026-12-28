import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { ManagedRuntime } from "effect";
import { afterEach, expect, test } from "vite-plus/test";
import { ProjectService } from "@eta/core/service/projects/index";
import { ThreadService } from "@eta/core/service/threads/index";
import { WorkspaceService } from "@eta/core/service/workspaces/index";
import { testServices } from "../../support/runtime.ts";

const directories: string[] = [];
const runtimes: { dispose(): Promise<void> }[] = [];

afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.dispose()));
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function setup() {
  const directory = await mkdtemp(join(tmpdir(), "eta-fork-"));
  directories.push(directory);
  const cwdA = join(directory, "project-a");
  const cwdB = join(directory, "project-b");
  await mkdir(cwdA);
  await mkdir(cwdB);

  const provider = fauxProvider({
    provider: "eta-test",
    models: [{ id: "one", reasoning: true }],
    tokensPerSecond: 1000,
  });
  const models = createModels();
  const titleProvider = fauxProvider({
    provider: "eta-test",
    models: provider.models,
    tokensPerSecond: 1000,
  });
  models.setProvider({
    ...provider.provider,
    streamSimple: (model, context, options) =>
      options?.sessionId?.endsWith(":title")
        ? titleProvider.provider.streamSimple(model, context, options)
        : provider.provider.streamSimple(model, context, options),
  });

  const reopen = () => {
    const runtime = ManagedRuntime.make(
      testServices(join(directory, "data"), models, undefined, directory),
    );
    runtimes.push(runtime);
    return runtime;
  };
  const runtime = reopen();
  const projects = await runtime.runPromise(ProjectService);
  const projectA = await runtime.runPromise(projects.register({ rootPath: cwdA }));
  const projectB = await runtime.runPromise(projects.register({ rootPath: cwdB }));
  const workspaces = await runtime.runPromise(WorkspaceService);
  const workspaceA = (await runtime.runPromise(workspaces.list(projectA.id)))[0]!;
  const workspaceB = (await runtime.runPromise(workspaces.list(projectB.id)))[0]!;
  const threads = await runtime.runPromise(ThreadService);

  const runTurn = async (threadId: string, prompt: string, reply: string) => {
    provider.setResponses([() => fauxAssistantMessage(reply)]);
    const admission = await runtime.runPromise(threads.submit(threadId, prompt));
    await expect
      .poll(
        async () =>
          (await runtime.runPromise(threads.operation(threadId, admission.operationId))).status,
        { timeout: 10_000 },
      )
      .toBe("completed");
    return runtime.runPromise(threads.open(threadId));
  };

  return {
    directory,
    runtime,
    reopen,
    provider,
    titleProvider,
    threads,
    workspaceA,
    workspaceB,
    runTurn,
  };
}

test("forks a thread at an earlier assistant entry, preserves durable turn duration, and diverges independently", async () => {
  const { runtime, reopen, provider, titleProvider, threads, workspaceA, workspaceB, runTurn } =
    await setup();
  titleProvider.setResponses([fauxAssistantMessage("Main thread title")]);

  const created = await runtime.runPromise(threads.create(workspaceA.id));
  await runtime.runPromise(threads.rename(created.id, "Original chat"));
  await runtime.runPromise(threads.configureSandbox(created.id, "danger-full-access"));

  const afterTurn1 = await runTurn(created.id, "First prompt", "First answer");
  const firstAssistant = afterTurn1.snapshot.transcript.find(
    (entry) => entry.message.role === "assistant",
  );
  expect(firstAssistant).toBeDefined();
  expect(firstAssistant?.durationMs).toBeTypeOf("number");
  expect(firstAssistant?.completedAt).toBeTypeOf("number");
  const firstEntryId = Number.parseInt(firstAssistant!.id.split(":")[0]!, 10);

  const afterTurn2 = await runTurn(created.id, "Second prompt", "Second answer");
  expect(
    afterTurn2.snapshot.transcript.filter((entry) => entry.message.role === "assistant"),
  ).toHaveLength(2);
  // Compare the fork against turn 1's settled durable timing after turn 2 has been admitted.
  const settledFirstAssistant = afterTurn2.snapshot.transcript.find(
    (entry) => entry.id === firstAssistant!.id,
  );
  expect(settledFirstAssistant?.durationMs).toBeTypeOf("number");
  expect(settledFirstAssistant?.completedAt).toBeTypeOf("number");

  // Fork at the first assistant message into the same workspace.
  const forked = await runtime.runPromise(
    threads.fork({
      threadId: created.id,
      atEntryId: firstEntryId,
      requestId: "fork-req-1",
    }),
  );
  expect(forked.id).not.toBe(created.id);
  expect(forked.workspaceId).toBe(workspaceA.id);
  expect(forked.thread.title).toBe("Original chat (Fork)");
  expect(forked.snapshot.sandbox?.mode).toBe("danger-full-access");

  const forkedMessages = forked.snapshot.transcript.filter(
    (entry) => entry.message.role === "user" || entry.message.role === "assistant",
  );
  expect(forkedMessages).toHaveLength(2);
  expect(JSON.stringify(forkedMessages)).toContain("First answer");
  expect(JSON.stringify(forkedMessages)).not.toContain("Second answer");
  const forkedAssistant = forkedMessages.find((entry) => entry.message.role === "assistant");
  expect(forkedAssistant?.durationMs).toBe(settledFirstAssistant?.durationMs);
  expect(forkedAssistant?.completedAt).toBe(settledFirstAssistant?.completedAt);

  // Idempotent retry with the same requestId returns the same forked thread.
  const retried = await runtime.runPromise(
    threads.fork({
      threadId: created.id,
      atEntryId: firstEntryId,
      requestId: "fork-req-1",
    }),
  );
  expect(retried.id).toBe(forked.id);

  // Conflicting workspace on the same requestId is rejected.
  await expect(
    runtime.runPromise(
      threads.fork({
        threadId: created.id,
        atEntryId: firstEntryId,
        workspaceId: workspaceB.id,
        requestId: "fork-req-1",
      }),
    ),
  ).rejects.toThrow();

  // Continuing the forked thread leaves the source thread untouched.
  provider.setResponses([fauxAssistantMessage("Diverged answer")]);
  const followUp = await runtime.runPromise(threads.submit(forked.id, "Branch prompt"));
  await expect
    .poll(
      async () =>
        (await runtime.runPromise(threads.operation(forked.id, followUp.operationId))).status,
      { timeout: 10_000 },
    )
    .toBe("completed");

  const reopenedFork = await runtime.runPromise(threads.open(forked.id));
  const reopenedSource = await runtime.runPromise(threads.open(created.id));
  expect(JSON.stringify(reopenedFork.snapshot.transcript)).toContain("Diverged answer");
  expect(JSON.stringify(reopenedFork.snapshot.transcript)).not.toContain("Second answer");
  expect(JSON.stringify(reopenedSource.snapshot.transcript)).toContain("Second answer");
  expect(JSON.stringify(reopenedSource.snapshot.transcript)).not.toContain("Diverged answer");

  // Fork full conversation into another workspace (such as a new Git worktree).
  const crossWorkspaceFork = await runtime.runPromise(
    threads.fork({
      threadId: created.id,
      workspaceId: workspaceB.id,
      requestId: "fork-req-2",
    }),
  );
  expect(crossWorkspaceFork.workspaceId).toBe(workspaceB.id);
  expect(crossWorkspaceFork.thread.sessionRef.metadata.cwd).toBe(workspaceB.cwd);
  expect(
    crossWorkspaceFork.snapshot.transcript.filter((entry) => entry.message.role === "assistant"),
  ).toHaveLength(2);

  // Unknown entry ID fails with NotFound.
  await expect(
    runtime.runPromise(threads.fork({ threadId: created.id, atEntryId: 999_999 })),
  ).rejects.toThrow(/不存在/);

  // Reopen runtime from disk and verify forked transcript & timing persisted cleanly.
  await runtime.dispose();
  const runtime2 = reopen();
  const threads2 = await runtime2.runPromise(ThreadService);
  const persisted = await runtime2.runPromise(threads2.open(forked.id));
  const persistedAssistants = persisted.snapshot.transcript.filter(
    (entry) => entry.message.role === "assistant",
  );
  expect(persistedAssistants).toHaveLength(2);
  expect(persistedAssistants[0]?.durationMs).toBe(settledFirstAssistant?.durationMs);
  expect(persistedAssistants[1]?.durationMs).toBeTypeOf("number");
});

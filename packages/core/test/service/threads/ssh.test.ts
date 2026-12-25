import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getCurrentSystemMessage } from "@earendil-works/pi-ai/utils/transcript";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { NodeExecutionEnv } from "@eta/agent/env/node";
import type { SshBinding } from "@eta/ssh";
import { Effect, Layer, ManagedRuntime, Schema, SynchronizedRef } from "effect";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { coreServices } from "../../../src/layer.ts";
import { readJson } from "../../../src/service/json-file.ts";
import { ThreadService } from "../../../src/service/threads/index.ts";
import { RuntimeSettingsSchema } from "../../../src/shared/runtime-settings.ts";
import type { RuntimeSettingsService } from "../../../src/service/settings/index.ts";

const directories: string[] = [];
const runtimes: { dispose(): Promise<void> }[] = [];

afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.dispose()));
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function setupSshCore(options?: {
  onSshEnvOpen?: (binding: SshBinding, cwd?: string) => void;
  onSshEnvCleanup?: () => void;
}) {
  const directory = await mkdtemp(join(tmpdir(), "eta-core-ssh-"));
  directories.push(directory);
  const remoteDir = join(directory, "fake-remote");
  await mkdir(remoteDir, { recursive: true });
  await writeFile(join(remoteDir, "remote-marker.txt"), "hello-from-ssh-host\n", "utf8");

  const provider = fauxProvider({
    provider: "eta-ssh-test",
    models: [{ id: "model-1", reasoning: false }],
    tokensPerSecond: 1000,
  });
  const titleProvider = fauxProvider({
    provider: "eta-ssh-test",
    models: provider.models,
    tokensPerSecond: 1000,
  });
  let lastSystemPrompt: string | undefined;
  const models = createModels();
  models.setProvider({
    ...provider.provider,
    streamSimple: (model, context, options) => {
      if (options?.sessionId?.endsWith(":title")) {
        return titleProvider.provider.streamSimple(model, context, options);
      }
      lastSystemPrompt = JSON.stringify(getCurrentSystemMessage(context.messages));
      return provider.provider.streamSimple(model, context, options);
    },
  });

  const openRuntime = () => {
    const dataRoot = join(directory, "data");
    const settingsPath = join(dataRoot, "settings.json");

    const settingsLayer = Layer.unwrap(
      Effect.gen(function* () {
        const initial = yield* Effect.promise(async () =>
          Schema.decodeUnknownSync(RuntimeSettingsSchema)(
            (await readJson(settingsPath)) ?? {
              agentMode: "standard" as const,
              defaultThinkingLevel: "off",
              approvalReviewer: { mode: "user" },
            },
          ),
        );
        const state = yield* SynchronizedRef.make(initial);
        const service: RuntimeSettingsService["Service"] = {
          read: SynchronizedRef.get(state).pipe(Effect.map((v) => structuredClone(v))),
          subscribe: () => () => {},
        };
        return coreServices({
          dataRoot,
          home: directory,
          models,
          settings: service,
          environment: {
            userAgent: "eta-ssh-test",
            shutdown: "abortForeground",
            sshExecutionEnvironment: (binding, cwd) => {
              options?.onSshEnvOpen?.(binding, cwd);
              const env = new NodeExecutionEnv({ cwd: remoteDir });
              const originalCleanup = env.cleanup.bind(env);
              env.cleanup = async (ctx) => {
                options?.onSshEnvCleanup?.();
                await originalCleanup(ctx);
              };
              return env;
            },
          },
        });
      }),
    );

    const runtime = ManagedRuntime.make(settingsLayer);
    runtimes.push(runtime);
    return runtime;
  };

  return {
    directory,
    remoteDir,
    provider,
    openRuntime,
    getLastSystemPrompt: () => lastSystemPrompt,
  };
}

describe("ThreadService SSH environments", () => {
  it("persists SSH bindings across reload, executes tools in sshExecutionEnvironment, and cleans up on removal", async () => {
    const openedBindings: Array<{ binding: SshBinding; cwd?: string }> = [];
    let cleanupCalls = 0;
    const { provider, openRuntime, getLastSystemPrompt } = await setupSshCore({
      onSshEnvOpen: (binding, cwd) => openedBindings.push({ binding, cwd }),
      onSshEnvCleanup: () => {
        cleanupCalls += 1;
      },
    });

    const runtime1 = openRuntime();
    const threads1 = await runtime1.runPromise(ThreadService);

    const binding: SshBinding = {
      target: "constructor",
      label: "constructor",
      host: "10.0.0.42",
      user: "deploy",
      port: 2222,
      remoteCwd: "/srv/app",
      source: "ssh-config",
    };

    const created = await runtime1.runPromise(
      threads1.create(null, "req-ssh-1", {
        provider: "eta-ssh-test",
        modelId: "model-1",
        thinkingLevel: "off",
        ssh: binding,
      }),
    );

    expect(created.thread.ssh).toEqual(binding);

    // Repeating with the same requestId and SSH binding is idempotent.
    const repeated = await runtime1.runPromise(
      threads1.create(null, "req-ssh-1", {
        provider: "eta-ssh-test",
        modelId: "model-1",
        thinkingLevel: "off",
        ssh: binding,
      }),
    );
    expect(repeated.id).toBe(created.id);

    // Reusing requestId with a different SSH host is rejected.
    const mismatch = await runtime1.runPromiseExit(
      threads1.create(null, "req-ssh-1", {
        provider: "eta-ssh-test",
        modelId: "model-1",
        thinkingLevel: "off",
        ssh: { ...binding, target: "other-host" },
      }),
    );
    expect(mismatch._tag).toBe("Failure");

    // Reopen from disk to prove catalog serialization preserves `thread.ssh`.
    await runtime1.dispose();
    const runtime2 = openRuntime();
    const threads2 = await runtime2.runPromise(ThreadService);
    const reopened = await runtime2.runPromise(threads2.open(created.id));
    expect(reopened.thread.ssh).toEqual(binding);

    // Run a turn that reads `remote-marker.txt` via the read tool and check system prompt + result.
    provider.setResponses([
      fauxAssistantMessage(
        fauxToolCall("read", { path: "remote-marker.txt" }, { id: "read-remote" }),
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("Read complete."),
    ]);

    const admission = await runtime2.runPromise(threads2.submit(created.id, "Inspect remote file"));
    let operation = await runtime2.runPromise(
      threads2.operation(created.id, admission.operationId),
    );
    const deadline = Date.now() + 10_000;
    while (
      (operation.status === "queued" || operation.status === "running") &&
      Date.now() < deadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      operation = await runtime2.runPromise(threads2.operation(created.id, admission.operationId));
    }

    expect(operation.status).toBe("completed");
    expect(openedBindings.length).toBeGreaterThan(0);
    expect(openedBindings[0]?.binding.target).toBe("constructor");
    expect(openedBindings[0]?.cwd).toBe("/srv/app");
    expect(getLastSystemPrompt()).toContain("Remote SSH execution environment is active");
    expect(getLastSystemPrompt()).toContain("Target: constructor");
    expect(getLastSystemPrompt()).toContain("Remote working directory: /srv/app");

    const after = await runtime2.runPromise(threads2.open(created.id));
    const toolMessage = after.snapshot.transcript.find(
      (entry) => entry.message.role === "toolResult",
    );
    expect(toolMessage).toBeDefined();
    expect(JSON.stringify(toolMessage)).toContain("hello-from-ssh-host");

    // Removing the thread tears down the SSH execution environment cleanly.
    await runtime2.runPromise(threads2.remove(created.id));
    expect(cleanupCalls).toBeGreaterThan(0);
  });

  it("rejects option-smuggled SSH targets without creating a thread", async () => {
    const { openRuntime } = await setupSshCore();
    const runtime = openRuntime();
    const threads = await runtime.runPromise(ThreadService);

    const invalid = await runtime.runPromiseExit(
      threads.create(null, "req-bad-ssh", {
        provider: "eta-ssh-test",
        modelId: "model-1",
        thinkingLevel: "off",
        ssh: { target: "-oProxyCommand=id" },
      }),
    );
    expect(invalid._tag).toBe("Failure");

    const listed = await runtime.runPromise(threads.list());
    expect(listed).toEqual([]);
  });

  it("does not trigger local sandbox approvals or path rejections for absolute remote paths on SSH threads", async () => {
    const { remoteDir, provider, openRuntime } = await setupSshCore();
    const runtime = openRuntime();
    const threads = await runtime.runPromise(ThreadService);

    const created = await runtime.runPromise(
      threads.create(null, "req-ssh-abs-path", {
        provider: "eta-ssh-test",
        modelId: "model-1",
        thinkingLevel: "off",
        sandboxMode: "workspace-write",
        ssh: {
          target: "prod-box",
          remoteCwd: "/srv/app",
          source: "ssh-config",
        },
      }),
    );

    const absoluteRemotePath = join(remoteDir, "remote-marker.txt");
    provider.setResponses([
      fauxAssistantMessage(fauxToolCall("read", { path: absoluteRemotePath }, { id: "read-abs" }), {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage("Absolute remote read succeeded."),
    ]);

    const admission = await runtime.runPromise(
      threads.submit(created.id, "Read absolute remote path"),
    );
    let operation = await runtime.runPromise(threads.operation(created.id, admission.operationId));
    const deadline = Date.now() + 10_000;
    while (
      (operation.status === "queued" || operation.status === "running") &&
      Date.now() < deadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      operation = await runtime.runPromise(threads.operation(created.id, admission.operationId));
    }

    expect(operation.status).toBe("completed");
    const after = await runtime.runPromise(threads.open(created.id));
    expect(after.snapshot.approvals?.filter((item) => item.status === "pending") ?? []).toEqual([]);
    const toolMessage = after.snapshot.transcript.find(
      (entry) => entry.message.role === "toolResult",
    );
    expect(JSON.stringify(toolMessage)).toContain("hello-from-ssh-host");
  });
});

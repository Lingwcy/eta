import { createServer } from "node:http";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ManagedRuntime } from "effect";
import { desktopServices } from "../layer.ts";
import { SkillsService } from "../skills/index.ts";
import { ProjectService } from "@eta/core/service/projects/index";
import { WorkspaceService } from "@eta/core/service/workspaces/index";
import { ThreadService } from "@eta/core/service/threads/index";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { CredentialService } from "@eta/core/service/credentials/index";
import { CustomProviderService } from "@eta/core/service/models/custom-store";
import { ModelCatalogService } from "./index.ts";
import { DesktopSettingsService } from "../settings/index.ts";
import { DesktopAuthentication } from "../../authentication/index.ts";
import { ExternalHarnessRegistry, type HarnessAdapter, type HarnessRunRequest } from "@eta/harness";
import { processImage } from "@eta/core/node/images";

const directContexts: Array<{ messages: readonly unknown[]; sessionId?: string }> = [];

// Core and Desktop can resolve different peer instances of Pi. Stub only the built-in catalog factory.
vi.mock("@eta/core/service/models/builtin", async () => {
  const { createModels, fauxAssistantMessage, fauxProvider } =
    await import("@earendil-works/pi-ai");
  return {
    registerBundledOAuthFlows: () => {},
    createBuiltinModels: () => {
      const models = createModels();
      const direct = fauxProvider({
        provider: "direct",
        models: [{ id: "existing", input: ["text", "image"] }],
        tokensPerSecond: 10000,
      });
      direct.setResponses([
        (context, options) => {
          directContexts.push({ messages: context.messages, sessionId: options?.sessionId });
          return fauxAssistantMessage("Direct follow-up reply");
        },
        (context, options) => {
          directContexts.push({ messages: context.messages, sessionId: options?.sessionId });
          return fauxAssistantMessage("Direct title");
        },
      ]);
      models.setProvider(direct.provider);
      return models;
    },
  };
});

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.unstubAllEnvs();
});

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "eta-magpie-startup-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  vi.stubEnv("HOME", root);
  vi.stubEnv("USERPROFILE", root);
  vi.stubEnv("XDG_CONFIG_HOME", join(root, "xdg"));
  vi.stubEnv("ETA_DISABLE_EXTERNAL_HARNESSES", "1");
  const config = join(root, ".config", "eta", "magpie.json");
  await mkdir(join(root, ".config", "eta"), { recursive: true });
  let ids = ["group/smart-split-2", "vendor/model"];
  let toolCycle = false;
  const toolPath = join(root, "fixture.txt");
  await writeFile(toolPath, "MAGPIE_TOOL_READ_PROOF");
  const toolResults: string[] = [];
  const requests: { path?: string; key?: string }[] = [];
  const generations: { model: string; session?: string }[] = [];
  const server = createServer((request, response) => {
    requests.push({ path: request.url, key: request.headers.authorization });
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/v1/chat/completions") {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        generations.push({
          model: body.model,
          session: request.headers["x-magpie-session"] as string | undefined,
        });
        response.setHeader("Content-Type", "text/event-stream");
        const results = body.messages.filter(
          (message: { role: string }) => message.role === "tool",
        );
        for (const result of results) toolResults.push(JSON.stringify(result));
        const needsRead =
          toolCycle &&
          results.length === 0 &&
          body.tools?.some(
            (tool: { function?: { name?: string } }) => tool.function?.name === "read",
          );
        const delta = needsRead
          ? {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "call_read",
                  type: "function",
                  function: { name: "read", arguments: JSON.stringify({ path: toolPath }) },
                },
              ],
            }
          : { role: "assistant", content: "Magpie runtime reply" };
        const chunk = {
          id: "fixture",
          object: "chat.completion.chunk",
          model: body.model,
          choices: [{ index: 0, delta, finish_reason: needsRead ? "tool_calls" : "stop" }],
        };
        response.end("data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n");
      });
    } else if (request.url === "/api/hello") {
      response.end(JSON.stringify({ name: "magpie", version: "fixture" }));
    } else if (
      request.url === "/v1/models" &&
      request.headers.authorization === "Bearer magpie-eta"
    ) {
      response.end(
        JSON.stringify({
          data: ids.map((id) => ({
            id,
            display_name: id,
            context_window: 32768,
            max_output_tokens: 4096,
            reasoning: false,
            modalities: { input: ["text"] },
            tool_call: true,
          })),
        }),
      );
    } else {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  cleanup.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing fixture address");
  const baseUrl = "http://127.0.0.1:" + address.port;
  const configure = () =>
    writeFile(config, JSON.stringify({ version: 1, baseUrl, apiKey: "magpie-eta" }));
  const open = async () => {
    const runtime = ManagedRuntime.make(
      desktopServices(join(root, "data"), undefined, undefined, SkillsService.layerWith(root)),
    );
    cleanup.push(() => runtime.dispose());
    const catalog = await runtime.runPromise(ModelCatalogService);
    const settings = await runtime.runPromise(DesktopSettingsService);
    const credentials = await runtime.runPromise(CredentialService);
    return {
      runtime,
      catalog,
      settings,
      credentials,
      list: () => runtime.runPromise(catalog.list),
    };
  };
  return {
    root,
    config,
    configure,
    open,
    requests,
    generations,
    toolResults,
    enableToolCycle: () => {
      toolCycle = true;
    },
    setIds: (next: string[]) => {
      ids = next;
    },
  };
}

test("Magpie opt-in appears after restart without changing direct credentials or defaults", async () => {
  const fixture = await setup();
  const before = await fixture.open();
  expect((await before.list()).map((model) => model.provider)).toEqual(["direct"]);
  await before.runtime.runPromise(before.credentials.setApiKey("direct", "keep-this-key"));
  await before.runtime.runPromise(
    before.settings.update({ defaultProvider: "direct", defaultModel: "existing" }),
  );
  await before.runtime.dispose();

  await fixture.configure();
  const configuredFile = await readFile(fixture.config, "utf8");
  const after = await fixture.open();
  expect(
    (await after.list()).filter((model) => model.provider === "magpie").map((model) => model.id),
  ).toEqual(["group/smart-split-2", "vendor/model"]);
  expect(await after.runtime.runPromise(after.settings.read)).toMatchObject({
    defaultProvider: "direct",
    defaultModel: "existing",
  });
  expect(await after.credentials.store.read("direct")).toEqual({
    type: "api_key",
    key: "keep-this-key",
  });
  expect(await after.credentials.store.read("magpie")).toBeUndefined();
  const auth = new DesktopAuthentication(
    after.catalog.models,
    after.credentials.store,
    async () => {},
    "fixture",
  );
  expect(auth.providers().some((provider) => provider.id === "magpie")).toBe(false);
  expect(fixture.requests).toContainEqual({ path: "/v1/models", key: "Bearer magpie-eta" });
  expect(await readFile(fixture.config, "utf8")).toBe(configuredFile);
  await after.runtime.dispose();

  fixture.setIds(["group/updated"]);
  const updated = await fixture.open();
  expect(
    (await updated.list()).filter((model) => model.provider === "magpie").map((model) => model.id),
  ).toEqual(["group/updated"]);
  await updated.runtime.dispose();
  await rm(fixture.config);
  const disconnected = await fixture.open();
  expect((await disconnected.list()).map((model) => model.provider)).toEqual(["direct"]);
  expect(await disconnected.credentials.store.read("direct")).toEqual({
    type: "api_key",
    key: "keep-this-key",
  });
});

test("invalid integration configuration does not prevent startup or erase direct models", async () => {
  const fixture = await setup();
  await writeFile(fixture.config, '{"version":1,"apiKey":"secret-do-not-log","baseUrl":"invalid"}');
  const application = await fixture.open();
  expect((await application.list()).map((model) => model.provider)).toEqual(["direct"]);
  expect(fixture.requests).toHaveLength(0);
  expect(await readFile(fixture.config, "utf8")).toContain("secret-do-not-log");
});

test("a Magpie route completes a real thread tool loop and retains its session after restart", async () => {
  const fixture = await setup();
  fixture.enableToolCycle();
  await fixture.configure();
  const application = await fixture.open();
  await application.list();
  await application.runtime.runPromise(application.settings.update({ agentMode: "standard" }));
  const projects = await application.runtime.runPromise(ProjectService);
  const project = await application.runtime.runPromise(
    projects.register({ rootPath: fixture.root }),
  );
  const workspaces = await application.runtime.runPromise(WorkspaceService);
  const workspace = (await application.runtime.runPromise(workspaces.list(project.id)))[0]!;
  const threads = await application.runtime.runPromise(ThreadService);
  const created = await application.runtime.runPromise(threads.create(workspace.id));
  await application.runtime.runPromise(
    threads.configure(created.id, "magpie", "group/smart-split-2", "off"),
  );
  const first = await application.runtime.runPromise(
    threads.submit(created.id, "Use the configured route"),
  );
  await expect
    .poll(
      async () =>
        (await application.runtime.runPromise(threads.operation(created.id, first.operationId)))
          .status,
      { timeout: 15000 },
    )
    .toBe("completed");
  expect(JSON.stringify(await application.runtime.runPromise(threads.open(created.id)))).toContain(
    "Magpie runtime reply",
  );
  expect(fixture.toolResults.some((result) => result.includes("MAGPIE_TOOL_READ_PROOF"))).toBe(
    true,
  );
  const session = fixture.generations.find((call) => !call.session?.endsWith(":title"))?.session;
  expect(session).toEqual(expect.any(String));
  expect(fixture.generations.some((call) => call.model === "group/smart-split-2")).toBe(true);
  await application.runtime.dispose();

  // Background/resumed work must not depend on opening the model picker first.
  const restarted = await fixture.open();
  const restoredThreads = await restarted.runtime.runPromise(ThreadService);
  const second = await restarted.runtime.runPromise(
    restoredThreads.submit(created.id, "Continue after restart"),
  );
  await expect
    .poll(
      async () =>
        (
          await restarted.runtime.runPromise(
            restoredThreads.operation(created.id, second.operationId),
          )
        ).status,
      { timeout: 15000 },
    )
    .toBe("completed");
  const turns = fixture.generations.filter((call) => !call.session?.endsWith(":title"));
  expect(turns.length).toBeGreaterThanOrEqual(2);
  expect(
    turns.every((call) => call.model === "group/smart-split-2" && call.session === session),
  ).toBe(true);
});

test("a local external harness gets its prompt once when it fails, and stops while silent", async () => {
  const root = await mkdtemp(join(tmpdir(), "eta-external-harness-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  vi.stubEnv("HOME", root);
  vi.stubEnv("USERPROFILE", root);
  vi.stubEnv("XDG_CONFIG_HOME", join(root, "xdg"));

  const prompts: string[] = [];
  const silent = Promise.withResolvers<void>();
  const adapter: HarnessAdapter = {
    id: "antigravity",
    name: "Antigravity",
    detect: async () => "/usr/local/bin/agy",
    listModels: async () => [
      {
        id: "gemini-4-neon",
        name: "Gemini Neon",
        contextWindow: 1_000_000,
        maxTokens: 65_536,
        input: ["text"],
        reasoning: false,
        thinkingLevels: [],
      },
    ],
    runTurn: async (_bin, request, emit) => {
      if (request.ephemeral) return { finalText: "title" };
      emit({ type: "session", sessionId: "agy-native-1" });
      prompts.push(request.prompt);
      // Text the retry policy treats as transient for a direct model request.
      if (request.prompt === "fail") throw new Error("connection closed");
      const aborted = new Promise<never>((_, reject) => {
        request.signal!.addEventListener("abort", () => reject(new Error("Aborted")), {
          once: true,
        });
      });
      silent.resolve();
      return aborted;
    },
  };
  const app = ManagedRuntime.make(
    desktopServices(
      join(root, "data"),
      undefined,
      undefined,
      SkillsService.layerWith(root),
      undefined,
      undefined,
      new ExternalHarnessRegistry({ dataRoot: join(root, "data"), adapters: [adapter] }),
    ),
  );
  cleanup.push(() => app.dispose());

  const projects = await app.runPromise(ProjectService);
  const project = await app.runPromise(projects.register({ rootPath: root }));
  const workspaces = await app.runPromise(WorkspaceService);
  const workspace = (await app.runPromise(workspaces.list(project.id)))[0]!;
  const threads = await app.runPromise(ThreadService);
  const thread = await app.runPromise(threads.create(workspace.id));
  await app.runPromise(threads.configure(thread.id, "antigravity", "gemini-4-neon", "off"));
  const operation = async (id: string) => app.runPromise(threads.operation(thread.id, id));

  const failed = await app.runPromise(threads.submit(thread.id, "fail"));
  await expect
    .poll(async () => (await operation(failed.operationId)).status, { timeout: 15000 })
    .toBe("failed");
  expect((await operation(failed.operationId)).error).toContain("connection closed");
  expect(prompts).toEqual(["fail"]);

  const waiting = await app.runPromise(threads.submit(thread.id, "stay silent"));
  await silent.promise;
  await app.runPromise(threads.stop(thread.id));
  await expect
    .poll(async () => (await operation(waiting.operationId)).status, { timeout: 15000 })
    .toBe("aborted");
  expect(prompts).toEqual(["fail", "stay silent"]);
}, 30_000);

test("detected local external harnesses run full native turns and persist native sessions across restarts", async () => {
  const root = await mkdtemp(join(tmpdir(), "eta-external-harness-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  vi.stubEnv("HOME", root);
  vi.stubEnv("USERPROFILE", root);
  vi.stubEnv("XDG_CONFIG_HOME", join(root, "xdg"));

  const calls: HarnessRunRequest[] = [];
  const adapter: HarnessAdapter = {
    id: "antigravity",
    name: "Antigravity",
    supportsImages: true,
    detect: async () => "/usr/local/bin/agy",
    listModels: async () => [
      {
        id: "gemini-4-neon-high",
        name: "Gemini Neon (High)",
        contextWindow: 1_000_000,
        maxTokens: 65_536,
        input: ["text", "image"],
        reasoning: true,
        thinkingLevels: ["low", "medium", "high"],
      },
    ],
    runTurn: async (_bin, request, emit) => {
      calls.push(request);
      const sessionId = request.nativeSessionId ?? "agy-native-1";
      if (!request.ephemeral) emit({ type: "session", sessionId });
      if (!request.ephemeral && request.prompt !== "First native prompt") {
        const tool = {
          callId: "native-exec",
          rawName: "run_command",
          name: "bash",
          status: "pending" as const,
          args: { command: "echo approved" },
        };
        emit({ type: "tool_call", tool });
        const approved = await request.requestPermission!(tool, request.signal!, "Antigravity");
        emit({ type: "tool_call", tool: { ...tool, status: approved ? "settled" : "error" } });
        if (!approved) throw new Error("not approved");
      }
      emit({ type: "thinking_delta", delta: "Working in native harness..." });
      emit({ type: "text_delta", delta: `Native reply: ${request.prompt}` });
      return { finalText: `Native reply: ${request.prompt}`, nativeSessionId: sessionId };
    },
  };

  const openRuntime = () => {
    const harnesses = new ExternalHarnessRegistry({
      dataRoot: join(root, "data"),
      adapters: [adapter],
    });
    const runtime = ManagedRuntime.make(
      desktopServices(
        join(root, "data"),
        undefined,
        undefined,
        SkillsService.layerWith(root),
        undefined,
        undefined,
        harnesses,
      ),
    );
    cleanup.push(() => runtime.dispose());
    return runtime;
  };

  const firstApp = openRuntime();
  const catalog = await firstApp.runPromise(ModelCatalogService);
  const credentials = await firstApp.runPromise(CredentialService);
  const available = await firstApp.runPromise(catalog.list);
  expect(available.some((m) => m.provider === "antigravity" && m.id === "gemini-4-neon-high")).toBe(
    true,
  );
  const auth = new DesktopAuthentication(catalog.models, credentials.store, async () => {}, "test");
  expect(auth.providers().some((p) => p.id === "antigravity")).toBe(false);

  const projects = await firstApp.runPromise(ProjectService);
  const project = await firstApp.runPromise(projects.register({ rootPath: root }));
  const workspaces = await firstApp.runPromise(WorkspaceService);
  const workspace = (await firstApp.runPromise(workspaces.list(project.id)))[0]!;
  const threads = await firstApp.runPromise(ThreadService);
  const thread = await firstApp.runPromise(threads.create(workspace.id));
  await firstApp.runPromise(
    threads.configure(thread.id, "antigravity", "gemini-4-neon-high", "high"),
  );
  const op1 = await firstApp.runPromise(threads.submit(thread.id, "First native prompt"));
  await expect
    .poll(
      async () => (await firstApp.runPromise(threads.operation(thread.id, op1.operationId))).status,
      {
        timeout: 15000,
      },
    )
    .toBe("completed");
  expect(JSON.stringify(await firstApp.runPromise(threads.open(thread.id)))).toContain(
    "Native reply: First native prompt",
  );
  await firstApp.dispose();

  // Reopen desktop runtime and verify native session continuity across restart.
  const secondApp = openRuntime();
  const threads2 = await secondApp.runPromise(ThreadService);
  const image = {
    type: "image" as const,
    mimeType: "image/png",
    data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  };
  const op2 = await secondApp.runPromise(
    threads2.submit(thread.id, "Second native prompt", undefined, [image]),
  );
  const pending = async () =>
    (await secondApp.runPromise(threads2.open(thread.id))).snapshot.approvals?.[0];
  try {
    await expect.poll(pending, { timeout: 8000 }).toMatchObject({
      toolTaskId: "acp:native-exec",
      tool: "bash",
      args: { command: "echo approved" },
    });
    const approval = (await pending())!;
    await expect(
      secondApp.runPromise(threads2.decideApproval(thread.id, approval.id, true, "run")),
    ).rejects.toThrow();
    await secondApp.runPromise(threads2.decideApproval(thread.id, approval.id, true));
    await expect(
      secondApp.runPromise(threads2.decideApproval(thread.id, approval.id, true)),
    ).rejects.toThrow();
  } catch (error) {
    await secondApp.runPromise(threads2.stop(thread.id));
    throw error;
  }
  await expect
    .poll(
      async () =>
        (await secondApp.runPromise(threads2.operation(thread.id, op2.operationId))).status,
      { timeout: 15000 },
    )
    .toBe("completed");

  const canonicalRoot = await realpath(root);
  const foregroundCalls = calls.filter((call) => !call.ephemeral);
  expect(foregroundCalls).toHaveLength(2);
  expect(foregroundCalls[0]).toMatchObject({
    cwd: canonicalRoot,
    nativeSessionId: undefined,
    prompt: "First native prompt",
  });
  expect(foregroundCalls[1]).toMatchObject({
    cwd: canonicalRoot,
    nativeSessionId: "agy-native-1",
    prompt: "Second native prompt",
    images: [image],
  });
  await secondApp.runPromise(threads2.submit(thread.id, "Cancel pending permission"));
  try {
    await expect.poll(pending, { timeout: 8000 }).toBeDefined();
    const id = (await pending())!.id;
    await secondApp.runPromise(threads2.stop(thread.id));
    await expect.poll(pending).toBeUndefined();
    await expect(
      secondApp.runPromise(threads2.decideApproval(thread.id, id, true)),
    ).rejects.toThrow();
  } finally {
    if (await pending()) await secondApp.runPromise(threads2.stop(thread.id));
  }
});

test("desktop runtime preserves native GIF and MP4 for Antigravity and isolates non-video providers", async () => {
  const root = await mkdtemp(join(tmpdir(), "eta-antigravity-media-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  vi.stubEnv("HOME", root);
  vi.stubEnv("USERPROFILE", root);
  vi.stubEnv("XDG_CONFIG_HOME", join(root, "xdg"));
  vi.stubEnv("ETA_DISABLE_EXTERNAL_HARNESSES", "0");

  const calls: HarnessRunRequest[] = [];
  const adapter: HarnessAdapter = {
    id: "antigravity",
    name: "Antigravity",
    supportsImages: true,
    supportsVideo: true,
    detect: async () => "/usr/local/bin/agy",
    listModels: async () => [
      {
        id: "gemini-4-neon-high",
        name: "Gemini Neon (High)",
        contextWindow: 1_000_000,
        maxTokens: 65_536,
        input: ["text", "image"],
        reasoning: true,
        thinkingLevels: ["low", "medium", "high"],
      },
    ],
    runTurn: async (_bin, request, emit) => {
      calls.push(request);
      const sessionId = request.nativeSessionId ?? "agy-media-1";
      if (!request.ephemeral) emit({ type: "session", sessionId });
      emit({ type: "text_delta", delta: `Received ${request.images?.length ?? 0} media` });
      return {
        finalText: `Received ${request.images?.length ?? 0} media`,
        nativeSessionId: sessionId,
      };
    },
  };

  const harnesses = new ExternalHarnessRegistry({
    dataRoot: join(root, "data"),
    adapters: [adapter],
  });
  const runtime = ManagedRuntime.make(
    desktopServices(
      join(root, "data"),
      undefined,
      processImage,
      SkillsService.layerWith(root),
      undefined,
      undefined,
      harnesses,
    ),
  );
  cleanup.push(() => runtime.dispose());

  const projects = await runtime.runPromise(ProjectService);
  const project = await runtime.runPromise(projects.register({ rootPath: root }));
  const workspaces = await runtime.runPromise(WorkspaceService);
  const workspace = (await runtime.runPromise(workspaces.list(project.id)))[0]!;
  const threads = await runtime.runPromise(ThreadService);
  const thread = await runtime.runPromise(threads.create(workspace.id));
  await runtime.runPromise(
    threads.configure(thread.id, "antigravity", "gemini-4-neon-high", "high"),
  );

  const gifData = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
  const mp4Data = Buffer.from("000000186674797069736f6d0000020069736f6d6d703431", "hex").toString(
    "base64",
  );
  const op = await runtime.runPromise(
    threads.submit(thread.id, "Describe motion", undefined, [
      { type: "image", name: "anim.gif", mimeType: "image/gif", data: gifData },
      { type: "image", name: "clip.mp4", mimeType: "video/mp4", data: mp4Data },
    ]),
  );
  await expect
    .poll(
      async () => (await runtime.runPromise(threads.operation(thread.id, op.operationId))).status,
      { timeout: 15000 },
    )
    .toBe("completed");

  const foreground = calls.filter((call) => !call.ephemeral);
  expect(foreground).toHaveLength(1);
  expect(foreground[0]?.images).toEqual([
    { type: "image", mimeType: "image/gif", data: gifData },
    { type: "image", mimeType: "video/mp4", data: mp4Data },
  ]);

  // Switching to a direct provider rejects new video attachments while still allowing follow-ups.
  await runtime.runPromise(threads.configure(thread.id, "direct", "existing", "off"));
  await expect(
    runtime.runPromise(
      threads.submit(thread.id, "Video on direct", undefined, [
        { type: "image", name: "clip.mp4", mimeType: "video/mp4", data: mp4Data },
      ]),
    ),
  ).rejects.toMatchObject({ code: "InvalidInput" });

  directContexts.length = 0;
  const followUp = await runtime.runPromise(threads.submit(thread.id, "Follow up text"));
  await expect
    .poll(
      async () =>
        (await runtime.runPromise(threads.operation(thread.id, followUp.operationId))).status,
      { timeout: 15000 },
    )
    .toBe("completed");

  const directTurn = directContexts.find((ctx) => !ctx.sessionId?.endsWith(":title"));
  expect(JSON.stringify(directTurn?.messages)).toContain(
    "(video omitted: model does not support video)",
  );
  expect(JSON.stringify(directTurn?.messages)).not.toContain("video/mp4");

  // Stored transcript retains the original native GIF and MP4 blocks for UI playback.
  const opened = await runtime.runPromise(threads.open(thread.id));
  const firstUser = opened.snapshot.transcript.find((entry) => entry.message.role === "user");
  expect(firstUser?.message.content).toEqual([
    { type: "text", text: "Describe motion" },
    { type: "image", mimeType: "image/gif", data: gifData },
    { type: "image", mimeType: "video/mp4", data: mp4Data },
  ]);
});

test("custom openai-responses provider completes a real thread turn, persists across restart without opening picker, and stays isolated from credentials.json", async () => {
  const root = await mkdtemp(join(tmpdir(), "eta-custom-provider-desktop-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  vi.stubEnv("HOME", root);
  vi.stubEnv("USERPROFILE", root);
  vi.stubEnv("XDG_CONFIG_HOME", join(root, "xdg"));
  vi.stubEnv("ETA_DISABLE_EXTERNAL_HARNESSES", "1");

  const toolPath = join(root, "custom-proof.txt");
  await writeFile(toolPath, "CUSTOM_RESPONSES_TOOL_PROOF");

  const seen: Array<{ url?: string; auth?: string; actor?: string | string[] }> = [];
  const toolOutputs: string[] = [];
  let online = true;

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      seen.push({
        url: req.url,
        auth: req.headers.authorization,
        actor: req.headers["x-relay-authorization"],
      });
      if (!online) {
        res.writeHead(503, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "temporary outage" } }));
        return;
      }
      if (req.url === "/v1/models") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            object: "list",
            data: [{ id: "gpt-6.1-sol", display_name: "GPT-6.1 Sol" }],
          }),
        );
        return;
      }
      if (req.url === "/v1/responses") {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          model: string;
          input: Array<{ type?: string; output?: string }>;
          tools?: Array<{ name?: string }>;
        };
        const fnOutputs = (body.input ?? []).filter((item) => item.type === "function_call_output");
        for (const item of fnOutputs) toolOutputs.push(String(item.output ?? ""));
        const shouldCallRead =
          fnOutputs.length === 0 &&
          Boolean(body.tools?.some((tool) => tool.name === "read")) &&
          !JSON.stringify(body.input).includes("Custom provider reply");

        res.writeHead(200, { "content-type": "text/event-stream" });
        const events = shouldCallRead
          ? [
              {
                type: "response.created",
                response: {
                  id: "resp_call",
                  object: "response",
                  status: "in_progress",
                  model: body.model,
                  output: [],
                },
              },
              {
                type: "response.output_item.added",
                output_index: 0,
                item: {
                  type: "function_call",
                  id: "fc_1",
                  call_id: "call_read_1",
                  name: "read",
                  arguments: "",
                  status: "in_progress",
                },
              },
              {
                type: "response.function_call_arguments.done",
                output_index: 0,
                item_id: "fc_1",
                arguments: JSON.stringify({ path: toolPath }),
              },
              {
                type: "response.output_item.done",
                output_index: 0,
                item: {
                  type: "function_call",
                  id: "fc_1",
                  call_id: "call_read_1",
                  name: "read",
                  arguments: JSON.stringify({ path: toolPath }),
                  status: "completed",
                },
              },
              {
                type: "response.completed",
                response: {
                  id: "resp_call",
                  object: "response",
                  status: "completed",
                  model: body.model,
                  output: [
                    {
                      type: "function_call",
                      id: "fc_1",
                      call_id: "call_read_1",
                      name: "read",
                      arguments: JSON.stringify({ path: toolPath }),
                      status: "completed",
                    },
                  ],
                  usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
                },
              },
            ]
          : [
              {
                type: "response.created",
                response: {
                  id: "resp_msg",
                  object: "response",
                  status: "in_progress",
                  model: body.model,
                  output: [],
                },
              },
              {
                type: "response.output_item.added",
                output_index: 0,
                item: {
                  type: "message",
                  id: "msg_1",
                  role: "assistant",
                  status: "in_progress",
                  content: [],
                },
              },
              {
                type: "response.content_part.added",
                item_id: "msg_1",
                output_index: 0,
                content_index: 0,
                part: { type: "output_text", text: "" },
              },
              {
                type: "response.output_text.delta",
                item_id: "msg_1",
                output_index: 0,
                content_index: 0,
                delta: "Custom provider reply",
              },
              {
                type: "response.output_text.done",
                item_id: "msg_1",
                output_index: 0,
                content_index: 0,
                text: "Custom provider reply",
              },
              {
                type: "response.output_item.done",
                output_index: 0,
                item: {
                  type: "message",
                  id: "msg_1",
                  role: "assistant",
                  status: "completed",
                  content: [{ type: "output_text", text: "Custom provider reply" }],
                },
              },
              {
                type: "response.completed",
                response: {
                  id: "resp_msg",
                  object: "response",
                  status: "completed",
                  model: body.model,
                  output: [
                    {
                      type: "message",
                      id: "msg_1",
                      role: "assistant",
                      status: "completed",
                      content: [{ type: "output_text", text: "Custom provider reply" }],
                    },
                  ],
                  usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
                },
              },
            ];
        res.end(
          events
            .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
            .join(""),
        );
        return;
      }
      res.writeHead(404).end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  cleanup.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing server address");
  const baseUrl = `http://127.0.0.1:${address.port}/v1`;

  const openDesktop = () => {
    const runtime = ManagedRuntime.make(
      desktopServices(join(root, "data"), undefined, undefined, SkillsService.layerWith(root)),
    );
    cleanup.push(() => runtime.dispose());
    return runtime;
  };

  const first = openDesktop();
  const custom = await first.runPromise(CustomProviderService);
  const catalog = await first.runPromise(ModelCatalogService);
  const credentials = await first.runPromise(CredentialService);
  const settings = await first.runPromise(DesktopSettingsService);
  await first.runPromise(settings.update({ agentMode: "standard" }));

  const saved = await first.runPromise(
    custom.save({
      name: "Acme Relay Fixture",
      wireApi: "openai-responses",
      baseUrl,
      apiKey: "sk-custom-desktop-fixture",
      headers: [{ name: "x-relay-authorization", value: "fixture-header-token" }],
      modelDiscovery: true,
    }),
  );
  expect(saved.id).toBe("acme-relay-fixture");
  expect(saved.discoveredModels.map((m) => m.id)).toEqual(["gpt-6.1-sol"]);
  expect(await credentials.store.read(saved.id)).toBeUndefined();
  const auth = new DesktopAuthentication(catalog.models, credentials.store, async () => {}, "dev");
  expect(auth.providers().some((provider) => provider.id === saved.id)).toBe(false);

  const projects = await first.runPromise(ProjectService);
  const project = await first.runPromise(projects.register({ rootPath: root }));
  const workspaces = await first.runPromise(WorkspaceService);
  const workspace = (await first.runPromise(workspaces.list(project.id)))[0]!;
  const threads = await first.runPromise(ThreadService);
  const thread = await first.runPromise(threads.create(workspace.id));
  await first.runPromise(threads.configure(thread.id, saved.id, "gpt-6.1-sol", "low"));

  const op1 = await first.runPromise(threads.submit(thread.id, "Read the fixture file"));
  await expect
    .poll(
      async () => (await first.runPromise(threads.operation(thread.id, op1.operationId))).status,
      { timeout: 15_000 },
    )
    .toBe("completed");
  expect(toolOutputs.some((output) => output.includes("CUSTOM_RESPONSES_TOOL_PROOF"))).toBe(true);
  expect(
    seen.some(
      (entry) =>
        entry.url === "/v1/responses" &&
        entry.auth === "Bearer sk-custom-desktop-fixture" &&
        entry.actor === "fixture-header-token",
    ),
  ).toBe(true);
  await first.dispose();

  // Restart Desktop and immediately submit a follow-up WITHOUT opening the picker or calling catalog.list!
  const second = openDesktop();
  const restoredThreads = await second.runPromise(ThreadService);
  const op2 = await second.runPromise(restoredThreads.submit(thread.id, "Continue after restart"));
  await expect
    .poll(
      async () =>
        (await second.runPromise(restoredThreads.operation(thread.id, op2.operationId))).status,
      { timeout: 15_000 },
    )
    .toBe("completed");
  await second.dispose();

  // Restart again while relay /v1/models is offline: cached models still resolve synchronously!
  online = false;
  const third = openDesktop();
  const offlineCatalog = await third.runPromise(ModelCatalogService);
  expect(offlineCatalog.models.getModel(saved.id, "gpt-6.1-sol")).toBeDefined();
  expect((await third.runPromise(offlineCatalog.list)).some((m) => m.provider === "direct")).toBe(
    true,
  );
  await third.dispose();
});

import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels, type Context } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { agyFixture } from "./agy-fixture.ts";
import { createModelCache } from "../src/acp/model-cache.ts";
import { createAntigravityAdapter } from "../src/adapters/antigravity.ts";
import { buildHarnessPrompt } from "../src/handoff.ts";
import { ExternalHarnessRegistry } from "../src/registry.ts";
import { ExternalHarnessSessionStore } from "../src/session-store.ts";
import {
  HARNESS_TOOL_META_KEY,
  type HarnessAdapter,
  type HarnessRunRequest,
} from "../src/types.ts";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "eta-harness-reg-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("ExternalHarnessSessionStore", () => {
  it("persists bindings across reopen and treats special keys as own data", async () => {
    const dir = await makeTempDir();
    const store1 = new ExternalHarnessSessionStore(dir);

    expect(await store1.get("constructor", "antigravity")).toBeUndefined();
    expect(await store1.get("__proto__", "codex")).toBeUndefined();

    await store1.set("constructor", "antigravity", "native-1");
    await store1.set("__proto__", "codex", "native-2");

    const store2 = new ExternalHarnessSessionStore(dir);
    expect(await store2.get("constructor", "antigravity")).toBe("native-1");
    expect(await store2.get("__proto__", "codex")).toBe("native-2");
    expect(await store2.get("toString", "pi")).toBeUndefined();

    // Subagent bindings share the thread prefix and are removed alongside the root binding.
    await store2.set("constructor\0sub-1", "antigravity", "native-sub-1");
    await store2.set("keep-thread", "antigravity", "native-keep");
    await store2.deleteThread("constructor");

    const store3 = new ExternalHarnessSessionStore(dir);
    expect(await store3.get("constructor", "antigravity")).toBeUndefined();
    expect(await store3.get("constructor\0sub-1", "antigravity")).toBeUndefined();
    expect(await store3.get("__proto__", "codex")).toBe("native-2");
    expect(await store3.get("keep-thread", "antigravity")).toBe("native-keep");
  });

  it("cleans up temp files on rename failure and retries persistence on subsequent identical set", async () => {
    const dir = await makeTempDir();
    const store = new ExternalHarnessSessionStore(dir);
    // Block rename by placing a directory at the target file path.
    await mkdir(store.filePath, { recursive: true });

    await expect(store.set("thread-1", "codex", "sess-1")).rejects.toThrow();
    const entriesAfterFail = await readdir(join(dir, "harnesses"));
    expect(entriesAfterFail.filter((name) => name.endsWith(".tmp"))).toEqual([]);

    // Once the obstacle is cleared, re-setting the same binding must persist to disk.
    await rm(store.filePath, { recursive: true, force: true });
    await store.set("thread-1", "codex", "sess-1");

    const reopened = new ExternalHarnessSessionStore(dir);
    expect(await reopened.get("thread-1", "codex")).toBe("sess-1");
  });

  it("cleans up temp files when ACP model cache rename fails", async () => {
    const dir = await makeTempDir();
    const cache = createModelCache(dir);
    const targetPath = join(dir, "harnesses", "models.json");
    await mkdir(targetPath, { recursive: true });

    await expect(
      cache.write("antigravity", [
        {
          id: "neon",
          name: "Neon",
          contextWindow: 200_000,
          maxTokens: 32_768,
          input: ["text"],
          reasoning: false,
          thinkingLevels: [],
        },
      ]),
    ).rejects.toThrow();

    const entries = await readdir(join(dir, "harnesses"));
    expect(entries.filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("ignores non-plain array bindings when loading sessions.json", async () => {
    const dir = await makeTempDir();
    const store = new ExternalHarnessSessionStore(dir);
    await mkdir(join(dir, "harnesses"), { recursive: true });
    await writeFile(store.filePath, JSON.stringify({ version: 1, bindings: ["bogus"] }), "utf8");
    expect(await store.get("0", "codex")).toBeUndefined();
  });
});

describe("ExternalHarnessRegistry", () => {
  it("isolates discovery failures and exposes detected harnesses as pi-ai providers", async () => {
    const dir = await makeTempDir();
    const calls: HarnessRunRequest[] = [];
    let listModelsCount = 0;

    const workingAdapter: HarnessAdapter = {
      id: "antigravity",
      name: "Antigravity",
      detect: async () => "/usr/local/bin/agy",
      listModels: async () => {
        listModelsCount++;
        return [
          {
            id: "gemini-4-neon",
            name: "Gemini Neon",
            contextWindow: 200_000,
            maxTokens: 32_768,
            input: ["text", "image"],
            reasoning: true,
            thinkingLevels: ["low", "medium", "high"],
          },
        ];
      },
      supportsQuota: () => true,
      readQuota: async () => [
        { id: "gemini-weekly", group: "Gemini Models", name: "Weekly limit", usedPercent: 9 },
      ],
      runTurn: async (_bin, req, emit) => {
        calls.push(req);
        emit({ type: "session", sessionId: req.nativeSessionId ?? "agy-session-1" });
        emit({ type: "thinking_delta", delta: "Analyzing..." });
        emit({
          type: "tool_call",
          tool: {
            callId: "agy:1",
            rawName: "run_command",
            name: "bash",
            status: "running",
            args: { command: "git status" },
            description: "git status",
          },
        });
        emit({
          type: "tool_call",
          tool: {
            callId: "agy:1",
            rawName: "run_command",
            name: "bash",
            status: "settled",
            args: { command: "git status" },
            description: "git status",
            output: "nothing to commit",
          },
        });
        emit({ type: "text_delta", delta: `Echo: ${req.prompt}` });
        emit({ type: "usage", usage: { input: 20, output: 8, cacheRead: 0, cacheWrite: 0 } });
        return {
          finalText: `Echo: ${req.prompt}`,
          nativeSessionId: req.nativeSessionId ?? "agy-session-1",
        };
      },
    };

    const brokenAdapter: HarnessAdapter = {
      id: "codex",
      name: "Codex",
      detect: async () => {
        throw new Error("boom");
      },
      listModels: async () => [],
      runTurn: async () => ({}),
    };

    const missingAdapter: HarnessAdapter = {
      id: "pi",
      name: "Pi",
      detect: async () => undefined,
      listModels: async () => [],
      runTurn: async () => ({}),
    };

    const registry = new ExternalHarnessRegistry({
      dataRoot: dir,
      adapters: [workingAdapter, brokenAdapter, missingAdapter],
    });

    const detected = await registry.discover();
    expect(detected.map((item) => item.id)).toEqual(["antigravity"]);
    expect(registry.quotaConnections()).toEqual([
      { providerId: "antigravity", connectionId: "harness:antigravity" },
    ]);
    expect(registry.isQuotaConnection("antigravity", "harness:antigravity")).toBe(true);
    expect(await registry.readQuota("antigravity")).toEqual([
      { id: "gemini-weekly", group: "Gemini Models", name: "Weekly limit", usedPercent: 9 },
    ]);

    const models = createModels();
    for (const provider of registry.createProviders()) {
      models.setProvider(provider);
    }

    const available = await models.getAvailable("antigravity");
    expect(available).toHaveLength(1);
    const model = available[0]!;

    // Non-forced refreshes return cached models immediately without re-invoking the CLI.
    expect(listModelsCount).toBe(1);
    await models.refresh({ providers: ["antigravity"] });
    expect(listModelsCount).toBe(1);
    await models.refresh({ providers: ["antigravity"], force: true });
    expect(listModelsCount).toBe(2);

    const unregister = registry.registerThread("thread-1", {
      cwd: "/tmp/project-a",
      getSandboxMode: async () => "workspace-write",
    });

    // Turn 1: mid-thread handoff (thread already has prior turns before switching to Antigravity).
    const handoffContext: Context = {
      messages: [
        { role: "user", content: "Earlier question", timestamp: 1 },
        {
          role: "assistant",
          content: [{ type: "text", text: "Earlier answer" }],
          api: "anthropic-messages",
          provider: "anthropic",
          model: "claude-sonnet-4-5",
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: "stop",
          timestamp: 2,
        },
        { role: "user", content: "Continue in Antigravity", timestamp: 3 },
      ],
    };

    const turn1 = await models.completeSimple(model, handoffContext, {
      headers: { "x-opencode-session": "thread-1" },
      reasoning: "high",
    });

    expect(turn1.stopReason).toBe("stop");
    expect(turn1.usage.totalTokens).toBe(28);
    expect(turn1.content).toEqual([
      { type: "thinking", thinking: "Analyzing..." },
      {
        type: "toolCall",
        id: "agy:1",
        name: "bash",
        arguments: {
          command: "git status",
          [HARNESS_TOOL_META_KEY]: {
            rawName: "run_command",
            status: "settled",
            description: "git status",
            output: "nothing to commit",
          },
        },
      },
      { type: "text", text: expect.stringContaining("Continue in Antigravity") },
    ]);
    expect(calls[0]?.cwd).toBe("/tmp/project-a");
    expect(calls[0]?.sandboxMode).toBe("workspace-write");
    expect(calls[0]?.nativeSessionId).toBeUndefined();
    expect(calls[0]?.prompt).toContain("Earlier question");
    expect(calls[0]?.prompt).toContain("Continue in Antigravity");

    // Turn 2: resumes persisted native session ID and sends only the latest user prompt.
    const turn2 = await models.completeSimple(
      model,
      {
        messages: [
          ...handoffContext.messages,
          turn1,
          { role: "user", content: "Follow up", timestamp: 4 },
        ],
      },
      { headers: { "x-opencode-session": "thread-1" } },
    );

    expect(turn2.stopReason).toBe("stop");
    expect(calls[1]?.nativeSessionId).toBe("agy-session-1");
    expect(calls[1]?.prompt).toBe("Follow up");

    // Ephemeral title generation does NOT reuse or overwrite the thread's native session.
    const titleTurn = await models.completeSimple(
      model,
      {
        systemPrompt: "Generate a short title.",
        messages: [{ role: "user", content: "Earlier question", timestamp: 5 }],
      },
      {
        headers: { "x-opencode-session": "thread-1" },
        sessionId: "thread-1:title",
        cacheRetention: "none",
      },
    );

    expect(titleTurn.stopReason).toBe("stop");
    expect(calls[2]?.ephemeral).toBe(true);
    expect(calls[2]?.sandboxMode).toBe("read-only");
    expect(calls[2]?.nativeSessionId).toBeUndefined();

    // Owner-checked unregister does not delete a newer registration.
    const unregisterReplacement = registry.registerThread("thread-1", {
      cwd: "/tmp/project-b",
      getSandboxMode: async () => "read-only",
    });
    unregister();

    await models.completeSimple(
      model,
      { messages: [{ role: "user", content: "After stale unregister", timestamp: 6 }] },
      { headers: { "x-opencode-session": "thread-1" } },
    );
    expect(calls[3]?.cwd).toBe("/tmp/project-b");
    unregisterReplacement();
  });

  it("isolates subagent sessions from the root thread, rejects SSH threads, and cleans up on deleteThread", async () => {
    const dir = await makeTempDir();
    const calls: HarnessRunRequest[] = [];
    let sessionSeq = 0;

    const adapter: HarnessAdapter = {
      id: "codex",
      name: "Codex",
      detect: async () => "/usr/local/bin/codex",
      listModels: async () => [
        {
          id: "gpt-5-codex",
          name: "GPT-5 Codex",
          contextWindow: 200_000,
          maxTokens: 32_768,
          input: ["text"],
          reasoning: false,
          thinkingLevels: [],
        },
      ],
      runTurn: async (_bin, req, emit) => {
        calls.push(req);
        const id = req.nativeSessionId ?? `codex-session-${++sessionSeq}`;
        emit({ type: "session", sessionId: id });
        emit({ type: "text_delta", delta: `ok:${id}` });
        return { finalText: `ok:${id}`, nativeSessionId: id };
      },
    };

    const registry = new ExternalHarnessRegistry({ dataRoot: dir, adapters: [adapter] });
    await registry.discover();
    const models = createModels();
    for (const provider of registry.createProviders()) {
      models.setProvider(provider);
    }
    const model = (await models.getAvailable("codex"))[0]!;

    const unregister = registry.registerThread("thread-root", {
      cwd: "/tmp/project",
      getSandboxMode: async () => "workspace-write",
      getRootSessionId: async () => "conv-root",
    });

    // Root turn creates codex-session-1.
    await models.completeSimple(
      model,
      { messages: [{ role: "user", content: "Root turn 1", timestamp: 1 }] },
      { headers: { "x-opencode-session": "thread-root" }, sessionId: "conv-root" },
    );
    expect(calls[0]?.nativeSessionId).toBeUndefined();

    // Subagent turn on the same Eta thread gets its own isolated native session instead of hijacking root.
    await models.completeSimple(
      model,
      { messages: [{ role: "user", content: "Subagent turn 1", timestamp: 2 }] },
      { headers: { "x-opencode-session": "thread-root" }, sessionId: "conv-sub-1" },
    );
    expect(calls[1]?.nativeSessionId).toBeUndefined();

    // Follow-up root turn resumes codex-session-1; follow-up subagent turn resumes codex-session-2.
    await models.completeSimple(
      model,
      { messages: [{ role: "user", content: "Root turn 2", timestamp: 3 }] },
      { headers: { "x-opencode-session": "thread-root" }, sessionId: "conv-root" },
    );
    await models.completeSimple(
      model,
      { messages: [{ role: "user", content: "Subagent turn 2", timestamp: 4 }] },
      { headers: { "x-opencode-session": "thread-root" }, sessionId: "conv-sub-1" },
    );
    expect(calls[2]?.nativeSessionId).toBe("codex-session-1");
    expect(calls[3]?.nativeSessionId).toBe("codex-session-2");

    // Deleting the Eta thread removes both root and subagent native session bindings.
    await registry.deleteThread("thread-root");
    await models.completeSimple(
      model,
      { messages: [{ role: "user", content: "Fresh after delete", timestamp: 5 }] },
      { headers: { "x-opencode-session": "thread-root" }, sessionId: "conv-root" },
    );
    expect(calls[4]?.nativeSessionId).toBeUndefined();
    unregister();

    // SSH threads fail fast rather than executing the local CLI against the empty local temp dir.
    const unregisterSsh = registry.registerThread("thread-ssh", {
      cwd: "/tmp/empty-local",
      getSandboxMode: async () => "workspace-write",
      sshTarget: "prod-gpu",
    });
    const sshCallsBefore = calls.length;
    const sshResult = await models.completeSimple(
      model,
      { messages: [{ role: "user", content: "Run remotely", timestamp: 6 }] },
      { headers: { "x-opencode-session": "thread-ssh" }, sessionId: "conv-ssh-root" },
    );
    expect(sshResult.stopReason).toBe("error");
    expect(sshResult.errorMessage).toContain("prod-gpu");
    expect(calls.length).toBe(sshCallsBefore);
    unregisterSsh();
  });

  it("sends only the latest image blocks over ACP and resumes without replaying history", async () => {
    const cwd = await makeTempDir();
    const fixture = await agyFixture(cwd);
    const adapter = createAntigravityAdapter({
      binaryPath: fixture.bin,
      runCmd: async () => ({ stdout: "neon\tNeon", stderr: "", exitCode: 0 }),
    });
    const registry = new ExternalHarnessRegistry({ dataRoot: cwd, adapters: [adapter] });
    await registry.discover();
    const models = createModels();
    for (const provider of registry.createProviders()) models.setProvider(provider);
    const model = (await models.getAvailable("antigravity"))[0]!;
    expect(model.input).toContain("image");
    const open = () =>
      registry.registerThread("photo", { cwd, getSandboxMode: async () => "read-only" });
    let unregister = open();
    const first = {
      type: "image" as const,
      mimeType: "image/gif",
      data: "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
    };
    const second = {
      type: "image" as const,
      mimeType: "video/mp4",
      data: "AAAAGGZ0eXBpc29tAAACAGlzb21tcDQx",
    };
    const context: Context = { messages: [] };
    for (const content of [
      [first],
      [{ type: "text" as const, text: "Compare" }, second, first],
      "Continue",
    ]) {
      if (content === "Continue") {
        unregister();
        unregister = open();
      }
      context.messages.push({ role: "user", content, timestamp: Date.now() });
      const reply = await models.completeSimple(model, context, { sessionId: "photo" });
      expect(reply.stopReason).toBe("stop");
      context.messages.push(reply);
    }
    await registry.dispose();
    const trace = await fixture.trace();
    expect(trace.filter((line) => line.argv)).toEqual(Array(2).fill({ argv: ["acp", "--stdio"] }));
    expect(trace.filter((line) => line.method === "session/new")).toHaveLength(1);
    expect(trace.filter((line) => line.method === "session/resume")).toHaveLength(1);
    expect(
      trace.filter((line) => line.method === "session/prompt").map((line) => line.params),
    ).toEqual([
      { sessionId: "native", prompt: [first] },
      {
        sessionId: "native",
        prompt: [
          { type: "text", text: "Compare" },
          {
            type: "resource",
            resource: {
              uri: "attachment://video-1.mp4",
              mimeType: "video/mp4",
              blob: second.data,
            },
          },
          first,
        ],
      },
      { sessionId: "native", prompt: [{ type: "text", text: "Continue" }] },
    ]);
  });

  it("advertises text-only input, rejects image attachments, and isolates subagents fail-closed when getRootSessionId fails", async () => {
    const dir = await makeTempDir();
    const calls: HarnessRunRequest[] = [];
    let sessionSeq = 0;

    const adapter: HarnessAdapter = {
      id: "codex",
      name: "Codex",
      detect: async () => "/usr/local/bin/codex",
      listModels: async () => [
        {
          id: "gpt-5-codex",
          name: "GPT-5 Codex",
          contextWindow: 200_000,
          maxTokens: 32_768,
          input: ["text", "image"],
          reasoning: false,
          thinkingLevels: [],
        },
      ],
      runTurn: async (_bin, req, emit) => {
        calls.push(req);
        const id = req.nativeSessionId ?? `codex-session-${++sessionSeq}`;
        emit({ type: "session", sessionId: id });
        emit({ type: "text_delta", delta: `ok:${id}` });
        return { finalText: `ok:${id}`, nativeSessionId: id };
      },
    };

    const registry = new ExternalHarnessRegistry({ dataRoot: dir, adapters: [adapter] });
    await registry.discover();
    const models = createModels();
    for (const provider of registry.createProviders()) {
      models.setProvider(provider);
    }
    const model = (await models.getAvailable("codex"))[0]!;
    expect(model.input).toEqual(["text"]);

    let failRootLookup = false;
    const unregister = registry.registerThread("thread-guard", {
      cwd: "/tmp/project",
      getSandboxMode: async () => "workspace-write",
      getRootSessionId: async () => {
        if (failRootLookup) throw new Error("storage unavailable");
        return "conv-root";
      },
    });

    // Image attachments fail explicitly instead of being silently dropped.
    const imageResult = await models.completeSimple(
      model,
      {
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "What is in this screenshot?" },
              { type: "image", data: "aGVsbG8=", mimeType: "image/png" },
            ],
            timestamp: 1,
          },
        ],
      },
      { headers: { "x-opencode-session": "thread-guard" }, sessionId: "conv-root" },
    );
    expect(imageResult.stopReason).toBe("error");
    expect(imageResult.errorMessage).toMatch(/image attachments/i);
    expect(calls).toHaveLength(0);

    // Root turn establishes codex-session-1.
    await models.completeSimple(
      model,
      { messages: [{ role: "user", content: "Root turn", timestamp: 2 }] },
      { headers: { "x-opencode-session": "thread-guard" }, sessionId: "conv-root" },
    );
    expect(calls[0]?.nativeSessionId).toBeUndefined();

    // If getRootSessionId fails transiently during a subagent turn, isolate fail-closed rather than reusing root.
    failRootLookup = true;
    await models.completeSimple(
      model,
      { messages: [{ role: "user", content: "Subagent turn", timestamp: 3 }] },
      { headers: { "x-opencode-session": "thread-guard" }, sessionId: "conv-sub-1" },
    );
    expect(calls[1]?.nativeSessionId).toBeUndefined();
    unregister();
  });

  it("keeps running tools up to date, nests subagent calls and forgets a lost conversation", async () => {
    const cwd = await makeTempDir();
    const native: (string | undefined)[] = [];
    const tool = {
      callId: "c1",
      rawName: "run_command",
      name: "bash",
      args: {},
      parentCallId: "agent:a",
    };
    const registry = new ExternalHarnessRegistry({
      dataRoot: cwd,
      adapters: [
        {
          id: "gemini",
          name: "Fake",
          detect: async () => "/fake",
          listModels: async () => [
            {
              id: "default",
              name: "Default",
              contextWindow: 1000,
              maxTokens: 100,
              input: ["text"],
              reasoning: false,
              thinkingLevels: [],
            },
          ],
          async runTurn(_binary, request, emit) {
            native.push(request.nativeSessionId);
            if (native.length === 2) {
              expect(request.freshPrompt).toContain("one");
              emit({ type: "session_reset" });
              throw new Error("gone");
            }
            emit({ type: "session", sessionId: "s1" });
            emit({ type: "tool_call", tool: { ...tool, status: "running" } });
            emit({ type: "tool_call", tool: { ...tool, status: "running", output: "half" } });
            return { finalText: "ok" };
          },
        },
      ],
    });
    await registry.discover();
    const models = createModels();
    for (const provider of registry.createProviders()) models.setProvider(provider);
    const model = (await models.getAvailable("gemini"))[0]!;
    registry.registerThread("t", { cwd, getSandboxMode: async () => "read-only" });
    const context: Context = {
      messages: [{ role: "user", content: "one", timestamp: 1 }],
    };
    const seen: string[] = [];
    const stream = models.streamSimple(model, context, { sessionId: "t" });
    for await (const event of stream) {
      if (!event.type.startsWith("toolcall")) continue;
      const block = "partial" in event && event.partial.content[0];
      const meta = block && block.type === "toolCall" && block.arguments.__etaHarnessTool;
      seen.push(`${event.type}:${JSON.stringify(meta)}`);
    }
    // Ended before the update, so the update is read from the message instead of raw deltas.
    expect(seen.map((line) => line.split(":")[0])).toEqual([
      "toolcall_start",
      "toolcall_delta",
      "toolcall_end",
      "toolcall_delta",
    ]);
    expect(seen.at(-1)).toContain('"output":"half"');
    expect(seen.at(-1)).toContain('"parentCallId":"agent:a"');
    context.messages.push(await stream.result(), { role: "user", content: "two", timestamp: 2 });
    await models.completeSimple(model, context, { sessionId: "t" });
    await models.completeSimple(model, context, { sessionId: "t" });
    expect(native).toEqual([undefined, "s1", undefined]);
  });

  it("claims the turns of its own models only", async () => {
    const dir = await makeTempDir();
    const registry = new ExternalHarnessRegistry({
      dataRoot: dir,
      adapters: [
        {
          id: "antigravity",
          name: "Antigravity",
          detect: async () => "/usr/local/bin/agy",
          listModels: async () => [
            {
              id: "gemini-4-neon",
              name: "Gemini Neon",
              contextWindow: 200_000,
              maxTokens: 32_768,
              input: ["text"],
              reasoning: false,
              thinkingLevels: [],
            },
          ],
          runTurn: async () => ({}),
        },
      ],
    });
    await registry.discover();
    const local = registry.createProviders()[0]!.getModels()[0]!;
    expect(registry.ownsTurn(local)).toBe(true);
    expect(registry.ownsTurn({ ...local, api: "google-generative-ai" })).toBe(false);
  });

  it("truncates mid-thread handoff history without splitting UTF-16 surrogate pairs", () => {
    // Position 🚀 so that slicing the trailing 12,000 code units lands on its low surrogate.
    const priorContent = `${"a".repeat(200)}🚀${"b".repeat(11_999)}`;
    const prompt = buildHarnessPrompt(
      {
        messages: [
          { role: "user", content: priorContent, timestamp: 1 },
          { role: "user", content: "Continue", timestamp: 2 },
        ],
      },
      { hasNativeSession: false },
    );
    expect(prompt.isWellFormed()).toBe(true);
    expect(prompt).toContain("...\n" + "b".repeat(11_999));
    expect(prompt).toContain("Continue");
  });

  it("preserves discovered harnesses on aborted discover, guards invalid timeouts/usage/surrogates, and avoids resurrecting deleted thread sessions", async () => {
    const dir = await makeTempDir();
    let releaseTurn!: () => void;
    const turnGate = new Promise<void>((resolve) => {
      releaseTurn = resolve;
    });
    let turnStarted!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      turnStarted = resolve;
    });

    const adapter: HarnessAdapter = {
      id: "codex",
      name: "Codex",
      detect: async (signal) => {
        if (signal?.aborted) throw new Error("aborted");
        return "/usr/local/bin/codex";
      },
      listModels: async () => [
        {
          id: "gpt-5-codex",
          name: "GPT-5 Codex",
          contextWindow: 200_000,
          maxTokens: 32_768,
          input: ["text"],
          reasoning: false,
          thinkingLevels: [],
        },
      ],
      runTurn: async (_bin, req, emit) => {
        if (req.prompt === "in-flight") {
          turnStarted();
          await turnGate;
          emit({ type: "session", sessionId: "zombie-session" });
          return { finalText: "late", nativeSessionId: "zombie-session" };
        }
        // Output with a surrogate pair straddling the 32_768 truncation boundary.
        const emojiOutput = `${"x".repeat(32_767)}🚀tail`;
        emit({
          type: "tool_call",
          tool: {
            callId: "t1",
            rawName: "bash",
            name: "bash",
            status: "settled",
            args: {},
            output: emojiOutput,
          },
        });
        emit({
          type: "usage",
          usage: {
            input: Number.NaN,
            output: -5,
            cacheRead: Number.POSITIVE_INFINITY,
            cacheWrite: 12,
          },
        });
        return { finalText: "ok" };
      },
    };

    const registry = new ExternalHarnessRegistry({
      dataRoot: dir,
      adapters: [adapter],
      discoverTimeoutMs: Number.NaN,
    });
    expect((await registry.discover()).map((item) => item.id)).toEqual(["codex"]);

    // An aborted discover must not clear previously discovered harnesses.
    const aborted = new AbortController();
    aborted.abort();
    expect((await registry.discover(aborted.signal)).map((item) => item.id)).toEqual(["codex"]);

    const models = createModels();
    for (const provider of registry.createProviders()) models.setProvider(provider);
    const model = (await models.getAvailable("codex"))[0]!;

    const unregister = registry.registerThread("t-sanitize", {
      cwd: dir,
      getSandboxMode: async () => "read-only",
    });

    // Non-finite/negative usage does not poison totalTokens and tool output stays valid UTF-16.
    const reply = await models.completeSimple(
      model,
      { messages: [{ role: "user", content: "check", timestamp: 1 }] },
      { headers: { "x-opencode-session": "t-sanitize" } },
    );
    expect(reply.usage.totalTokens).toBe(12);
    const toolBlock = reply.content.find((block) => block.type === "toolCall");
    const meta =
      toolBlock?.type === "toolCall"
        ? (toolBlock.arguments[HARNESS_TOOL_META_KEY] as { output?: string })
        : undefined;
    expect(meta?.output?.isWellFormed()).toBe(true);

    // Deleting a thread while a turn is in flight must prevent the late turn from resurrecting its binding.
    const inFlight = models.completeSimple(
      model,
      { messages: [{ role: "user", content: "in-flight", timestamp: 2 }] },
      { headers: { "x-opencode-session": "t-sanitize" } },
    );
    await startedPromise;
    await registry.deleteThread("t-sanitize");
    releaseTurn();
    await inFlight;

    const reopenedStore = new ExternalHarnessSessionStore(dir);
    expect(await reopenedStore.get("t-sanitize", "codex")).toBeUndefined();
    unregister();
  });
});

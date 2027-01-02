import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  createAntigravityAdapter,
  parseAntigravityModels,
  parseAntigravityUsage,
} from "../src/adapters/antigravity.ts";
import {
  buildCodexArgs,
  createCodexAdapter,
  parseCodexConfiguredModel,
  parseCodexModelsCache,
  parseCodexWhamUsage,
} from "../src/adapters/codex.ts";
import { buildPiArgs, createPiAdapter, parsePiModelsList } from "../src/adapters/pi.ts";
import { agyFixture } from "./agy-fixture.ts";
import type { HarnessStreamEvent } from "../src/types.ts";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "eta-harness-test-"));
  tempDirs.push(dir);
  return dir;
}

async function makeExecutableScript(dir: string, name: string, jsBody: string): Promise<string> {
  const filePath = join(dir, name);
  await writeFile(filePath, `#!/usr/bin/env node\n${jsBody}\n`, "utf8");
  await chmod(filePath, 0o755);
  return filePath;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("Antigravity adapter", () => {
  it("parses `agy models` TSV output and collapses effort variants into families", () => {
    const raw = [
      "gemini-4-neon-high\tGemini Neon (High)",
      "gemini-4-neon-xhigh\tGemini Neon (XHigh)",
      "gemini-4-neon-medium\tGemini Neon (Medium)",
      "gemini-4-neon-low\tGemini Neon (Low)",
      "claude-opus-5-5-low\tClaude Opus 5.5 (Low)",
      "claude-opus-5-5-high\tClaude Opus 5.5 (High)",
      "gemini-pro-orchestrator\tOrchestrator (Carbon)",
      "gemini-4-neon-high\tDuplicate Should Be Ignored",
    ].join("\n");

    const models = parseAntigravityModels(raw);
    expect(models).toHaveLength(3);
    expect(models[0]).toMatchObject({
      id: "gemini-4-neon",
      name: "Gemini Neon",
      reasoning: true,
      thinkingLevels: ["low", "medium", "high", "xhigh"],
    });
    expect(models[1]).toMatchObject({
      id: "claude-opus-5-5",
      name: "Claude Opus 5.5",
      reasoning: true,
      thinkingLevels: ["low", "high"],
    });
    expect(models[2]).toMatchObject({
      id: "gemini-pro-orchestrator",
      name: "Orchestrator (Carbon)",
      reasoning: false,
      thinkingLevels: [],
    });
  });

  it("maps ACP model, effort, tools, thought deltas and usage without replaying loaded messages", async () => {
    const cwd = await makeTempDir();
    const { bin, trace } = await agyFixture(cwd, "legacy");
    const events: HarnessStreamEvent[] = [];
    const turn = await createAntigravityAdapter().runTurn(
      bin,
      {
        cwd,
        modelId: "neon-high",
        thinkingLevel: "low",
        nativeSessionId: "native",
        sandboxMode: "workspace-write",
        prompt: "inspect",
      },
      (event) => events.push(event),
    );
    expect(turn).toEqual({
      nativeSessionId: "native",
      finalText: "Hello 世界",
      usage: { input: 10, output: 5, cacheRead: 2, cacheWrite: 0 },
    });
    const frames = await trace();
    expect(frames.find((row) => row.method === "session/load")?.params).toMatchObject({
      sessionId: "native",
      cwd,
    });
    expect(
      frames.filter((row) => row.method === "session/set_config_option").map((row) => row.params),
    ).toEqual([
      { sessionId: "native", configId: "model", value: "neon" },
      { sessionId: "native", configId: "thought_level", value: "high" },
      { sessionId: "native", configId: "mode", value: "accept-edits" },
    ]);
    expect(events).toContainEqual({ type: "thinking_delta", delta: "Checking" });
    expect(events.filter((e) => e.type === "usage")).toHaveLength(1);
    expect(events.filter((e) => e.type === "tool_call").map((e) => e.tool)).toMatchObject([
      {
        callId: "native-call",
        name: "bash",
        args: { command: "echo hi", cwd: "/project" },
        status: "running",
      },
      {
        callId: "native-call",
        name: "bash",
        description: "echo hi",
        output: "hi\n",
        status: "settled",
      },
      { callId: "read", name: "read", args: { path: "missing.txt" }, status: "pending" },
      {
        callId: "read",
        name: "read",
        description: "Read missing.txt",
        status: "error",
        isError: true,
        output: "Missing file",
      },
    ]);
  });

  it("retains paths and edits across updates, formats diffs, and never marks unfinished tools successful", async () => {
    const cwd = await makeTempDir();
    const { bin } = await agyFixture(cwd, "edit");
    const events: HarnessStreamEvent[] = [];
    await createAntigravityAdapter().runTurn(
      bin,
      { cwd, modelId: "neon", prompt: "edit", sandboxMode: "workspace-write" },
      (e) => events.push(e),
    );
    expect(events.filter((e) => e.type === "tool_call").map((e) => e.tool)).toMatchObject([
      { name: "edit", status: "running", args: { path: "script.js" } },
      {
        name: "edit",
        status: "settled",
        args: { path: "script.js", edits: [{ old_string: "a", new_string: "b" }] },
        output: "script.js\n- a\n+ b",
      },
      { name: "search", description: "Search *.js in src", args: { path: "src", pattern: "*.js" } },
      { name: "bash", status: "pending" },
      { name: "bash", status: "stopped" },
    ]);
  });

  it("sends native GIF as image block and native MP4 as embedded resource blob over ACP", async () => {
    const cwd = await makeTempDir();
    const { bin, trace } = await agyFixture(cwd);
    const gif = {
      type: "image" as const,
      mimeType: "image/gif",
      data: "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
    };
    const mp4 = {
      type: "image" as const,
      mimeType: "video/mp4",
      data: Buffer.from("000000186674797069736f6d0000020069736f6d6d703431", "hex").toString(
        "base64",
      ),
    };
    await createAntigravityAdapter().runTurn(
      bin,
      {
        cwd,
        modelId: "neon",
        prompt: "Analyze motion",
        sandboxMode: "read-only",
        images: [gif, mp4],
      },
      () => {},
    );
    const promptFrame = (await trace()).find((row) => row.method === "session/prompt");
    expect(promptFrame?.params).toEqual({
      sessionId: "native",
      prompt: [
        { type: "text", text: "Analyze motion" },
        { type: "image", mimeType: "image/gif", data: gif.data },
        {
          type: "resource",
          resource: {
            uri: "attachment://video-1.mp4",
            mimeType: "video/mp4",
            blob: mp4.data,
          },
        },
      ],
    });
  });

  it("fails closed when Antigravity ACP lacks embeddedContext for video attachments", async () => {
    const cwd = await makeTempDir();
    const { bin, trace } = await agyFixture(cwd, "no-embedded-context");
    await expect(
      createAntigravityAdapter().runTurn(
        bin,
        {
          cwd,
          modelId: "neon",
          prompt: "Watch",
          sandboxMode: "read-only",
          images: [{ type: "image", mimeType: "video/mp4", data: "AAAA" }],
        },
        () => {},
      ),
    ).rejects.toThrow(/video attachments/);
    expect((await trace()).some((row) => row.method === "session/prompt")).toBe(false);
  });

  it("rejects invalid or excess images before starting agy", async () => {
    const cwd = await makeTempDir();
    const image = { type: "image" as const, mimeType: "image/png", data: "YQ==" };
    for (const images of [
      [{ ...image, data: "not base64" }],
      [{ ...image, mimeType: "image/svg+xml" }],
      Array.from({ length: 21 }, () => image),
    ]) {
      await expect(
        createAntigravityAdapter().runTurn(
          "missing-agy",
          { cwd, modelId: "neon", prompt: "", sandboxMode: "read-only", images },
          () => {},
        ),
      ).rejects.toThrow(/Antigravity image/);
    }
    await expect(
      createAntigravityAdapter().runTurn(
        "missing-agy",
        {
          cwd,
          modelId: "neon",
          prompt: "",
          sandboxMode: "read-only",
          images: [{ type: "image", mimeType: "video/mp4", data: "not base64" }],
        },
        () => {},
      ),
    ).rejects.toThrow(/Antigravity video/);
  });

  it("answers an open permission as cancelled when the caller stops the turn", async () => {
    const cwd = await makeTempDir();
    const { bin, trace } = await agyFixture(cwd, "permission");
    const controller = new AbortController();
    let retracted = false;
    await expect(
      createAntigravityAdapter().runTurn(
        bin,
        {
          cwd,
          modelId: "neon",
          prompt: "ask",
          sandboxMode: "workspace-write",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
          requestPermission: async (_, signal) => {
            controller.abort();
            retracted = signal.aborted;
            return true;
          },
        },
        () => {},
      ),
    ).rejects.toThrow(/aborted/i);
    expect(retracted).toBe(true);
    expect((await trace()).find((row) => row.id === 24)?.result).toEqual({
      outcome: { outcome: "cancelled" },
    });
  });

  it.each(["full", "ask", "deny", "ephemeral"])(
    "scopes ACP permission decisions to one request (%s)",
    async (scenario) => {
      const cwd = await makeTempDir();
      const { bin, trace } = await agyFixture(cwd, "permission");
      const full = scenario === "full" || scenario === "ephemeral";
      const received: string[] = [];
      await createAntigravityAdapter().runTurn(
        bin,
        {
          cwd,
          modelId: "neon",
          thinkingLevel: "xhigh",
          prompt: "test",
          ephemeral: scenario === "ephemeral",
          nativeSessionId: "native",
          sandboxMode: full ? "danger-full-access" : "workspace-write",
          requestPermission: async (tool) => {
            received.push(String(tool.args.command));
            return scenario === "ask";
          },
        },
        () => {},
      );
      const frames = await trace();
      expect(received).toEqual(full ? [] : ["echo hi"]);
      expect(frames[0]?.argv).toEqual([
        "acp",
        "--stdio",
        ...(scenario === "full" ? ["--dangerously-skip-permissions"] : []),
      ]);
      expect(frames.find((f) => f.id === 24)?.result).toEqual({
        outcome: {
          outcome: "selected",
          optionId: scenario === "full" || scenario === "ask" ? "once" : "deny",
        },
      });
      expect(frames).toContainEqual(
        expect.objectContaining({
          params: { sessionId: "native", configId: "thought_level", value: "xhigh" },
        }),
      );
      if (scenario === "ephemeral") {
        expect(frames.some((f) => f.method === "session/new")).toBe(true);
        expect(frames).toContainEqual(
          expect.objectContaining({
            params: { sessionId: "native", configId: "mode", value: "plan" },
          }),
        );
      }
    },
  );

  it.each([
    ["lost", /session not found/],
    ["signed-out", /not signed in.*`agy`/],
    ["text-only", /image attachments/],
    ["fail-exit", /exited .*7/],
  ] as const)("fails closed on %s", async (scenario, error) => {
    const cwd = await makeTempDir();
    const { bin, trace } = await agyFixture(cwd, scenario);
    await expect(
      createAntigravityAdapter().runTurn(
        bin,
        {
          cwd,
          modelId: "neon",
          prompt: "test",
          sandboxMode: "read-only",
          nativeSessionId: "native",
          images: [{ type: "image", data: "aGk=", mimeType: "image/png" }],
        },
        () => {},
      ),
    ).rejects.toThrow(error);
    const frames = await trace();
    expect(frames.some((f) => f.method === "session/new")).toBe(false);
    if (scenario === "text-only" || scenario === "lost")
      expect(frames.some((f) => f.method === "session/prompt")).toBe(false);
  });

  it("cancels the admitted ACP session before releasing its process", async () => {
    const cwd = await makeTempDir();
    const { bin, trace } = await agyFixture(cwd, "cancel");
    const controller = new AbortController();
    await expect(
      createAntigravityAdapter().runTurn(
        bin,
        {
          cwd,
          modelId: "neon",
          prompt: "slow",
          sandboxMode: "workspace-write",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        },
        (event) => {
          if (event.type === "text_delta") controller.abort();
        },
      ),
    ).rejects.toThrow(/aborted/i);
    expect((await trace()).at(-1)).toMatchObject({
      method: "session/cancel",
      params: { sessionId: "native" },
    });
  });

  it("preserves a completed ACP turn when teardown must terminate a lingering process", async () => {
    const cwd = await makeTempDir();
    const { bin } = await agyFixture(cwd, "stay-alive");
    const turn = await createAntigravityAdapter().runTurn(
      bin,
      {
        cwd,
        modelId: "neon",
        prompt: "finish",
        sandboxMode: "workspace-write",
      },
      () => {},
    );
    expect(turn).toEqual({
      nativeSessionId: "native",
      finalText: "completed before teardown",
      usage: undefined,
    });
  }, 10_000);

  it("preserves a completed ACP turn when a lingering child traps SIGTERM and exits non-zero", async () => {
    const cwd = await makeTempDir();
    const { bin } = await agyFixture(cwd, "trap-sigterm");
    const turn = await createAntigravityAdapter().runTurn(
      bin,
      {
        cwd,
        modelId: "neon",
        prompt: "finish",
        sandboxMode: "workspace-write",
      },
      () => {},
    );
    expect(turn).toEqual({
      nativeSessionId: "native",
      finalText: "completed before trapped sigterm",
      usage: undefined,
    });
  }, 10_000);

  it("parses `agy usage --json` grouped quota buckets and TSV fallback", () => {
    const json = JSON.stringify({
      status: "SUCCESS",
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [
                {
                  id: "gemini-weekly",
                  name: "Weekly Limit Remaining",
                  window: "weekly",
                  remaining_fraction: 0.9148,
                  reset_time: "2026-12-26T21:56:00Z",
                },
                {
                  id: "gemini-5h",
                  name: "Five Hour Limit Remaining",
                  window: "5h",
                  remaining_fraction: 0.865,
                  reset_time: "2026-12-20T14:46:09Z",
                },
              ],
            },
            {
              name: "Claude and GPT models",
              buckets: [
                {
                  id: "3p-weekly",
                  name: "Weekly Limit Remaining",
                  window: "weekly",
                  remaining_fraction: 0.682,
                  reset_time: "2026-12-27T06:01:06Z",
                },
                {
                  id: "3p-5h",
                  name: "Five Hour Limit Remaining",
                  window: "5h",
                  remaining_fraction: 1,
                },
              ],
            },
          ],
        },
      },
    });

    const windows = parseAntigravityUsage(json);
    expect(windows).toHaveLength(4);
    expect(windows[0]).toMatchObject({
      id: "gemini-weekly",
      group: "Gemini Models",
      name: "Weekly limit",
      usedPercent: 8.5,
      windowMinutes: 10080,
      resetsAt: Date.parse("2026-12-26T21:56:00Z"),
    });
    expect(windows[3]).toMatchObject({
      id: "3p-5h",
      group: "Claude and GPT models",
      name: "5h limit",
      usedPercent: 0,
      windowMinutes: 300,
    });

    const tsvWindows = parseAntigravityUsage(
      "Gemini Models\tWeekly Limit Remaining\t91%\t2026-12-26T21:56:00Z\n",
    );
    expect(tsvWindows).toHaveLength(1);
    expect(tsvWindows[0]).toMatchObject({
      group: "Gemini Models",
      usedPercent: 9,
      windowMinutes: 10080,
    });
  });
});

describe("Codex adapter", () => {
  it("parses models_cache.json filtering hidden models and mapping reasoning levels", () => {
    const json = JSON.stringify({
      models: [
        {
          slug: "gpt-5.4",
          display_name: "GPT-5.4",
          visibility: "list",
          context_window: 272000,
          supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }, { effort: "xhigh" }],
          input_modalities: ["text", "image"],
        },
        {
          slug: "internal-hidden",
          visibility: "hidden",
        },
      ],
    });

    const models = parseCodexModelsCache(json);
    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({
      id: "gpt-5.4",
      name: "GPT-5.4",
      contextWindow: 272000,
      input: ["text", "image"],
      reasoning: true,
      thinkingLevels: ["low", "high", "xhigh"],
    });

    const codexQuota = parseCodexWhamUsage(
      {
        rate_limit: {
          primary_window: { used_percent: 14, limit_window_seconds: 18000, reset_at: 1800000000 },
          secondary_window: {
            used_percent: 32,
            limit_window_seconds: 604800,
            reset_after_seconds: 3600,
          },
        },
      },
      1_700_000_000_000,
    );
    expect(codexQuota).toEqual([
      {
        id: "primary",
        name: "5h limit",
        usedPercent: 14,
        windowMinutes: 300,
        resetsAt: 1_800_000_000_000,
      },
      {
        id: "secondary",
        name: "Weekly limit",
        usedPercent: 32,
        windowMinutes: 10080,
        resetsAt: 1_700_003_600_000,
      },
    ]);
  });

  it("builds fresh and resumed `codex exec` args correctly", () => {
    const fresh = buildCodexArgs({
      modelId: "gpt-5.4",
      prompt: "fix bug",
      cwd: "/tmp/repo",
      sandboxMode: "workspace-write",
      thinkingLevel: "high",
    });
    expect(fresh).toEqual([
      "exec",
      "--json",
      "--model",
      "gpt-5.4",
      "--skip-git-repo-check",
      "--sandbox",
      "workspace-write",
      "-c",
      "model_reasoning_effort=high",
      "-",
    ]);

    const resumed = buildCodexArgs({
      modelId: "gpt-5.4",
      prompt: "next step",
      cwd: "/tmp/repo",
      sandboxMode: "danger-full-access",
      nativeSessionId: "thread-abc",
    });
    expect(resumed).toEqual([
      "exec",
      "resume",
      "thread-abc",
      "--json",
      "--model",
      "gpt-5.4",
      "--skip-git-repo-check",
      "--sandbox",
      "danger-full-access",
      "-",
    ]);
  });

  it("streams Codex NDJSON thread, reasoning, command, agent_message, and usage events", async () => {
    const dir = await makeTempDir();
    const bin = await makeExecutableScript(
      dir,
      "fake-codex",
      `
const events = [
  { type: "thread.started", thread_id: "codex-thread-9" },
  { type: "item.started", item: { id: "cmd-1", type: "command_execution", command: "ls -la" } },
  { type: "item.completed", item: { id: "cmd-1", type: "command_execution", command: "ls -la", aggregated_output: "README.md\\n", exit_code: 0 } },
  { type: "item.completed", item: { id: "r-1", type: "reasoning", text: "Checked workspace" } },
  { type: "item.completed", item: { id: "m-1", type: "agent_message", text: "Done!" } },
  { type: "turn.completed", usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 20 } },
];
for (const e of events) process.stdout.write(JSON.stringify(e) + "\\n");
`,
    );

    const adapter = createCodexAdapter();
    const received: HarnessStreamEvent[] = [];
    const result = await adapter.runTurn(
      bin,
      {
        modelId: "gpt-5.4",
        prompt: "inspect",
        cwd: dir,
        sandboxMode: "workspace-write",
      },
      (event) => received.push(event),
    );

    expect(result.nativeSessionId).toBe("codex-thread-9");
    expect(result.finalText).toBe("Done!");
    expect(result.usage).toEqual({ input: 100, output: 20, cacheRead: 40, cacheWrite: 0 });
    expect(received.filter((e) => e.type === "tool_call").map((e) => e.tool)).toEqual([
      {
        callId: "codex:cmd-1",
        rawName: "command_execution",
        name: "bash",
        status: "running",
        args: { command: "ls -la" },
        description: "ls -la",
      },
      {
        callId: "codex:cmd-1",
        rawName: "command_execution",
        name: "bash",
        status: "settled",
        args: { command: "ls -la" },
        description: "ls -la",
        output: "README.md\n",
      },
    ]);
  });

  it("rejects flag-injecting Codex CLI tokens and oversized quota responses", async () => {
    expect(() =>
      buildCodexArgs({
        modelId: "--dangerously-bypass-approvals-and-sandbox",
        prompt: "hi",
        cwd: "/tmp",
        sandboxMode: "read-only",
      }),
    ).toThrow(/Invalid Codex model ID/);
    expect(() =>
      buildCodexArgs({
        modelId: "gpt-5.3-codex",
        nativeSessionId: "--full-auto",
        prompt: "hi",
        cwd: "/tmp",
        sandboxMode: "read-only",
      }),
    ).toThrow(/Invalid Codex session ID/);
    expect(() =>
      buildCodexArgs({
        modelId: "gpt-5.3-codex",
        thinkingLevel: "low\napproval_policy=never" as never,
        prompt: "hi",
        cwd: "/tmp",
        sandboxMode: "read-only",
      }),
    ).toThrow(/Invalid Codex thinking level/);

    const dir = await makeTempDir();
    await writeFile(
      join(dir, "auth.json"),
      JSON.stringify({ tokens: { access_token: "tok", account_id: "acct" } }),
    );
    const adapter = createCodexAdapter({
      codexHome: dir,
      fetch: async () => new Response("x".repeat(1024 * 1024 + 16), { status: 200 }),
    });
    await expect(adapter.readQuota?.("codex")).rejects.toThrow(/maximum allowed size/i);

    const overflowHeaderAdapter = createCodexAdapter({
      codexHome: dir,
      fetch: async () =>
        new Response("{}", {
          status: 200,
          headers: { "content-length": "9".repeat(400) },
        }),
    });
    await expect(overflowHeaderAdapter.readQuota?.("codex")).rejects.toThrow(
      /maximum allowed size/i,
    );
  });

  it("ignores non-finite usage fields, falls back from overflow reset_at to reset_after_seconds, and scopes config.toml to top-level model", () => {
    const quota = parseCodexWhamUsage(
      {
        rate_limit: {
          primary_window: {
            used_percent: 25,
            limit_window_seconds: Number.POSITIVE_INFINITY,
            reset_at: 1e20,
            reset_after_seconds: 120,
          },
        },
      },
      1_700_000_000_000,
    );
    expect(quota).toEqual([
      {
        id: "primary",
        name: "5h limit",
        usedPercent: 25,
        resetsAt: 1_700_000_120_000,
      },
    ]);

    expect(parseCodexConfiguredModel('[profiles.fast]\nmodel = "o4-mini"\n')).toBeUndefined();
    expect(
      parseCodexConfiguredModel(
        '# model = "ignored"\nmodel = "gpt-5.4" # default\n[profiles.fast]\nmodel = "o4-mini"\n',
      ),
    ).toBe("gpt-5.4");
  });

  it("sanitizes negative/array Codex turn usage and rejects non-object auth.json payloads", async () => {
    const dir = await makeTempDir();
    await writeFile(join(dir, "auth.json"), JSON.stringify({ tokens: ["invalid"] }), "utf8");
    const adapter = createCodexAdapter({
      codexHome: dir,
      spawnStream: async (_bin, _args, opts) => {
        opts.onLine(
          JSON.stringify({
            type: "item.completed",
            item: { id: "m1", type: "agent_message", text: "ok" },
          }),
        );
        opts.onLine(
          JSON.stringify({
            type: "turn.completed",
            usage: { input_tokens: -10, output_tokens: 7, cached_input_tokens: -2 },
          }),
        );
        return { exitCode: 0, stderr: "" };
      },
    });

    expect(await adapter.supportsQuota?.("codex")).toBe(false);
    const result = await adapter.runTurn(
      "codex",
      { modelId: "gpt-5.4", prompt: "hi", cwd: dir, sandboxMode: "read-only" },
      () => {},
    );
    expect(result.usage).toEqual({ input: 0, output: 7, cacheRead: 0, cacheWrite: 0 });
  });
});

describe("Pi adapter", () => {
  it("parses `pi --list-models` tabular output", () => {
    const raw = [
      "provider        model                      context  max-out  thinking  images",
      "anthropic       claude-sonnet-4-5          200K     64K      yes       yes",
      "openai-codex    gpt-5.4                    1.0M     128K     yes       no",
    ].join("\n");

    const models = parsePiModelsList(raw);
    expect(models).toHaveLength(2);
    expect(models[0]).toMatchObject({
      id: "anthropic/claude-sonnet-4-5",
      name: "claude-sonnet-4-5 (anthropic)",
      contextWindow: 200_000,
      maxTokens: 64_000,
      reasoning: true,
      input: ["text", "image"],
    });
    expect(models[1]).toMatchObject({
      id: "openai-codex/gpt-5.4",
      contextWindow: 1_000_000,
      maxTokens: 128_000,
      input: ["text"],
    });
  });

  it("builds `pi` args for read-only, ephemeral, and resumed turns", () => {
    const ephemeralArgs = buildPiArgs(
      {
        modelId: "anthropic/claude-sonnet-4-5",
        prompt: "summarize",
        cwd: "/tmp/repo",
        sandboxMode: "read-only",
        ephemeral: true,
        thinkingLevel: "medium",
      },
      undefined,
    );

    expect(ephemeralArgs).toEqual([
      "--mode",
      "json",
      "-p",
      "--model",
      "anthropic/claude-sonnet-4-5",
      "--thinking",
      "medium",
      "--no-session",
      "--no-tools",
      "--",
      "summarize",
    ]);

    const resumedReadOnly = buildPiArgs(
      {
        modelId: "anthropic/claude-sonnet-4-5",
        prompt: "inspect",
        cwd: "/tmp/repo",
        sandboxMode: "read-only",
      },
      "sess-123",
      ["/tmp/ext-with-tools"],
    );

    expect(resumedReadOnly).toEqual([
      "--mode",
      "json",
      "-p",
      "--model",
      "anthropic/claude-sonnet-4-5",
      "--session-id",
      "sess-123",
      "--tools",
      "read",
      "--",
      "inspect",
    ]);

    const fullAccessWithExt = buildPiArgs(
      {
        modelId: "anthropic/claude-sonnet-4-5",
        prompt: "run",
        cwd: "/tmp/repo",
        sandboxMode: "danger-full-access",
      },
      "sess-123",
      ["/tmp/ext-with-tools"],
    );

    expect(fullAccessWithExt).toEqual([
      "--mode",
      "json",
      "-p",
      "--model",
      "anthropic/claude-sonnet-4-5",
      "--session-id",
      "sess-123",
      "-e",
      "/tmp/ext-with-tools",
      "--",
      "run",
    ]);

    expect(() =>
      buildPiArgs(
        {
          modelId: "--no-tools",
          prompt: "hi",
          cwd: "/tmp",
          sandboxMode: "read-only",
        },
        undefined,
      ),
    ).toThrow(/Invalid Pi model ID/);
    expect(() =>
      buildPiArgs(
        {
          modelId: "anthropic/claude-sonnet-4-5",
          prompt: "hi",
          cwd: "/tmp",
          sandboxMode: "danger-full-access",
        },
        "--inject",
      ),
    ).toThrow(/Invalid Pi session ID/);
    expect(() =>
      buildPiArgs(
        {
          modelId: "anthropic/claude-sonnet-4-5",
          prompt: "hi",
          cwd: "/tmp",
          sandboxMode: "danger-full-access",
        },
        "sess-1",
        ["--evil-flag"],
      ),
    ).toThrow(/Invalid Pi extension path/);
  });

  it("refuses non-ephemeral workspace-write turns instead of silently running Pi unsandboxed", async () => {
    const dir = await makeTempDir();
    let spawned = false;
    const adapter = createPiAdapter({
      spawnStream: async () => {
        spawned = true;
        return { exitCode: 0, stderr: "" };
      },
    });

    await expect(
      adapter.runTurn(
        "/usr/local/bin/pi",
        {
          modelId: "anthropic/claude-sonnet-4-5",
          prompt: "edit files",
          cwd: dir,
          sandboxMode: "workspace-write",
        },
        () => {},
      ),
    ).rejects.toThrow(/workspace-write/i);
    expect(spawned).toBe(false);
  });

  it("streams Pi NDJSON session, thinking, text, and tool events", async () => {
    const dir = await makeTempDir();
    const bin = await makeExecutableScript(
      dir,
      "fake-pi",
      `
const events = [
  { type: "session", id: "pi-sess-42" },
  { type: "message_update", assistantMessageEvent: { type: "thinking_delta", delta: "Planning..." } },
  { type: "tool_execution_start", toolCallId: "call-1", toolName: "read", args: { path: "README.md" } },
  { type: "tool_execution_end", toolCallId: "call-1", toolName: "read", result: { content: [{ type: "text", text: "# Hello" }] }, isError: false },
  { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "All good." } },
  { type: "turn_end", message: { role: "assistant", usage: { input: 50, output: 12, cacheRead: 5, cacheWrite: 0 } } },
];
for (const e of events) process.stdout.write(JSON.stringify(e) + "\\n");
`,
    );

    const adapter = createPiAdapter();
    const received: HarnessStreamEvent[] = [];
    const result = await adapter.runTurn(
      bin,
      {
        modelId: "anthropic/claude-sonnet-4-5",
        prompt: "check readme",
        cwd: dir,
        sandboxMode: "danger-full-access",
      },
      (event) => received.push(event),
    );

    expect(result.nativeSessionId).toBe("pi-sess-42");
    expect(result.finalText).toBe("All good.");
    expect(result.usage).toEqual({ input: 50, output: 12, cacheRead: 5, cacheWrite: 0 });
    expect(received.filter((e) => e.type === "tool_call").map((e) => e.tool)).toEqual([
      {
        callId: "call-1",
        rawName: "read",
        name: "read",
        status: "running",
        args: { path: "README.md" },
        description: "Read README.md",
      },
      {
        callId: "call-1",
        rawName: "read",
        name: "read",
        status: "settled",
        args: { path: "README.md" },
        description: "Read README.md",
        output: "# Hello",
      },
    ]);
  });

  it("skips table separator rows in parsePiModelsList and sanitizes negative/array Pi usage", async () => {
    const models = parsePiModelsList(
      [
        "provider  model  context  max-out  thinking  images",
        "--------  -----  -------  -------  --------  ------",
        "anthropic claude-sonnet-4-5 200K 64K yes yes",
      ].join("\n"),
    );
    expect(models.map((m) => m.id)).toEqual(["anthropic/claude-sonnet-4-5"]);

    const dir = await makeTempDir();
    const adapter = createPiAdapter({
      spawnStream: async (_bin, _args, opts) => {
        opts.onLine(
          JSON.stringify({
            type: "turn_end",
            message: {
              role: "assistant",
              usage: { input: -5, output: 9, cacheRead: -1, cacheWrite: 0 },
              content: [{ type: "text", text: "hi" }],
            },
          }),
        );
        return { exitCode: 0, stderr: "" };
      },
    });
    const result = await adapter.runTurn(
      "pi",
      {
        modelId: "anthropic/claude-sonnet-4-5",
        prompt: "hi",
        cwd: dir,
        sandboxMode: "danger-full-access",
      },
      () => {},
    );
    expect(result.usage).toEqual({ input: 0, output: 9, cacheRead: 0, cacheWrite: 0 });
  });
});

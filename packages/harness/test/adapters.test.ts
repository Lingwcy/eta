import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  buildAntigravityArgs,
  createAntigravityAdapter,
  parseAntigravityModels,
  parseAntigravityUsage,
} from "../src/adapters/antigravity.ts";
import {
  buildCodexArgs,
  createCodexAdapter,
  parseCodexModelsCache,
  parseCodexWhamUsage,
} from "../src/adapters/codex.ts";
import { buildPiArgs, createPiAdapter, parsePiModelsList } from "../src/adapters/pi.ts";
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

  it("builds `agy` args with `--effort` for family IDs and omits `--effort` for fixed-effort IDs", () => {
    const familyArgs = buildAntigravityArgs({
      modelId: "gemini-4-neon",
      prompt: "Reply OK",
      cwd: "/tmp/work",
      sandboxMode: "read-only",
      nativeSessionId: "conv-123",
      thinkingLevel: "high",
    });

    expect(familyArgs).toEqual([
      "--output-format",
      "stream-json",
      "--model",
      "gemini-4-neon",
      "--conversation",
      "conv-123",
      "--effort",
      "high",
      "--mode",
      "plan",
      "-p=Reply OK",
    ]);

    const fixedEffortArgs = buildAntigravityArgs({
      modelId: "gemini-helium-medium",
      prompt: "Reply OK",
      cwd: "/tmp/work",
      sandboxMode: "workspace-write",
      thinkingLevel: "high",
    });

    expect(fixedEffortArgs).toEqual([
      "--output-format",
      "stream-json",
      "--model",
      "gemini-helium-medium",
      "--mode",
      "accept-edits",
      "-p=Reply OK",
    ]);
  });

  it("streams NDJSON events including structured tool calls, conversation_id, and usage", async () => {
    const dir = await makeTempDir();
    const bin = await makeExecutableScript(
      dir,
      "fake-agy",
      `
const events = [
  { event: "init", conversation_id: "agy-conv-1", init: {} },
  { event: "step_update", step_update: { step_type: "agent_response", thinking_delta: "Thinking..." } },
  { event: "step_update", step_update: { step_index: 2, state: "ACTIVE", step_type: "tool", tool_name: "run_command", tool_info: { name: "run_command", parameters: { CommandLine: "echo hi" } } } },
  { event: "step_update", step_update: { step_index: 2, state: "DONE", step_type: "tool", tool_name: "run_command", tool_info: { name: "run_command", parameters: { CommandLine: "echo hi" }, output: "hi\\n" } } },
  { event: "step_update", step_update: { step_type: "agent_response", text_delta: "Hello " } },
  { event: "step_update", step_update: { step_type: "agent_response", text_delta: "world" } },
  { event: "result", result: { conversation_id: "agy-conv-1", status: "SUCCESS", response: "Hello world", usage: { input_tokens: 10, output_tokens: 5, cache_read_tokens: 2 } } },
];
for (const e of events) process.stdout.write(JSON.stringify(e) + "\\n");
`,
    );

    const adapter = createAntigravityAdapter();
    const received: HarnessStreamEvent[] = [];
    const result = await adapter.runTurn(
      bin,
      {
        modelId: "gemini-4-neon",
        prompt: "hi",
        cwd: dir,
        sandboxMode: "workspace-write",
      },
      (event) => received.push(event),
    );

    expect(result.nativeSessionId).toBe("agy-conv-1");
    expect(result.finalText).toBe("Hello world");
    expect(result.usage).toEqual({ input: 10, output: 5, cacheRead: 2, cacheWrite: 0 });
    expect(received.some((e) => e.type === "thinking_delta" && e.delta === "Thinking...")).toBe(
      true,
    );
    const toolEvents = received.filter((e) => e.type === "tool_call").map((e) => e.tool);
    expect(toolEvents).toEqual([
      {
        callId: "agy:2",
        rawName: "run_command",
        name: "bash",
        status: "running",
        args: { command: "echo hi" },
        description: "echo hi",
      },
      {
        callId: "agy:2",
        rawName: "run_command",
        name: "bash",
        status: "settled",
        args: { command: "echo hi" },
        description: "echo hi",
        output: "hi\n",
      },
    ]);
    expect(
      received
        .filter((e) => e.type === "text_delta")
        .map((e) => e.delta)
        .join(""),
    ).toBe("Hello world");
  });

  it("kills child process cleanly when aborted", async () => {
    const dir = await makeTempDir();
    const bin = await makeExecutableScript(
      dir,
      "slow-agy",
      `
process.stdout.write(JSON.stringify({ event: "init", conversation_id: "agy-abort" }) + "\\n");
setTimeout(() => {}, 30000);
`,
    );

    const controller = new AbortController();
    const adapter = createAntigravityAdapter();
    const promise = adapter.runTurn(
      bin,
      {
        modelId: "gemini-4-neon-high",
        prompt: "slow",
        cwd: dir,
        sandboxMode: "workspace-write",
        signal: controller.signal,
      },
      (event) => {
        if (event.type === "session") controller.abort();
      },
    );

    await expect(promise).rejects.toThrow(/aborted/i);
  });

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
});

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { findLocalBinary, spawnStreamingCommand } from "../binary.ts";
import { buildHarnessToolCallUpdate } from "../tool-normalizer.ts";
import type {
  HarnessAdapter,
  HarnessModelSpec,
  HarnessQuotaWindow,
  HarnessRunRequest,
  HarnessThinkingLevel,
  HarnessUsage,
} from "../types.ts";

const VALID_LEVELS = new Set<HarnessThinkingLevel>([
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

const FALLBACK_CODEX_MODELS: readonly HarnessModelSpec[] = [
  {
    id: "gpt-5.3-codex",
    name: "GPT-5.3 Codex",
    contextWindow: 272_000,
    maxTokens: 128_000,
    input: ["text", "image"],
    reasoning: true,
    thinkingLevels: ["low", "medium", "high", "xhigh"],
  },
  {
    id: "gpt-5.2-codex",
    name: "GPT-5.2 Codex",
    contextWindow: 272_000,
    maxTokens: 128_000,
    input: ["text", "image"],
    reasoning: true,
    thinkingLevels: ["low", "medium", "high", "xhigh"],
  },
  {
    id: "o4-mini",
    name: "o4-mini",
    contextWindow: 200_000,
    maxTokens: 100_000,
    input: ["text", "image"],
    reasoning: true,
    thinkingLevels: ["low", "medium", "high"],
  },
];

function extractThinkingLevels(raw: unknown): HarnessThinkingLevel[] {
  if (!Array.isArray(raw)) return ["low", "medium", "high"];
  const levels: HarnessThinkingLevel[] = [];
  for (const entry of raw) {
    const val =
      typeof entry === "string"
        ? entry
        : entry && typeof entry === "object"
          ? ((entry as Record<string, unknown>).reasoningEffort ??
            (entry as Record<string, unknown>).effort)
          : undefined;
    if (typeof val === "string" && VALID_LEVELS.has(val as HarnessThinkingLevel)) {
      levels.push(val as HarnessThinkingLevel);
    }
  }
  return levels.length > 0 ? levels : ["low", "medium", "high"];
}

/**
 * Parse Codex CLI's `~/.codex/models_cache.json` catalog (matching Orca's codex model catalog schema).
 */
export function parseCodexModelsCache(rawJson: string): HarnessModelSpec[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return [];
  }
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { models?: unknown }).models)
      ? (parsed as { models: unknown[] }).models
      : parsed && typeof parsed === "object" && Array.isArray((parsed as { data?: unknown }).data)
        ? (parsed as { data: unknown[] }).data
        : [];

  const seen = new Set<string>();
  const models: HarnessModelSpec[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    if (row.hidden === true || row.visibility === "hidden" || row.visibility === "hide") continue;
    const id =
      (typeof row.model === "string" && row.model.trim()) ||
      (typeof row.slug === "string" && row.slug.trim()) ||
      (typeof row.id === "string" && row.id.trim()) ||
      "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name =
      (typeof row.displayName === "string" && row.displayName.trim()) ||
      (typeof row.display_name === "string" && row.display_name.trim()) ||
      id;
    const contextWindow =
      typeof row.contextWindow === "number" &&
      Number.isFinite(row.contextWindow) &&
      row.contextWindow > 0
        ? row.contextWindow
        : typeof row.context_window === "number" &&
            Number.isFinite(row.context_window) &&
            row.context_window > 0
          ? row.context_window
          : 272_000;
    const maxTokens =
      typeof row.maxOutputTokens === "number" &&
      Number.isFinite(row.maxOutputTokens) &&
      row.maxOutputTokens > 0
        ? row.maxOutputTokens
        : typeof row.max_output_tokens === "number" &&
            Number.isFinite(row.max_output_tokens) &&
            row.max_output_tokens > 0
          ? row.max_output_tokens
          : Math.min(128_000, contextWindow);
    const thinkingLevels = extractThinkingLevels(
      row.supportedReasoningEfforts ?? row.supported_reasoning_levels,
    );
    models.push({
      id,
      name,
      contextWindow,
      maxTokens,
      input: ["text", "image"],
      reasoning: true,
      thinkingLevels,
    });
  }
  return models;
}

const MAX_QUOTA_RESPONSE_BYTES = 1024 * 1024;

function validateCliToken(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith("-") || /[\s\0\r\n]/.test(trimmed)) {
    throw new Error(`Invalid Codex ${label}: ${JSON.stringify(value)}`);
  }
  return trimmed;
}

async function readBoundedJson(response: Response, maxBytes: number): Promise<unknown> {
  const headerLength = response.headers.get("content-length")?.trim();
  if (headerLength && /^\d+$/u.test(headerLength) && Number(headerLength) > maxBytes) {
    void response.body?.cancel().catch(() => {});
    throw new Error("Codex usage response exceeds maximum allowed size");
  }
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new Error("Codex usage response exceeds maximum allowed size");
    }
    return JSON.parse(text);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let completed = false;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) {
        completed = true;
        break;
      }
      total += part.value.byteLength;
      if (total > maxBytes) {
        throw new Error("Codex usage response exceeds maximum allowed size");
      }
      chunks.push(part.value);
    }
  } finally {
    if (!completed) {
      void reader.cancel().catch(() => {});
    }
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks, total).toString("utf8"));
}

export function buildCodexArgs(request: HarnessRunRequest): string[] {
  const args: string[] = ["exec"];
  if (request.nativeSessionId && !request.ephemeral) {
    args.push("resume", validateCliToken(request.nativeSessionId, "session ID"));
  }
  args.push(
    "--json",
    "--model",
    validateCliToken(request.modelId, "model ID"),
    "--skip-git-repo-check",
  );
  const sandbox = request.ephemeral ? "read-only" : request.sandboxMode;
  args.push("--sandbox", sandbox);
  if (request.thinkingLevel) {
    if (!VALID_LEVELS.has(request.thinkingLevel)) {
      throw new Error(`Invalid Codex thinking level: ${JSON.stringify(request.thinkingLevel)}`);
    }
    args.push("-c", `model_reasoning_effort=${request.thinkingLevel}`);
  }
  // Read prompt from stdin so arbitrary multi-line prompts never hit argv limits.
  args.push("-");
  return args;
}

const MAX_EPOCH_MS = 8.64e15;

function validEpochMs(candidate: number): number | undefined {
  return Number.isFinite(candidate) && candidate >= 0 && candidate <= MAX_EPOCH_MS
    ? candidate
    : undefined;
}

/** Extract the top-level `model` setting from `~/.codex/config.toml`, ignoring nested `[table]` sections. */
export function parseCodexConfiguredModel(toml: string): string | undefined {
  for (const rawLine of toml.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("[")) break;
    const match = line.match(/^model\s*=\s*(?:"([^"\\]+)"|'([^']+)')(?:\s*(?:#.*)?)?$/);
    const configured = (match?.[1] ?? match?.[2])?.trim();
    if (configured) return configured;
  }
  return undefined;
}

export function parseCodexWhamUsage(value: unknown, now = Date.now()): HarnessQuotaWindow[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const rate = (value as Record<string, unknown>).rate_limit;
  if (!rate || typeof rate !== "object" || Array.isArray(rate)) return [];
  const rateObj = rate as Record<string, unknown>;
  const windows: HarnessQuotaWindow[] = [];
  for (const id of ["primary", "secondary"] as const) {
    const raw = rateObj[`${id}_window`];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const row = raw as Record<string, unknown>;
    const usedPercent =
      typeof row.used_percent === "number" &&
      Number.isFinite(row.used_percent) &&
      row.used_percent >= 0 &&
      row.used_percent <= 100
        ? row.used_percent
        : undefined;
    if (usedPercent === undefined) continue;
    const seconds =
      typeof row.limit_window_seconds === "number" &&
      Number.isFinite(row.limit_window_seconds) &&
      row.limit_window_seconds > 0
        ? row.limit_window_seconds
        : undefined;
    const resetAt =
      typeof row.reset_at === "number" && row.reset_at > 0
        ? validEpochMs(row.reset_at * 1000)
        : undefined;
    const resetAfter =
      typeof row.reset_after_seconds === "number" && row.reset_after_seconds > 0
        ? validEpochMs(now + row.reset_after_seconds * 1000)
        : undefined;
    const resetsAt = resetAt ?? resetAfter;
    windows.push({
      id,
      name: id === "primary" ? "5h limit" : "Weekly limit",
      usedPercent,
      ...(seconds !== undefined ? { windowMinutes: seconds / 60 } : {}),
      ...(resetsAt !== undefined ? { resetsAt } : {}),
    });
  }
  return windows;
}

async function readCodexOAuthCredentials(
  codexHome: string,
): Promise<{ accessToken: string; accountId: string } | undefined> {
  try {
    const raw = await readFile(join(codexHome, "auth.json"), "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const root = parsed as Record<string, unknown>;
    const tokens =
      root.tokens && typeof root.tokens === "object" && !Array.isArray(root.tokens)
        ? (root.tokens as Record<string, unknown>)
        : root;
    const accessToken =
      typeof tokens.access_token === "string" && tokens.access_token.trim()
        ? tokens.access_token.trim()
        : undefined;
    const accountId =
      typeof tokens.account_id === "string" && tokens.account_id.trim()
        ? tokens.account_id.trim()
        : undefined;
    if (!accessToken || !accountId) return undefined;
    return { accessToken, accountId };
  } catch {
    return undefined;
  }
}

export interface CodexAdapterOptions {
  readonly binaryPath?: string;
  readonly codexHome?: string;
  readonly spawnStream?: typeof spawnStreamingCommand;
  readonly fetch?: typeof fetch;
}

export function createCodexAdapter(options: CodexAdapterOptions = {}): HarnessAdapter {
  const codexHome = options.codexHome ?? process.env.CODEX_HOME ?? join(homedir(), ".codex");
  const streamCmd = options.spawnStream ?? spawnStreamingCommand;
  const fetcher = options.fetch ?? fetch;

  return {
    id: "codex",
    name: "Codex",

    async detect() {
      return options.binaryPath ?? findLocalBinary("codex");
    },

    async listModels() {
      const cachePath = join(codexHome, "models_cache.json");
      let models: HarnessModelSpec[] = [];
      try {
        const raw = await readFile(cachePath, "utf8");
        models = parseCodexModelsCache(raw);
      } catch {
        // Fall through to config/auth fallback.
      }

      // Check configured default model in ~/.codex/config.toml if present.
      try {
        const toml = await readFile(join(codexHome, "config.toml"), "utf8");
        const configuredId = parseCodexConfiguredModel(toml);
        if (configuredId && !models.some((m) => m.id === configuredId)) {
          models.unshift({
            id: configuredId,
            name: configuredId,
            contextWindow: 272_000,
            maxTokens: 128_000,
            input: ["text", "image"],
            reasoning: true,
            thinkingLevels: ["low", "medium", "high", "xhigh"],
          });
        }
      } catch {
        // Optional config file.
      }

      if (models.length > 0) return models;

      // Only expose fallback models when Codex appears authenticated locally.
      const hasAuth =
        existsSync(join(codexHome, "auth.json")) || Boolean(process.env.OPENAI_API_KEY);
      return hasAuth ? [...FALLBACK_CODEX_MODELS] : [];
    },

    async supportsQuota() {
      return (await readCodexOAuthCredentials(codexHome)) !== undefined;
    },

    async readQuota(_binaryPath, signal) {
      const creds = await readCodexOAuthCredentials(codexHome);
      if (!creds) return [];
      const response = await fetcher("https://chatgpt.com/backend-api/wham/usage", {
        headers: {
          Authorization: `Bearer ${creds.accessToken}`,
          "ChatGPT-Account-Id": creds.accountId,
          Accept: "application/json",
        },
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(15_000)])
          : AbortSignal.timeout(15_000),
        redirect: "manual",
      });
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        throw new Error(`Codex usage request failed (${response.status})`);
      }
      const body: unknown = await readBoundedJson(response, MAX_QUOTA_RESPONSE_BYTES);
      return parseCodexWhamUsage(body);
    },

    async runTurn(binaryPath, request, emit) {
      const args = buildCodexArgs(request);
      let nativeSessionId: string | undefined = request.nativeSessionId;
      let streamedText = "";
      let usage: HarnessUsage | undefined;
      let streamError: string | undefined;
      const seenItemText = new Map<string, number>();
      let toolSeq = 0;

      const stringifyValue = (value: unknown): string | undefined => {
        if (typeof value === "string") return value;
        if (value === null || value === undefined) return undefined;
        try {
          return JSON.stringify(value, null, 2);
        } catch {
          return undefined;
        }
      };

      const emitDelta = (
        itemId: string,
        fullText: string,
        kind: "text_delta" | "thinking_delta",
      ) => {
        const prevLen = seenItemText.get(itemId) ?? 0;
        if (fullText.length <= prevLen) return;
        const delta = fullText.slice(prevLen);
        seenItemText.set(itemId, fullText.length);
        if (kind === "text_delta") streamedText += delta;
        emit({ type: kind, delta });
      };

      const safeTokenCount = (value: unknown): number =>
        typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;

      const handleEvent = (line: string) => {
        if (!line.startsWith("{")) return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          return;
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
        const record = parsed as Record<string, unknown>;
        const type = typeof record.type === "string" ? record.type : "";
        if (type === "thread.started" && typeof record.thread_id === "string") {
          nativeSessionId = record.thread_id;
          emit({ type: "session", sessionId: record.thread_id });
          return;
        }
        if (
          (type === "item.started" || type === "item.updated" || type === "item.completed") &&
          record.item &&
          typeof record.item === "object" &&
          !Array.isArray(record.item)
        ) {
          const item = record.item as Record<string, unknown>;
          const itemId = typeof item.id === "string" && item.id ? item.id : `item:${++toolSeq}`;
          const itemType = typeof item.type === "string" ? item.type : "";
          const text = typeof item.text === "string" ? item.text : "";
          if (itemType === "reasoning" && text) {
            emitDelta(`reasoning:${itemId}`, text, "thinking_delta");
          } else if (itemType === "agent_message" && text) {
            emitDelta(`message:${itemId}`, text, "text_delta");
          } else if (itemType === "command_execution") {
            const command = typeof item.command === "string" ? item.command : "";
            const isError =
              (typeof item.exit_code === "number" && item.exit_code !== 0) ||
              item.status === "failed";
            const status = type === "item.completed" ? (isError ? "error" : "settled") : "running";
            const output =
              typeof item.aggregated_output === "string" ? item.aggregated_output : undefined;
            emit({
              type: "tool_call",
              tool: buildHarnessToolCallUpdate({
                callId: `codex:${itemId}`,
                rawName: "command_execution",
                status,
                rawArgs: command ? { command } : {},
                output,
                isError,
              }),
            });
          } else if (itemType === "file_change") {
            const changes = Array.isArray(item.changes) ? item.changes : [];
            const firstPath = changes
              .map((entry) =>
                entry &&
                typeof entry === "object" &&
                typeof (entry as { path?: unknown }).path === "string"
                  ? (entry as { path: string }).path
                  : undefined,
              )
              .find(Boolean);
            const summaryOutput = changes
              .map((entry) => {
                if (!entry || typeof entry !== "object") return "";
                const row = entry as Record<string, unknown>;
                return `${typeof row.kind === "string" ? row.kind : "update"} ${typeof row.path === "string" ? row.path : ""}`.trim();
              })
              .filter(Boolean)
              .join("\n");
            const isError = item.status === "failed";
            const status = type === "item.completed" ? (isError ? "error" : "settled") : "running";
            emit({
              type: "tool_call",
              tool: buildHarnessToolCallUpdate({
                callId: `codex:${itemId}`,
                rawName: "file_change",
                status,
                rawArgs: {
                  ...(firstPath ? { path: firstPath } : {}),
                  ...(changes.length ? { changes } : {}),
                },
                output: summaryOutput || undefined,
                isError,
              }),
            });
          } else if (itemType === "mcp_tool_call") {
            const server = typeof item.server === "string" ? item.server : undefined;
            const tool = typeof item.tool === "string" ? item.tool : undefined;
            const rawArgs: Record<string, unknown> = {
              ...(server ? { server } : {}),
              ...(tool ? { tool } : {}),
              ...(item.arguments &&
              typeof item.arguments === "object" &&
              !Array.isArray(item.arguments)
                ? (item.arguments as Record<string, unknown>)
                : {}),
            };
            const isError = Boolean(item.error) || item.status === "failed";
            const status = type === "item.completed" ? (isError ? "error" : "settled") : "running";
            emit({
              type: "tool_call",
              tool: buildHarnessToolCallUpdate({
                callId: `codex:${itemId}`,
                rawName: "mcp_tool_call",
                status,
                rawArgs,
                output: stringifyValue(item.result ?? item.error),
                isError,
              }),
            });
          } else if (itemType === "web_search") {
            const query = typeof item.query === "string" ? item.query : "";
            const isError = item.status === "failed";
            const status = type === "item.completed" ? (isError ? "error" : "settled") : "running";
            emit({
              type: "tool_call",
              tool: buildHarnessToolCallUpdate({
                callId: `codex:${itemId}`,
                rawName: "web_search",
                status,
                rawArgs: query ? { query } : {},
                output: stringifyValue(item.result),
                isError,
              }),
            });
          }
          return;
        }
        if (
          type === "turn.completed" &&
          record.usage &&
          typeof record.usage === "object" &&
          !Array.isArray(record.usage)
        ) {
          const u = record.usage as Record<string, unknown>;
          usage = {
            input: safeTokenCount(u.input_tokens),
            output: safeTokenCount(u.output_tokens),
            cacheRead: safeTokenCount(u.cached_input_tokens),
            cacheWrite: 0,
          };
          emit({ type: "usage", usage });
          return;
        }
        if (type === "turn.failed" || type === "error") {
          const errObj =
            record.error && typeof record.error === "object"
              ? (record.error as Record<string, unknown>)
              : record;
          streamError =
            typeof errObj.message === "string" && errObj.message
              ? errObj.message
              : "Codex turn failed";
          emit({ type: "error", message: streamError });
        }
      };

      const outcome = await streamCmd(binaryPath, args, {
        cwd: request.cwd,
        stdin: request.prompt,
        signal: request.signal,
        onLine: handleEvent,
      });

      if (request.signal?.aborted) throw new Error("Aborted");
      if (streamError) throw new Error(streamError);
      if (outcome.exitCode !== 0) {
        throw new Error(outcome.stderr || `Codex CLI exited with code ${outcome.exitCode}`);
      }
      return {
        finalText: streamedText || undefined,
        nativeSessionId,
        usage,
      };
    },
  };
}

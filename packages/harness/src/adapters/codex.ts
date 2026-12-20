import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { findLocalBinary, spawnStreamingCommand } from "../binary.ts";
import type {
  HarnessAdapter,
  HarnessModelSpec,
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
      typeof row.contextWindow === "number" && row.contextWindow > 0
        ? row.contextWindow
        : typeof row.context_window === "number" && row.context_window > 0
          ? row.context_window
          : 272_000;
    const maxTokens =
      typeof row.maxOutputTokens === "number" && row.maxOutputTokens > 0
        ? row.maxOutputTokens
        : typeof row.max_output_tokens === "number" && row.max_output_tokens > 0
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

export function buildCodexArgs(request: HarnessRunRequest): string[] {
  const args: string[] = ["exec"];
  if (request.nativeSessionId && !request.ephemeral) {
    args.push("resume", request.nativeSessionId);
  }
  args.push("--json", "--model", request.modelId, "--skip-git-repo-check");
  const sandbox = request.ephemeral ? "read-only" : request.sandboxMode;
  args.push("--sandbox", sandbox);
  if (request.thinkingLevel) {
    args.push("-c", `model_reasoning_effort=${request.thinkingLevel}`);
  }
  // Read prompt from stdin so arbitrary multi-line prompts never hit argv limits.
  args.push("-");
  return args;
}

export interface CodexAdapterOptions {
  readonly binaryPath?: string;
  readonly codexHome?: string;
  readonly spawnStream?: typeof spawnStreamingCommand;
}

export function createCodexAdapter(options: CodexAdapterOptions = {}): HarnessAdapter {
  const codexHome = options.codexHome ?? process.env.CODEX_HOME ?? join(homedir(), ".codex");
  const streamCmd = options.spawnStream ?? spawnStreamingCommand;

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
        const match = toml.match(/^\s*model\s*=\s*["']([^"']+)["']/m);
        const configuredId = match?.[1]?.trim();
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

    async runTurn(binaryPath, request, emit) {
      const args = buildCodexArgs(request);
      let nativeSessionId: string | undefined = request.nativeSessionId;
      let streamedText = "";
      let usage: HarnessUsage | undefined;
      let streamError: string | undefined;
      const seenItemText = new Map<string, number>();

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

      const handleEvent = (line: string) => {
        if (!line.startsWith("{")) return;
        let record: Record<string, unknown>;
        try {
          record = JSON.parse(line) as Record<string, unknown>;
        } catch {
          return;
        }
        const type = typeof record.type === "string" ? record.type : "";
        if (type === "thread.started" && typeof record.thread_id === "string") {
          nativeSessionId = record.thread_id;
          emit({ type: "session", sessionId: record.thread_id });
          return;
        }
        if (
          (type === "item.started" || type === "item.updated" || type === "item.completed") &&
          record.item &&
          typeof record.item === "object"
        ) {
          const item = record.item as Record<string, unknown>;
          const itemId = typeof item.id === "string" ? item.id : `item:${type}`;
          const itemType = typeof item.type === "string" ? item.type : "";
          const text = typeof item.text === "string" ? item.text : "";
          if (itemType === "reasoning" && text) {
            emitDelta(`reasoning:${itemId}`, text, "thinking_delta");
          } else if (itemType === "agent_message" && text) {
            emitDelta(`message:${itemId}`, text, "text_delta");
          } else if (
            itemType === "command_execution" ||
            itemType === "file_change" ||
            itemType === "mcp_tool_call"
          ) {
            const label =
              itemType === "command_execution"
                ? typeof item.command === "string"
                  ? `bash: ${item.command.slice(0, 80)}`
                  : "bash"
                : itemType === "mcp_tool_call" && typeof item.tool === "string"
                  ? item.tool
                  : itemType;
            emit({
              type: "tool_activity",
              name: label,
              status: type === "item.completed" ? "end" : "start",
            });
          }
          return;
        }
        if (type === "turn.completed" && record.usage && typeof record.usage === "object") {
          const u = record.usage as Record<string, unknown>;
          usage = {
            input: typeof u.input_tokens === "number" ? u.input_tokens : 0,
            output: typeof u.output_tokens === "number" ? u.output_tokens : 0,
            cacheRead: typeof u.cached_input_tokens === "number" ? u.cached_input_tokens : 0,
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

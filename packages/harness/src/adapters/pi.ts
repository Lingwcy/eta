import { randomUUID } from "node:crypto";
import { findLocalBinary, runCommand, spawnStreamingCommand } from "../binary.ts";
import { buildHarnessToolCallUpdate } from "../tool-normalizer.ts";
import type {
  HarnessAdapter,
  HarnessModelSpec,
  HarnessRunRequest,
  HarnessThinkingLevel,
  HarnessUsage,
} from "../types.ts";

const PI_THINKING_LEVELS: readonly HarnessThinkingLevel[] = [
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

function parseTokenCount(raw: string, fallback: number): number {
  const match = raw.trim().match(/^(\d+(?:\.\d+)?)\s*([kKmM])?$/);
  if (!match?.[1]) return fallback;
  const num = Number(match[1]);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  const unit = match[2]?.toLowerCase();
  if (unit === "m") return Math.round(num * 1_000_000);
  if (unit === "k") return Math.round(num * 1_000);
  return Math.round(num);
}

/**
 * Parse `pi --list-models` tabular stdout:
 * `provider  model  context  max-out  thinking  images`
 */
export function parsePiModelsList(stdout: string): HarnessModelSpec[] {
  const seen = new Set<string>();
  const models: HarnessModelSpec[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const cols = line.split(/\s+/);
    if (cols.length < 2) continue;
    const provider = cols[0]!;
    const model = cols[1]!;
    if (provider.toLowerCase() === "provider" && model.toLowerCase() === "model") continue;
    if (/^[-\u2500=]+$/u.test(provider) || /^[-\u2500=]+$/u.test(model)) continue;
    const id = `${provider}/${model}`;
    if (seen.has(id)) continue;
    seen.add(id);

    const contextWindow = parseTokenCount(cols[2] ?? "", 200_000);
    const maxTokens = Math.min(parseTokenCount(cols[3] ?? "", 65_536), contextWindow);
    const reasoning = (cols[4] ?? "").toLowerCase() === "yes";
    const supportsImages = (cols[5] ?? "").toLowerCase() === "yes";

    models.push({
      id,
      name: `${model} (${provider})`,
      contextWindow,
      maxTokens,
      input: supportsImages ? ["text", "image"] : ["text"],
      reasoning,
      thinkingLevels: reasoning ? PI_THINKING_LEVELS : [],
    });
  }
  return models;
}

const VALID_PI_THINKING_LEVELS = new Set<HarnessThinkingLevel>(PI_THINKING_LEVELS);

function validatePiCliToken(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith("-") || /[\s\0\r\n]/.test(trimmed)) {
    throw new Error(`Invalid Pi ${label}: ${JSON.stringify(value)}`);
  }
  return trimmed;
}

export function buildPiArgs(
  request: HarnessRunRequest,
  sessionId: string | undefined,
  extensionPaths: readonly string[] = [],
): string[] {
  const args = ["--mode", "json", "-p", "--model", validatePiCliToken(request.modelId, "model ID")];
  if (request.thinkingLevel) {
    if (!VALID_PI_THINKING_LEVELS.has(request.thinkingLevel)) {
      throw new Error(`Invalid Pi thinking level: ${JSON.stringify(request.thinkingLevel)}`);
    }
    args.push("--thinking", request.thinkingLevel);
  }
  if (request.ephemeral) {
    args.push("--no-session", "--no-tools");
  } else {
    if (sessionId) {
      args.push("--session-id", validatePiCliToken(sessionId, "session ID"));
    }
    if (request.sandboxMode === "read-only") {
      args.push("--tools", "read");
    } else {
      for (const extPath of extensionPaths) {
        if (!extPath) continue;
        if (extPath.startsWith("-") || extPath.includes("\0")) {
          throw new Error(`Invalid Pi extension path: ${JSON.stringify(extPath)}`);
        }
        args.push("-e", extPath);
      }
    }
  }
  args.push("--", request.prompt);
  return args;
}

function safePiTokenCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

function parsePiUsage(raw: unknown): HarnessUsage | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const u = raw as Record<string, unknown>;
  const input = safePiTokenCount(u.input);
  const output = safePiTokenCount(u.output);
  const cacheRead = safePiTokenCount(u.cacheRead);
  const cacheWrite = safePiTokenCount(u.cacheWrite);
  if (input === 0 && output === 0 && cacheRead === 0 && cacheWrite === 0) return undefined;
  return { input, output, cacheRead, cacheWrite };
}

export interface PiAdapterOptions {
  readonly binaryPath?: string;
  readonly runCmd?: typeof runCommand;
  readonly spawnStream?: typeof spawnStreamingCommand;
  readonly getExtensionPaths?: () => readonly string[];
}

export function createPiAdapter(options: PiAdapterOptions = {}): HarnessAdapter {
  const execCmd = options.runCmd ?? runCommand;
  const streamCmd = options.spawnStream ?? spawnStreamingCommand;

  return {
    id: "pi",
    name: "Pi",

    async detect() {
      return options.binaryPath ?? findLocalBinary("pi");
    },

    async listModels(binaryPath, signal) {
      const result = await execCmd(binaryPath, ["--list-models"], { timeoutMs: 10_000, signal });
      if (result.exitCode !== 0) return [];
      return parsePiModelsList(result.stdout);
    },

    async runTurn(binaryPath, request, emit) {
      if (!request.ephemeral && request.sandboxMode === "workspace-write") {
        throw new Error(
          "Pi CLI does not enforce a workspace-write sandbox. Switch this thread to read-only or danger-full-access, or use Codex / a direct API model.",
        );
      }
      let sessionId = request.ephemeral ? undefined : (request.nativeSessionId ?? randomUUID());
      if (sessionId) {
        emit({ type: "session", sessionId });
      }
      const args = buildPiArgs(request, sessionId, options.getExtensionPaths?.() ?? []);
      let streamedText = "";
      let fallbackText: string | undefined;
      let usage: HarnessUsage | undefined;
      let streamError: string | undefined;
      const toolArgsById = new Map<string, unknown>();
      let toolSeq = 0;

      const extractPiToolOutput = (raw: unknown): string | undefined => {
        if (typeof raw === "string") return raw;
        if (!raw || typeof raw !== "object") return undefined;
        const obj = raw as Record<string, unknown>;
        if (Array.isArray(obj.content)) {
          const texts = obj.content
            .map((part) =>
              part &&
              typeof part === "object" &&
              (part as { type?: unknown }).type === "text" &&
              typeof (part as { text?: unknown }).text === "string"
                ? (part as { text: string }).text
                : "",
            )
            .filter(Boolean);
          if (texts.length > 0) return texts.join("\n");
        }
        try {
          return JSON.stringify(raw, null, 2);
        } catch {
          return undefined;
        }
      };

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

        if (
          type === "session" &&
          typeof record.id === "string" &&
          record.id &&
          !request.ephemeral
        ) {
          sessionId = record.id;
          emit({ type: "session", sessionId });
          return;
        }

        if (type === "message_update") {
          const event =
            record.assistantMessageEvent && typeof record.assistantMessageEvent === "object"
              ? (record.assistantMessageEvent as Record<string, unknown>)
              : undefined;
          const eventType = typeof event?.type === "string" ? event.type : "";
          const delta = typeof event?.delta === "string" ? event.delta : "";
          if (eventType === "thinking_delta" && delta) {
            emit({ type: "thinking_delta", delta });
          } else if (eventType === "text_delta" && delta) {
            streamedText += delta;
            emit({ type: "text_delta", delta });
          }
          const u = parsePiUsage(record.usage);
          if (u) {
            usage = u;
            emit({ type: "usage", usage: u });
          }
          return;
        }

        if (
          type === "tool_execution_start" ||
          type === "tool_execution_update" ||
          type === "tool_execution_end"
        ) {
          const toolName =
            typeof record.toolName === "string" && record.toolName ? record.toolName : "tool";
          const callId =
            typeof record.toolCallId === "string" && record.toolCallId
              ? record.toolCallId
              : `pi:${type === "tool_execution_start" ? ++toolSeq : Math.max(toolSeq, 1)}`;
          if (type === "tool_execution_start" && record.args !== undefined) {
            toolArgsById.set(callId, record.args);
          }
          const rawArgs = record.args ?? toolArgsById.get(callId);
          const isError = type === "tool_execution_end" && record.isError === true;
          const status =
            type === "tool_execution_end" ? (isError ? "error" : "settled") : "running";
          const output =
            type === "tool_execution_end"
              ? extractPiToolOutput(record.result)
              : type === "tool_execution_update"
                ? extractPiToolOutput(record.partialResult)
                : undefined;
          emit({
            type: "tool_call",
            tool: buildHarnessToolCallUpdate({
              callId,
              rawName: toolName,
              status,
              rawArgs,
              output,
              isError,
            }),
          });
          return;
        }

        if (
          (type === "message_end" || type === "turn_end") &&
          record.message &&
          typeof record.message === "object" &&
          !Array.isArray(record.message)
        ) {
          const msg = record.message as Record<string, unknown>;
          if (msg.role !== "assistant") return;
          const u = parsePiUsage(msg.usage ?? record.usage);
          if (u) {
            usage = u;
            emit({ type: "usage", usage: u });
          }
          if (msg.stopReason === "error") {
            streamError =
              typeof msg.errorMessage === "string" && msg.errorMessage
                ? msg.errorMessage
                : "Pi execution failed";
            emit({ type: "error", message: streamError });
            return;
          }
          if (Array.isArray(msg.content)) {
            const texts = (msg.content as Array<Record<string, unknown>>)
              .filter((block) => block?.type === "text" && typeof block.text === "string")
              .map((block) => block.text as string);
            if (texts.length > 0) fallbackText = texts.join("");
          }
        }
      };

      const outcome = await streamCmd(binaryPath, args, {
        cwd: request.cwd,
        signal: request.signal,
        onLine: handleEvent,
      });

      if (request.signal?.aborted) throw new Error("Aborted");
      if (streamError) throw new Error(streamError);
      if (outcome.exitCode !== 0) {
        throw new Error(outcome.stderr || `Pi CLI exited with code ${outcome.exitCode}`);
      }
      if (!streamedText && fallbackText) {
        emit({ type: "text_delta", delta: fallbackText });
      }
      return {
        finalText: streamedText || fallbackText,
        nativeSessionId: sessionId,
        usage,
      };
    },
  };
}

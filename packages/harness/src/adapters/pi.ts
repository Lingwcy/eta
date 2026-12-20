import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { findLocalBinary, runCommand, spawnStreamingCommand } from "../binary.ts";
import { buildHarnessToolCallUpdate } from "../tool-normalizer.ts";
import { parseCodexWhamUsage } from "./codex.ts";
import type {
  HarnessAdapter,
  HarnessModelSpec,
  HarnessQuotaWindow,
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

export function buildPiArgs(request: HarnessRunRequest, sessionId: string | undefined): string[] {
  const args = ["--mode", "json", "-p", "--model", request.modelId];
  if (request.thinkingLevel) {
    args.push("--thinking", request.thinkingLevel);
  }
  if (request.ephemeral) {
    args.push("--no-session", "--no-tools");
  } else {
    if (sessionId) {
      args.push("--session-id", sessionId);
    }
    if (request.sandboxMode === "read-only") {
      args.push("--tools", "read");
    }
  }
  args.push("--", request.prompt);
  return args;
}

function parsePiUsage(raw: unknown): HarnessUsage | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const u = raw as Record<string, unknown>;
  const input = typeof u.input === "number" ? u.input : 0;
  const output = typeof u.output === "number" ? u.output : 0;
  const cacheRead = typeof u.cacheRead === "number" ? u.cacheRead : 0;
  const cacheWrite = typeof u.cacheWrite === "number" ? u.cacheWrite : 0;
  if (input === 0 && output === 0 && cacheRead === 0 && cacheWrite === 0) return undefined;
  return { input, output, cacheRead, cacheWrite };
}

export interface PiAdapterOptions {
  readonly binaryPath?: string;
  readonly agentDir?: string;
  readonly runCmd?: typeof runCommand;
  readonly spawnStream?: typeof spawnStreamingCommand;
  readonly fetch?: typeof fetch;
}

interface PiAuthOAuthRecord {
  readonly codex?: { access: string; accountId: string };
  readonly copilot?: { refresh: string };
}

async function readPiQuotaAuth(agentDir: string): Promise<PiAuthOAuthRecord> {
  try {
    const raw = await readFile(join(agentDir, "auth.json"), "utf8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const codexRaw = parsed["openai-codex"];
    const copilotRaw = parsed["github-copilot"];
    const result: { codex?: { access: string; accountId: string }; copilot?: { refresh: string } } =
      {};
    if (codexRaw && typeof codexRaw === "object" && !Array.isArray(codexRaw)) {
      const c = codexRaw as Record<string, unknown>;
      if (
        c.type === "oauth" &&
        typeof c.access === "string" &&
        c.access &&
        typeof c.accountId === "string" &&
        c.accountId
      ) {
        result.codex = { access: c.access, accountId: c.accountId };
      }
    }
    if (copilotRaw && typeof copilotRaw === "object" && !Array.isArray(copilotRaw)) {
      const g = copilotRaw as Record<string, unknown>;
      if (
        g.type === "oauth" &&
        typeof g.refresh === "string" &&
        g.refresh &&
        !(typeof g.enterpriseUrl === "string" && g.enterpriseUrl)
      ) {
        result.copilot = { refresh: g.refresh };
      }
    }
    return result;
  } catch {
    return {};
  }
}

function parseCopilotUsage(value: unknown): HarnessQuotaWindow[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const root = value as Record<string, unknown>;
  const snapshots = root.quota_snapshots;
  if (!snapshots || typeof snapshots !== "object" || Array.isArray(snapshots)) return [];
  const snapObj = snapshots as Record<string, unknown>;
  const resetText =
    typeof root.quota_reset_date_utc === "string"
      ? root.quota_reset_date_utc
      : typeof root.quota_reset_date === "string"
        ? root.quota_reset_date
        : undefined;
  const defaultReset = resetText ? Date.parse(resetText) : NaN;
  const windows: HarnessQuotaWindow[] = [];
  for (const id of ["chat", "completions", "premium_interactions"] as const) {
    const raw = snapObj[id];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const row = raw as Record<string, unknown>;
    const resetNum =
      typeof row.quota_reset_at === "number" && row.quota_reset_at > 0
        ? row.quota_reset_at * 1000
        : undefined;
    const resetsAt = resetNum ?? (Number.isFinite(defaultReset) ? defaultReset : undefined);
    const label =
      id === "chat" ? "Chat" : id === "completions" ? "Completions" : "Premium requests";
    if (row.unlimited === true) {
      windows.push({
        id: `copilot:${id}`,
        name: label,
        group: "GitHub Copilot",
        unlimited: true,
        ...(resetsAt !== undefined ? { resetsAt } : {}),
      });
      continue;
    }
    const pct =
      typeof row.percent_remaining === "number" && Number.isFinite(row.percent_remaining)
        ? row.percent_remaining
        : undefined;
    if (pct !== undefined) {
      windows.push({
        id: `copilot:${id}`,
        name: label,
        group: "GitHub Copilot",
        usedPercent: Math.max(0, Math.min(100, Math.round((100 - pct) * 10) / 10)),
        ...(resetsAt !== undefined ? { resetsAt } : {}),
      });
    }
  }
  return windows;
}

export function createPiAdapter(options: PiAdapterOptions = {}): HarnessAdapter {
  const execCmd = options.runCmd ?? runCommand;
  const streamCmd = options.spawnStream ?? spawnStreamingCommand;
  const fetcher = options.fetch ?? fetch;
  const agentDir =
    options.agentDir ?? process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");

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

    async supportsQuota() {
      const auth = await readPiQuotaAuth(agentDir);
      return Boolean(auth.codex || auth.copilot);
    },

    async readQuota(_binaryPath, signal) {
      const auth = await readPiQuotaAuth(agentDir);
      const reqSignal = signal
        ? AbortSignal.any([signal, AbortSignal.timeout(15_000)])
        : AbortSignal.timeout(15_000);
      const tasks: Promise<HarnessQuotaWindow[]>[] = [];
      if (auth.codex) {
        const codex = auth.codex;
        tasks.push(
          fetcher("https://chatgpt.com/backend-api/wham/usage", {
            headers: {
              Authorization: `Bearer ${codex.access}`,
              "ChatGPT-Account-Id": codex.accountId,
              Accept: "application/json",
            },
            signal: reqSignal,
            redirect: "manual",
          })
            .then(async (res) => {
              if (!res.ok) {
                void res.body?.cancel().catch(() => {});
                return [];
              }
              return parseCodexWhamUsage(await res.json()).map((w) => ({
                ...w,
                id: `codex:${w.id}`,
                group: "OpenAI Codex",
              }));
            })
            .catch(() => []),
        );
      }
      if (auth.copilot) {
        const copilot = auth.copilot;
        tasks.push(
          fetcher("https://api.github.com/copilot_internal/user", {
            headers: {
              Authorization: `token ${copilot.refresh}`,
              Accept: "application/json",
              "User-Agent": "Eta",
            },
            signal: reqSignal,
            redirect: "manual",
          })
            .then(async (res) => {
              if (!res.ok) {
                void res.body?.cancel().catch(() => {});
                return [];
              }
              return parseCopilotUsage(await res.json());
            })
            .catch(() => []),
        );
      }
      const batches = await Promise.all(tasks);
      return batches.flat();
    },

    async runTurn(binaryPath, request, emit) {
      let sessionId = request.ephemeral ? undefined : (request.nativeSessionId ?? randomUUID());
      if (sessionId) {
        emit({ type: "session", sessionId });
      }
      const args = buildPiArgs(request, sessionId);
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
        let record: Record<string, unknown>;
        try {
          record = JSON.parse(line) as Record<string, unknown>;
        } catch {
          return;
        }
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
          typeof record.message === "object"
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

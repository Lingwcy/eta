import { findLocalBinary, runCommand, spawnStreamingCommand } from "../binary.ts";
import { buildHarnessToolCallUpdate } from "../tool-normalizer.ts";
import type {
  HarnessAdapter,
  HarnessModelSpec,
  HarnessQuotaWindow,
  HarnessRunRequest,
  HarnessThinkingLevel,
  HarnessUsage,
} from "../types.ts";

const AGY_THINKING_LEVELS: readonly HarnessThinkingLevel[] = [
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

const EFFORT_SUFFIX_RE = /^(.+)([-:])(minimal|low|medium|high|xhigh|max)$/i;

interface ParsedEffortModelId {
  readonly family: string;
  readonly separator: "-" | ":";
  readonly level: HarnessThinkingLevel;
}

function parseEffortSuffix(modelId: string): ParsedEffortModelId | undefined {
  const match = EFFORT_SUFFIX_RE.exec(modelId.trim());
  if (!match) return undefined;
  const family = match[1]!;
  const separator = match[2] as "-" | ":";
  const level = match[3]!.toLowerCase() as HarnessThinkingLevel;
  return { family, separator, level };
}

function stripEffortDisplaySuffix(displayName: string): string {
  return displayName
    .replace(/\s*\((?:minimal|low|medium|high|xhigh|extra high|max)\)\s*$/i, "")
    .trim();
}

/**
 * Parse `agy models` stdout (`<id>\t<displayName>` per line).
 * Collapses sibling effort variants (e.g. `gemini-helium-{low,medium,high,xhigh}`) into one
 * family entry with its supported `thinkingLevels`, matching Orca's Antigravity model picker.
 */
export function parseAntigravityModels(stdout: string): HarnessModelSpec[] {
  const rawEntries: { id: string; name: string }[] = [];
  const seenRaw = new Set<string>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || !line.includes("\t")) continue;
    const parts = line.split("\t").map((field) => field.trim());
    const id = parts[0];
    const name = parts[1];
    if (!id || !name || parts.length !== 2 || seenRaw.has(id)) continue;
    seenRaw.add(id);
    rawEntries.push({ id, name });
  }

  const familyVariants = new Map<string, { name: string; levels: Set<HarnessThinkingLevel> }>();
  for (const entry of rawEntries) {
    const parsed = parseEffortSuffix(entry.id);
    if (!parsed) continue;
    if (parsed.separator === "-" && seenRaw.has(parsed.family)) continue;
    let bucket = familyVariants.get(parsed.family);
    if (!bucket) {
      bucket = {
        name: stripEffortDisplaySuffix(entry.name) || parsed.family,
        levels: new Set<HarnessThinkingLevel>(),
      };
      familyVariants.set(parsed.family, bucket);
    }
    bucket.levels.add(parsed.level);
  }

  const models: HarnessModelSpec[] = [];
  const emitted = new Set<string>();

  for (const entry of rawEntries) {
    const parsed = parseEffortSuffix(entry.id);
    const bucket = parsed ? familyVariants.get(parsed.family) : undefined;
    if (parsed && bucket && bucket.levels.size > 1) {
      if (emitted.has(parsed.family)) continue;
      emitted.add(parsed.family);
      const orderedLevels = AGY_THINKING_LEVELS.filter((level) => bucket.levels.has(level));
      models.push({
        id: parsed.family,
        name: bucket.name,
        contextWindow: 1_000_000,
        maxTokens: 65_536,
        input: ["text", "image"],
        reasoning: true,
        thinkingLevels: orderedLevels,
      });
      continue;
    }

    if (emitted.has(entry.id)) continue;
    emitted.add(entry.id);
    models.push({
      id: entry.id,
      name: entry.name,
      contextWindow: 1_000_000,
      maxTokens: 65_536,
      input: ["text", "image"],
      reasoning: false,
      thinkingLevels: [],
    });
  }

  return models;
}

export function buildAntigravityArgs(request: HarnessRunRequest): string[] {
  const args = ["--output-format", "stream-json", "--model", request.modelId];
  if (request.nativeSessionId && !request.ephemeral) {
    args.push("--conversation", request.nativeSessionId);
  }
  // Never pass --effort when modelId already encodes a fixed effort suffix; agy rejects the pair.
  if (request.thinkingLevel && !parseEffortSuffix(request.modelId)) {
    args.push("--effort", request.thinkingLevel);
  }
  if (request.ephemeral || request.sandboxMode === "read-only") {
    args.push("--mode", "plan");
  } else if (request.sandboxMode === "danger-full-access") {
    args.push("--dangerously-skip-permissions");
  } else {
    args.push("--mode", "accept-edits");
  }
  // agy's -p flag takes an optional value; attaching `=` prevents flag mis-parsing.
  args.push(`-p=${request.prompt}`);
  return args;
}

function parseAgyUsage(raw: unknown): HarnessUsage | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const u = raw as Record<string, unknown>;
  const input = typeof u.input_tokens === "number" ? u.input_tokens : 0;
  const output = typeof u.output_tokens === "number" ? u.output_tokens : 0;
  const cacheRead = typeof u.cache_read_tokens === "number" ? u.cache_read_tokens : 0;
  const cacheWrite = typeof u.cache_write_tokens === "number" ? u.cache_write_tokens : 0;
  if (input === 0 && output === 0 && cacheRead === 0 && cacheWrite === 0) return undefined;
  return { input, output, cacheRead, cacheWrite };
}

function parseValidTimestamp(value: unknown): number | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const parsed = Date.parse(value.trim());
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 8.64e15 ? parsed : undefined;
}

function windowMinutesFromAgyWindow(windowName: unknown): number | undefined {
  if (typeof windowName !== "string") return undefined;
  const w = windowName.trim().toLowerCase();
  if (w === "weekly" || w === "7d") return 7 * 24 * 60;
  if (w === "5h" || w === "five_hour") return 5 * 60;
  const hours = /^(\d+)h$/.exec(w);
  if (hours) return Number(hours[1]) * 60;
  const days = /^(\d+)d$/.exec(w);
  if (days) return Number(days[1]) * 24 * 60;
  return undefined;
}

/**
 * Parse `agy usage --json` (with TSV fallback) into normalized `HarnessQuotaWindow[]`.
 */
export function parseAntigravityUsage(rawOutput: string): HarnessQuotaWindow[] {
  const trimmed = rawOutput.trim();
  if (!trimmed) return [];

  const windows: HarnessQuotaWindow[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    parsed = undefined;
  }

  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const root = parsed as Record<string, unknown>;
    const command =
      root.command && typeof root.command === "object"
        ? (root.command as Record<string, unknown>)
        : undefined;
    const data =
      command?.data && typeof command.data === "object"
        ? (command.data as Record<string, unknown>)
        : root.data && typeof root.data === "object"
          ? (root.data as Record<string, unknown>)
          : undefined;
    const groups = Array.isArray(data?.groups) ? data.groups : [];
    for (const groupEntry of groups) {
      if (!groupEntry || typeof groupEntry !== "object") continue;
      const groupObj = groupEntry as Record<string, unknown>;
      const groupName = typeof groupObj.name === "string" ? groupObj.name.trim() : undefined;
      const buckets = Array.isArray(groupObj.buckets) ? groupObj.buckets : [];
      for (const bucketEntry of buckets) {
        if (!bucketEntry || typeof bucketEntry !== "object") continue;
        const bucket = bucketEntry as Record<string, unknown>;
        const frac = bucket.remaining_fraction;
        if (typeof frac !== "number" || !Number.isFinite(frac)) continue;
        const clampedRemaining = Math.max(0, Math.min(1, frac));
        const usedPercent = Math.round((1 - clampedRemaining) * 1000) / 10;
        const windowMinutes = windowMinutesFromAgyWindow(bucket.window);
        const id =
          typeof bucket.id === "string" && bucket.id.trim()
            ? bucket.id.trim()
            : `${groupName ?? "quota"}:${windows.length}`;
        const rawLabel = typeof bucket.name === "string" ? bucket.name.trim() : "";
        const label =
          bucket.window === "weekly"
            ? "Weekly limit"
            : bucket.window === "5h"
              ? "5h limit"
              : rawLabel || id;
        const resetsAt = parseValidTimestamp(bucket.reset_time);
        windows.push({
          id,
          name: label,
          ...(groupName ? { group: groupName } : {}),
          usedPercent,
          ...(windowMinutes !== undefined ? { windowMinutes } : {}),
          ...(resetsAt !== undefined ? { resetsAt } : {}),
        });
      }
    }
    if (windows.length > 0) return windows;
    if (typeof root.response === "string") {
      return parseAntigravityUsageTsv(root.response);
    }
  }

  return parseAntigravityUsageTsv(trimmed);
}

function parseAntigravityUsageTsv(text: string): HarnessQuotaWindow[] {
  const windows: HarnessQuotaWindow[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || !line.includes("\t")) continue;
    const [groupName, label, percentText, resetText] = line.split("\t").map((s) => s.trim());
    const pctMatch = percentText ? /^(\d+(?:\.\d+)?)%$/.exec(percentText) : null;
    if (!groupName || !label || !pctMatch) continue;
    const remainingPct = Math.max(0, Math.min(100, Number(pctMatch[1])));
    const lower = label.toLowerCase();
    const windowMinutes = lower.includes("weekly")
      ? 7 * 24 * 60
      : lower.includes("five hour") || lower.includes("5h")
        ? 5 * 60
        : undefined;
    const resetsAt = parseValidTimestamp(resetText);
    windows.push({
      id: `${groupName}:${windows.length}`,
      name:
        windowMinutes === 7 * 24 * 60
          ? "Weekly limit"
          : windowMinutes === 5 * 60
            ? "5h limit"
            : label,
      group: groupName,
      usedPercent: Math.round((100 - remainingPct) * 10) / 10,
      ...(windowMinutes !== undefined ? { windowMinutes } : {}),
      ...(resetsAt !== undefined ? { resetsAt } : {}),
    });
  }
  return windows;
}

export interface AntigravityAdapterOptions {
  readonly binaryPath?: string;
  readonly runCmd?: typeof runCommand;
  readonly spawnStream?: typeof spawnStreamingCommand;
}

export function createAntigravityAdapter(options: AntigravityAdapterOptions = {}): HarnessAdapter {
  const execCmd = options.runCmd ?? runCommand;
  const streamCmd = options.spawnStream ?? spawnStreamingCommand;

  return {
    id: "antigravity",
    name: "Antigravity",

    async detect() {
      return options.binaryPath ?? findLocalBinary("agy");
    },

    async listModels(binaryPath, signal) {
      const result = await execCmd(binaryPath, ["models"], { timeoutMs: 8000, signal });
      if (result.exitCode !== 0) return [];
      return parseAntigravityModels(result.stdout);
    },

    supportsQuota() {
      return true;
    },

    async readQuota(binaryPath, signal) {
      const result = await execCmd(binaryPath, ["usage", "--json"], {
        timeoutMs: 15_000,
        signal,
      });
      if (result.exitCode !== 0) {
        throw new Error(result.stderr || `Antigravity usage exited with code ${result.exitCode}`);
      }
      return parseAntigravityUsage(result.stdout);
    },

    async runTurn(binaryPath, request, emit) {
      const args = buildAntigravityArgs(request);
      let nativeSessionId: string | undefined = request.nativeSessionId;
      let streamedText = "";
      let resultText: string | undefined;
      let usage: HarnessUsage | undefined;
      let streamError: string | undefined;
      let toolSeq = 0;

      const extractOutputText = (value: unknown): string | undefined => {
        if (typeof value === "string") return value;
        if (value === null || value === undefined) return undefined;
        try {
          return JSON.stringify(value, null, 2);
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
        const eventType = typeof record.event === "string" ? record.event : undefined;
        if (typeof record.conversation_id === "string" && record.conversation_id) {
          nativeSessionId = record.conversation_id;
          emit({ type: "session", sessionId: record.conversation_id });
        }

        if (
          eventType === "step_update" &&
          record.step_update &&
          typeof record.step_update === "object"
        ) {
          const step = record.step_update as Record<string, unknown>;
          if (typeof step.conversation_id === "string" && step.conversation_id) {
            nativeSessionId = step.conversation_id;
            emit({ type: "session", sessionId: step.conversation_id });
          }
          if (typeof step.thinking_delta === "string" && step.thinking_delta.length > 0) {
            emit({ type: "thinking_delta", delta: step.thinking_delta });
          }
          if (typeof step.text_delta === "string" && step.text_delta.length > 0) {
            streamedText += step.text_delta;
            emit({ type: "text_delta", delta: step.text_delta });
          }
          const stepType = typeof step.step_type === "string" ? step.step_type : "";
          const state = typeof step.state === "string" ? step.state : "";
          const toolInfo =
            step.tool_info && typeof step.tool_info === "object"
              ? (step.tool_info as Record<string, unknown>)
              : undefined;
          if (
            (stepType &&
              stepType !== "user_input" &&
              stepType !== "agent_response" &&
              stepType !== "thinking") ||
            toolInfo
          ) {
            const rawName =
              (typeof step.tool_name === "string" && step.tool_name) ||
              (typeof toolInfo?.name === "string" && toolInfo.name) ||
              stepType ||
              "tool";
            const callId =
              typeof step.step_index === "number" ? `agy:${step.step_index}` : `agy:${++toolSeq}`;
            const rawArgs = toolInfo?.parameters ?? step.parameters ?? step.arguments;
            const output = extractOutputText(
              toolInfo?.output ?? toolInfo?.result ?? toolInfo?.error ?? step.output,
            );
            const isError =
              state === "ERROR" ||
              state === "FAILED" ||
              toolInfo?.is_error === true ||
              Boolean(toolInfo?.error);
            const status = isError ? "error" : state === "DONE" ? "settled" : "running";
            emit({
              type: "tool_call",
              tool: buildHarnessToolCallUpdate({
                callId,
                rawName,
                status,
                rawArgs,
                output,
                isError,
              }),
            });
          }
          const stepUsage = parseAgyUsage(step.usage);
          if (stepUsage) {
            usage = stepUsage;
            emit({ type: "usage", usage: stepUsage });
          }
          return;
        }

        if (eventType === "result" && record.result && typeof record.result === "object") {
          const res = record.result as Record<string, unknown>;
          if (typeof res.conversation_id === "string" && res.conversation_id) {
            nativeSessionId = res.conversation_id;
            emit({ type: "session", sessionId: res.conversation_id });
          }
          if (typeof res.response === "string") {
            resultText = res.response;
          }
          const resUsage = parseAgyUsage(res.usage);
          if (resUsage) {
            usage = resUsage;
            emit({ type: "usage", usage: resUsage });
          }
          if (typeof res.status === "string" && res.status !== "SUCCESS") {
            streamError =
              typeof res.error === "string" && res.error
                ? res.error
                : `Antigravity exited with status ${res.status}`;
            emit({ type: "error", message: streamError });
          }
        }
      };

      const outcome = await streamCmd(binaryPath, args, {
        cwd: request.cwd,
        signal: request.signal,
        onLine: handleEvent,
      });

      if (request.signal?.aborted) {
        throw new Error("Aborted");
      }
      if (streamError) {
        throw new Error(streamError);
      }
      if (outcome.exitCode !== 0) {
        throw new Error(outcome.stderr || `Antigravity CLI exited with code ${outcome.exitCode}`);
      }
      if (!streamedText && resultText) {
        emit({ type: "text_delta", delta: resultText });
      }
      return {
        finalText: streamedText || resultText,
        nativeSessionId,
        usage,
      };
    },
  };
}

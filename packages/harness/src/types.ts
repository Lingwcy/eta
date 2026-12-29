import type { ImageContent } from "@earendil-works/pi-ai";

export const EXTERNAL_HARNESS_IDS = ["antigravity", "codex", "pi"] as const;

export type ExternalHarnessId = (typeof EXTERNAL_HARNESS_IDS)[number];

export const EXTERNAL_HARNESS_LABELS: Readonly<Record<ExternalHarnessId, string>> = {
  antigravity: "Antigravity",
  codex: "Codex",
  pi: "Pi",
};

export function isExternalHarnessProvider(providerId: string): providerId is ExternalHarnessId {
  return (EXTERNAL_HARNESS_IDS as readonly string[]).includes(providerId);
}

/** Reserved key on external harness ToolCall.arguments carrying native execution state for UI rendering. */
export const HARNESS_TOOL_META_KEY = "__etaHarnessTool";

export interface HarnessToolMeta {
  readonly rawName: string;
  readonly status: "pending" | "running" | "settled" | "error" | "stopped";
  readonly description?: string;
  readonly output?: string;
  readonly isError?: boolean;
}

export type HarnessThinkingLevel = "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export type HarnessSandboxMode = "read-only" | "workspace-write" | "danger-full-access";

export interface HarnessModelSpec {
  readonly id: string;
  readonly name: string;
  readonly contextWindow: number;
  readonly maxTokens: number;
  readonly input: readonly ("text" | "image")[];
  readonly reasoning: boolean;
  readonly thinkingLevels: readonly HarnessThinkingLevel[];
}

export interface HarnessQuotaWindow {
  readonly id: string;
  readonly name: string;
  readonly group?: string;
  readonly usedPercent?: number;
  readonly remaining?: number;
  readonly total?: number;
  readonly unlimited?: boolean;
  readonly resetsAt?: number;
  readonly windowMinutes?: number;
}

export interface DetectedHarness {
  readonly id: ExternalHarnessId;
  readonly name: string;
  readonly binaryPath: string;
  readonly models: readonly HarnessModelSpec[];
  readonly supportsQuota?: boolean;
}

export interface HarnessUsage {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
}

export interface HarnessToolCallUpdate extends HarnessToolMeta {
  readonly callId: string;
  /** Canonical Eta tool name used for icons/labels (`bash`, `read`, `edit`, `write`, `search`, `web`, `subagent`, `mcp`, or rawName). */
  readonly name: string;
  readonly args: Record<string, unknown>;
}

export type HarnessStreamEvent =
  | { type: "session"; sessionId: string }
  | { type: "thinking_delta"; delta: string }
  | { type: "text_delta"; delta: string }
  | { type: "tool_call"; tool: HarnessToolCallUpdate }
  | { type: "usage"; usage: HarnessUsage }
  | { type: "error"; message: string };

export interface HarnessRunRequest {
  readonly modelId: string;
  readonly prompt: string;
  readonly images?: readonly ImageContent[];
  readonly requestPermission?: (
    tool: HarnessToolCallUpdate,
    signal: AbortSignal,
  ) => Promise<boolean>;
  readonly cwd: string;
  readonly sandboxMode: HarnessSandboxMode;
  readonly thinkingLevel?: HarnessThinkingLevel;
  readonly nativeSessionId?: string;
  readonly ephemeral?: boolean;
  readonly signal?: AbortSignal;
}

export interface HarnessAdapter {
  readonly supportsImages?: boolean;
  readonly supportsVideo?: boolean;
  readonly id: ExternalHarnessId;
  readonly name: string;
  detect(signal?: AbortSignal): Promise<string | undefined>;
  listModels(binaryPath: string, signal?: AbortSignal): Promise<readonly HarnessModelSpec[]>;
  supportsQuota?(binaryPath: string): boolean | Promise<boolean>;
  readQuota?(binaryPath: string, signal?: AbortSignal): Promise<readonly HarnessQuotaWindow[]>;
  runTurn(
    binaryPath: string,
    request: HarnessRunRequest,
    emit: (event: HarnessStreamEvent) => void,
  ): Promise<{ finalText?: string; nativeSessionId?: string; usage?: HarnessUsage }>;
}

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

export interface DetectedHarness {
  readonly id: ExternalHarnessId;
  readonly name: string;
  readonly binaryPath: string;
  readonly models: readonly HarnessModelSpec[];
}

export interface HarnessUsage {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
}

export type HarnessStreamEvent =
  | { type: "session"; sessionId: string }
  | { type: "thinking_delta"; delta: string }
  | { type: "text_delta"; delta: string }
  | { type: "tool_activity"; name: string; status: "start" | "end"; summary?: string }
  | { type: "usage"; usage: HarnessUsage }
  | { type: "error"; message: string };

export interface HarnessRunRequest {
  readonly modelId: string;
  readonly prompt: string;
  readonly cwd: string;
  readonly sandboxMode: HarnessSandboxMode;
  readonly thinkingLevel?: HarnessThinkingLevel;
  readonly nativeSessionId?: string;
  readonly ephemeral?: boolean;
  readonly signal?: AbortSignal;
}

export interface HarnessAdapter {
  readonly id: ExternalHarnessId;
  readonly name: string;
  detect(signal?: AbortSignal): Promise<string | undefined>;
  listModels(binaryPath: string, signal?: AbortSignal): Promise<readonly HarnessModelSpec[]>;
  runTurn(
    binaryPath: string,
    request: HarnessRunRequest,
    emit: (event: HarnessStreamEvent) => void,
  ): Promise<{ finalText?: string; nativeSessionId?: string; usage?: HarnessUsage }>;
}

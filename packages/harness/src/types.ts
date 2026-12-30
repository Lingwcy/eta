import type { ImageContent } from "@earendil-works/pi-ai";

/**
 * Also the provider IDs, so none may repeat a direct API provider's: the OpenCode CLI is not the
 * `opencode` gateway.
 */
export const EXTERNAL_HARNESS_IDS = [
  "antigravity",
  "codex",
  "pi",
  "gemini",
  "copilot",
  "cursor",
  "opencode-cli",
  "kilo",
  "mimo-code",
  "grok",
  "hermes",
  "kimi",
  "qwen-code",
  "kiro",
  "goose",
  "droid",
  "auggie",
  "cline",
  "devin",
  "codebuddy",
  "qoder-cn",
  "minimax-code",
  "omp",
] as const;

export type ExternalHarnessId = (typeof EXTERNAL_HARNESS_IDS)[number];

export const EXTERNAL_HARNESS_LABELS: Readonly<Record<ExternalHarnessId, string>> = {
  antigravity: "Antigravity",
  codex: "Codex",
  pi: "Pi",
  gemini: "Gemini CLI",
  copilot: "GitHub Copilot",
  cursor: "Cursor",
  "opencode-cli": "OpenCode",
  kilo: "Kilo Code",
  "mimo-code": "MiMo Code",
  grok: "Grok",
  hermes: "Hermes",
  kimi: "Kimi Code",
  "qwen-code": "Qwen Code",
  kiro: "Kiro",
  goose: "Goose",
  droid: "Factory Droid",
  auggie: "Auggie",
  cline: "Cline",
  devin: "Devin",
  codebuddy: "CodeBuddy",
  "qoder-cn": "Qoder CN",
  "minimax-code": "MiniMax Code",
  omp: "Oh My Pi",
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
  /** The subagent's own call when this one was made by a subagent. */
  readonly parentCallId?: string;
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
  /** The native conversation cannot be continued; the next turn must start a new one. */
  | { type: "session_reset" }
  | { type: "thinking_delta"; delta: string }
  | { type: "text_delta"; delta: string }
  | { type: "tool_call"; tool: HarnessToolCallUpdate }
  | { type: "usage"; usage: HarnessUsage }
  | { type: "error"; message: string };

export interface UserQuestion {
  readonly id: string;
  readonly question: string;
  readonly options: readonly {
    readonly id: string;
    readonly label: string;
    readonly description?: string;
  }[];
  /** Several options may be chosen. */
  readonly multiple?: boolean;
  /** The user may type an answer, instead of an option where there are any. */
  readonly text?: boolean;
  readonly initialText?: string;
  /** Typed text must be a number within these bounds. */
  readonly number?: {
    readonly integer?: boolean;
    readonly minimum?: number;
    readonly maximum?: number;
  };
  /** May be left without an answer. */
  readonly optional?: boolean;
}

export interface UserAnswer {
  readonly questionId: string;
  readonly optionIds: readonly string[];
  readonly text?: string;
}

export interface HarnessRunRequest {
  readonly modelId: string;
  readonly prompt: string;
  readonly images?: readonly ImageContent[];
  readonly requestPermission?: (
    tool: HarnessToolCallUpdate,
    signal: AbortSignal,
    agentName: string,
  ) => Promise<boolean>;
  /** Undefined when the user skipped the questions or nobody is there to answer. */
  readonly askUser?: (
    questions: readonly UserQuestion[],
    signal: AbortSignal,
    agentName: string,
  ) => Promise<readonly UserAnswer[] | undefined>;
  readonly cwd: string;
  readonly sandboxMode: HarnessSandboxMode;
  readonly thinkingLevel?: HarnessThinkingLevel;
  readonly nativeSessionId?: string;
  /** Turns with the same key share one native conversation, and its process while it is alive. */
  readonly sessionKey?: string;
  /** The prompt to use, with the chat's history, if the saved conversation turns out to be gone. */
  readonly freshPrompt?: string;
  readonly ephemeral?: boolean;
  readonly signal?: AbortSignal;
}

/** A slash command the agent runs itself when a message starts with it. */
export interface HarnessCommand {
  readonly name: string;
  readonly description: string;
}

export interface HarnessAdapter {
  readonly supportsImages?: boolean;
  readonly supportsVideo?: boolean;
  readonly id: ExternalHarnessId;
  readonly name: string;
  detect(signal?: AbortSignal): Promise<string | undefined>;
  listModels(binaryPath: string, signal?: AbortSignal): Promise<readonly HarnessModelSpec[]>;
  /** The commands last reported, asking the agent only when none are known yet. */
  listCommands?(binaryPath: string): Promise<readonly HarnessCommand[]>;
  supportsQuota?(binaryPath: string): boolean | Promise<boolean>;
  readQuota?(binaryPath: string, signal?: AbortSignal): Promise<readonly HarnessQuotaWindow[]>;
  runTurn(
    binaryPath: string,
    request: HarnessRunRequest,
    emit: (event: HarnessStreamEvent) => void,
  ): Promise<{ finalText?: string; nativeSessionId?: string; usage?: HarnessUsage }>;
  /** Ends processes kept for a thread and its subagents. */
  closeSessions?(threadId: string): Promise<void>;
  dispose?(): Promise<void>;
}

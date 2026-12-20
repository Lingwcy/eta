import {
  createAssistantMessageEventStream,
  createProvider,
  type Api,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type Model,
  type Provider,
  type ProviderStreams,
  type SimpleStreamOptions,
  type StreamOptions,
  type TextContent,
  type ThinkingContent,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import { createAntigravityAdapter } from "./adapters/antigravity.ts";
import { createCodexAdapter } from "./adapters/codex.ts";
import { createPiAdapter } from "./adapters/pi.ts";
import { buildHarnessPrompt } from "./handoff.ts";
import { ExternalHarnessSessionStore } from "./session-store.ts";
import type {
  DetectedHarness,
  ExternalHarnessId,
  HarnessAdapter,
  HarnessModelSpec,
  HarnessSandboxMode,
  HarnessThinkingLevel,
  HarnessUsage,
} from "./types.ts";

const ALL_THINKING_LEVELS: readonly HarnessThinkingLevel[] = [
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

const DEFAULT_DISCOVER_TIMEOUT_MS = 8_000;
const DEFAULT_MODEL_CACHE_TTL_MS = 5 * 60_000;

export interface HarnessThreadContext {
  readonly cwd: string;
  readonly getSandboxMode: () => Promise<HarnessSandboxMode>;
}

export interface ExternalHarnessRegistryOptions {
  readonly dataRoot: string;
  readonly adapters?: readonly HarnessAdapter[];
  readonly discoverTimeoutMs?: number;
  readonly modelCacheTtlMs?: number;
}

function toThinkingLevel(value: string | undefined): HarnessThinkingLevel | undefined {
  if (!value || value === "off") return undefined;
  return (ALL_THINKING_LEVELS as readonly string[]).includes(value)
    ? (value as HarnessThinkingLevel)
    : undefined;
}

function toPiModel(harnessId: ExternalHarnessId, spec: HarnessModelSpec): Model<Api> {
  const thinkingLevelMap = Object.fromEntries(
    ALL_THINKING_LEVELS.map((level) => [level, spec.thinkingLevels.includes(level) ? level : null]),
  );
  return {
    id: spec.id,
    name: spec.name,
    provider: harnessId,
    api: `external-harness-${harnessId}`,
    baseUrl: `local-harness://${harnessId}`,
    input: [...spec.input],
    reasoning: spec.reasoning && spec.thinkingLevels.length > 0,
    thinkingLevelMap,
    contextWindow: spec.contextWindow,
    maxTokens: Math.min(spec.maxTokens, spec.contextWindow),
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
}

function combineSignalWithTimeout(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function formatToolActivity(name: string, status: "start" | "end", summary?: string): string {
  const detail = summary?.trim() ? `: ${summary.trim()}` : "";
  return status === "start" ? `\n[${name}${detail}]\n` : "";
}

function emptyUsage(): AssistantMessage["usage"] {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

function applyUsage(target: AssistantMessage["usage"], usage: HarnessUsage): void {
  target.input = Math.max(target.input, usage.input);
  target.output = Math.max(target.output, usage.output);
  target.cacheRead = Math.max(target.cacheRead, usage.cacheRead);
  target.cacheWrite = Math.max(target.cacheWrite, usage.cacheWrite);
  target.totalTokens = target.input + target.output + target.cacheRead + target.cacheWrite;
}

/**
 * Discovers installed local coding harnesses (Antigravity, Codex, Pi),
 * exposes them as `pi-ai` `Provider` instances, and maps open Eta threads to
 * their workspace `cwd`, sandbox policy, and durable native session IDs.
 */
export class ExternalHarnessRegistry {
  private readonly adapters: readonly HarnessAdapter[];
  private readonly customAdapters: boolean;
  private readonly discoverTimeoutMs: number;
  private readonly modelCacheTtlMs: number;
  private readonly sessions: ExternalHarnessSessionStore;
  private readonly threadContexts = new Map<string, HarnessThreadContext>();
  private detectedList: DetectedHarness[] = [];
  private detectedById = new Map<ExternalHarnessId, DetectedHarness>();

  constructor(options: ExternalHarnessRegistryOptions) {
    this.customAdapters = options.adapters !== undefined;
    this.adapters = options.adapters ?? [
      createAntigravityAdapter(),
      createCodexAdapter(),
      createPiAdapter(),
    ];
    this.discoverTimeoutMs = options.discoverTimeoutMs ?? DEFAULT_DISCOVER_TIMEOUT_MS;
    this.modelCacheTtlMs = options.modelCacheTtlMs ?? DEFAULT_MODEL_CACHE_TTL_MS;
    this.sessions = new ExternalHarnessSessionStore(options.dataRoot);
  }

  /** Detect installed harnesses and load their available models in parallel. */
  async discover(signal?: AbortSignal): Promise<readonly DetectedHarness[]> {
    if (!this.customAdapters && process.env.ETA_DISABLE_EXTERNAL_HARNESSES === "1") {
      this.detectedList = [];
      this.detectedById = new Map();
      return [];
    }
    const results = await Promise.all(
      this.adapters.map(async (adapter): Promise<DetectedHarness | undefined> => {
        const probeSignal = combineSignalWithTimeout(signal, this.discoverTimeoutMs);
        try {
          const binaryPath = await adapter.detect(probeSignal);
          if (!binaryPath) return undefined;
          const models = await adapter.listModels(binaryPath, probeSignal);
          if (models.length === 0) return undefined;
          return {
            id: adapter.id,
            name: adapter.name,
            binaryPath,
            models,
          };
        } catch {
          return undefined;
        }
      }),
    );

    const nextList = results.filter((item): item is DetectedHarness => item !== undefined);
    const nextMap = new Map<ExternalHarnessId, DetectedHarness>();
    for (const item of nextList) nextMap.set(item.id, item);
    this.detectedList = nextList;
    this.detectedById = nextMap;
    return nextList;
  }

  detected(): readonly DetectedHarness[] {
    return this.detectedList;
  }

  getDetected(id: ExternalHarnessId): DetectedHarness | undefined {
    return this.detectedById.get(id);
  }

  /** Register an active Eta thread's workspace context; returns an owner-checked unregister fn. */
  registerThread(threadId: string, context: HarnessThreadContext): () => void {
    this.threadContexts.set(threadId, context);
    return () => {
      if (this.threadContexts.get(threadId) === context) {
        this.threadContexts.delete(threadId);
      }
    };
  }

  /** Create `pi-ai` `Provider` registrations for every currently detected local harness. */
  createProviders(): Provider[] {
    const providers: Provider[] = [];
    for (const detected of this.detectedList) {
      const adapter = this.adapters.find((entry) => entry.id === detected.id);
      if (!adapter) continue;
      providers.push(this.buildProvider(adapter, detected));
    }
    return providers;
  }

  private buildProvider(adapter: HarnessAdapter, initial: DetectedHarness): Provider {
    let currentModels = initial.models.map((spec) => toPiModel(adapter.id, spec));
    let currentBinary = initial.binaryPath;
    let lastRefreshedAt = Date.now();

    const executeStream = (
      model: Model<Api>,
      context: TranscriptContext,
      options?: StreamOptions | SimpleStreamOptions,
    ): AssistantMessageEventStream => {
      const stream = createAssistantMessageEventStream();
      const reasoning =
        options && "reasoning" in options ? toThinkingLevel(options.reasoning) : undefined;

      void (async () => {
        const partial: AssistantMessage = {
          role: "assistant",
          content: [],
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage: emptyUsage(),
          stopReason: "pending",
          timestamp: Date.now(),
        };

        let openBlockType: "thinking" | "text" | undefined;
        let openBlockIndex = -1;
        let emittedText = false;

        const closeOpenBlock = () => {
          if (!openBlockType || openBlockIndex < 0) return;
          const block = partial.content[openBlockIndex];
          if (openBlockType === "thinking" && block?.type === "thinking") {
            stream.push({
              type: "thinking_end",
              contentIndex: openBlockIndex,
              content: block.thinking,
              partial,
            });
          } else if (openBlockType === "text" && block?.type === "text") {
            stream.push({
              type: "text_end",
              contentIndex: openBlockIndex,
              content: block.text,
              partial,
            });
          }
          openBlockType = undefined;
          openBlockIndex = -1;
        };

        const appendThinking = (delta: string) => {
          if (!delta) return;
          if (openBlockType !== "thinking") {
            closeOpenBlock();
            const block: ThinkingContent = { type: "thinking", thinking: "" };
            openBlockIndex = partial.content.push(block) - 1;
            openBlockType = "thinking";
            stream.push({ type: "thinking_start", contentIndex: openBlockIndex, partial });
          }
          const block = partial.content[openBlockIndex] as ThinkingContent;
          block.thinking += delta;
          stream.push({
            type: "thinking_delta",
            contentIndex: openBlockIndex,
            delta,
            partial,
          });
        };

        const appendText = (delta: string) => {
          if (!delta) return;
          emittedText = true;
          if (openBlockType !== "text") {
            closeOpenBlock();
            const block: TextContent = { type: "text", text: "" };
            openBlockIndex = partial.content.push(block) - 1;
            openBlockType = "text";
            stream.push({ type: "text_start", contentIndex: openBlockIndex, partial });
          }
          const block = partial.content[openBlockIndex] as TextContent;
          block.text += delta;
          stream.push({
            type: "text_delta",
            contentIndex: openBlockIndex,
            delta,
            partial,
          });
        };

        stream.push({ type: "start", partial });

        try {
          const headerSession = options?.headers?.["x-opencode-session"];
          const rawSessionId = options?.sessionId;
          const threadId =
            typeof headerSession === "string" && this.threadContexts.has(headerSession)
              ? headerSession
              : typeof rawSessionId === "string" && this.threadContexts.has(rawSessionId)
                ? rawSessionId
                : undefined;
          const threadContext = threadId ? this.threadContexts.get(threadId) : undefined;
          const ephemeral =
            !threadContext ||
            options?.disableContinuation === true ||
            options?.cacheRetention === "none" ||
            (typeof rawSessionId === "string" && rawSessionId.endsWith(":title"));

          const cwd = threadContext?.cwd ?? process.cwd();
          const sandboxMode: HarnessSandboxMode = ephemeral
            ? "read-only"
            : await threadContext.getSandboxMode().catch(() => "workspace-write" as const);
          const nativeSessionId =
            !ephemeral && threadId ? await this.sessions.get(threadId, adapter.id) : undefined;

          const prompt = buildHarnessPrompt(context, {
            hasNativeSession: Boolean(nativeSessionId),
            ephemeral,
          });

          if (!prompt.trim()) {
            throw new Error(`No user prompt provided for ${adapter.name} harness`);
          }

          let latestSessionId = nativeSessionId;
          let streamError: string | undefined;

          const result = await adapter.runTurn(
            currentBinary,
            {
              modelId: model.id,
              prompt,
              cwd,
              sandboxMode,
              thinkingLevel: reasoning,
              nativeSessionId,
              ephemeral,
              signal: options?.signal,
            },
            (event) => {
              switch (event.type) {
                case "session":
                  latestSessionId = event.sessionId;
                  if (!ephemeral && threadId && event.sessionId) {
                    void this.sessions.set(threadId, adapter.id, event.sessionId).catch(() => {});
                  }
                  break;
                case "thinking_delta":
                  appendThinking(event.delta);
                  break;
                case "text_delta":
                  appendText(event.delta);
                  break;
                case "tool_activity": {
                  const line = formatToolActivity(event.name, event.status, event.summary);
                  if (line) appendThinking(line);
                  break;
                }
                case "usage":
                  applyUsage(partial.usage, event.usage);
                  break;
                case "error":
                  streamError = event.message;
                  break;
              }
            },
          );

          if (result.nativeSessionId && result.nativeSessionId !== latestSessionId) {
            latestSessionId = result.nativeSessionId;
          }
          if (!ephemeral && threadId && latestSessionId) {
            await this.sessions.set(threadId, adapter.id, latestSessionId).catch(() => {});
          }
          if (result.usage) applyUsage(partial.usage, result.usage);
          if (!emittedText && result.finalText) {
            appendText(result.finalText);
          }

          closeOpenBlock();

          if (options?.signal?.aborted) {
            partial.stopReason = "aborted";
            partial.errorMessage = "Aborted";
            stream.push({ type: "error", reason: "aborted", error: partial });
            return;
          }

          if (streamError && !emittedText) {
            partial.stopReason = "error";
            partial.errorMessage = streamError;
            stream.push({ type: "error", reason: "error", error: partial });
            return;
          }

          partial.stopReason = "stop";
          stream.push({ type: "done", reason: "stop", message: partial });
        } catch (error) {
          closeOpenBlock();
          const aborted = Boolean(options?.signal?.aborted);
          partial.stopReason = aborted ? "aborted" : "error";
          partial.errorMessage = aborted
            ? "Aborted"
            : error instanceof Error
              ? error.message
              : String(error);
          stream.push({
            type: "error",
            reason: aborted ? "aborted" : "error",
            error: partial,
          });
        } finally {
          stream.end();
        }
      })();

      return stream;
    };

    const api: ProviderStreams = {
      stream: (model, context, options) => executeStream(model, context, options),
      streamSimple: (model, context, options) => executeStream(model, context, options),
    };

    return createProvider({
      id: adapter.id,
      name: adapter.name,
      baseUrl: `local-harness://${adapter.id}`,
      models: currentModels,
      api,
      auth: {
        apiKey: {
          name: `${adapter.name} (Local CLI)`,
          resolve: async () => ({
            auth: { apiKey: `local-harness:${adapter.id}` },
            source: `Local ${adapter.name} CLI (${currentBinary})`,
          }),
        },
      },
      fetchModels: async ({ force, signal }) => {
        if (!force && Date.now() - lastRefreshedAt < this.modelCacheTtlMs) {
          return currentModels;
        }
        const probeSignal = combineSignalWithTimeout(signal, this.discoverTimeoutMs);
        const binaryPath = (await adapter.detect(probeSignal)) ?? currentBinary;
        currentBinary = binaryPath;
        const specs = await adapter.listModels(binaryPath, probeSignal);
        if (specs.length === 0) return currentModels;
        lastRefreshedAt = Date.now();
        currentModels = specs.map((spec) => toPiModel(adapter.id, spec));
        const nextDetected: DetectedHarness = {
          id: adapter.id,
          name: adapter.name,
          binaryPath,
          models: specs,
        };
        this.detectedById.set(adapter.id, nextDetected);
        this.detectedList = this.detectedList.map((item) =>
          item.id === adapter.id ? nextDetected : item,
        );
        return currentModels;
      },
    });
  }
}

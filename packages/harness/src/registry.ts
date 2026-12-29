import {
  createAssistantMessageEventStream,
  createProvider,
  type Api,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type JsonObject,
  type JsonValue,
  type Model,
  type Provider,
  type ProviderStreams,
  type SimpleStreamOptions,
  type StreamOptions,
  type TextContent,
  type ThinkingContent,
  type ToolCall,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import { createAntigravityAdapter } from "./adapters/antigravity.ts";
import { createCodexAdapter } from "./adapters/codex.ts";
import { createPiAdapter } from "./adapters/pi.ts";
import { buildHarnessPrompt, latestUserImages } from "./handoff.ts";
import { ExternalHarnessSessionStore } from "./session-store.ts";
import {
  HARNESS_TOOL_META_KEY,
  type DetectedHarness,
  type ExternalHarnessId,
  type HarnessAdapter,
  type HarnessModelSpec,
  type HarnessQuotaWindow,
  type HarnessRunRequest,
  type HarnessSandboxMode,
  type HarnessThinkingLevel,
  type HarnessToolCallUpdate,
  type HarnessUsage,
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
/** Must stay well below the host's stream idle timeout (120 s in Core). */
const DEFAULT_TOOL_KEEPALIVE_MS = 30_000;
const MAX_TOOL_OUTPUT_CHARS = 32_768;

export interface HarnessThreadContext {
  readonly requestPermission?: HarnessRunRequest["requestPermission"];
  readonly cwd: string;
  readonly getSandboxMode: () => Promise<HarnessSandboxMode>;
  /** Returns the root conversation's provider sessionId so subagents never share the root native session. */
  readonly getRootSessionId?: () => Promise<string | undefined>;
  /** Set when the thread targets a remote SSH host; local CLI harnesses cannot execute remotely. */
  readonly sshTarget?: string;
}

export interface ExternalHarnessRegistryOptions {
  readonly dataRoot: string;
  readonly adapters?: readonly HarnessAdapter[];
  readonly piExtensionPaths?: () => readonly string[];
  readonly discoverTimeoutMs?: number;
  readonly modelCacheTtlMs?: number;
  readonly toolKeepaliveMs?: number;
}

function toThinkingLevel(value: string | undefined): HarnessThinkingLevel | undefined {
  if (!value || value === "off") return undefined;
  return (ALL_THINKING_LEVELS as readonly string[]).includes(value)
    ? (value as HarnessThinkingLevel)
    : undefined;
}

function toPiModel(adapter: HarnessAdapter, spec: HarnessModelSpec): Model<Api> {
  const harnessId = adapter.id;
  const thinkingLevelMap = Object.fromEntries(
    ALL_THINKING_LEVELS.map((level) => [level, spec.thinkingLevels.includes(level) ? level : null]),
  );
  return {
    id: spec.id,
    name: spec.name,
    provider: harnessId,
    api: `external-harness-${harnessId}`,
    baseUrl: `local-harness://${harnessId}`,
    // A vision-capable model still needs a CLI transport for attachments.
    input: adapter.supportsImages ? [...spec.input] : ["text"],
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

function isJsonObject(value: JsonValue | undefined): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function toJsonValue(value: unknown, depth = 0): JsonValue {
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (depth >= 6) return null;
  if (Array.isArray(value)) return value.map((item) => toJsonValue(item, depth + 1));
  if (typeof value === "object") {
    const out: JsonObject = Object.create(null);
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) out[k] = toJsonValue(v, depth + 1);
    }
    return out;
  }
  return typeof value === "bigint" || typeof value === "symbol" ? String(value) : null;
}

function truncateToolOutput(output: string): string {
  if (output.length <= MAX_TOOL_OUTPUT_CHARS) return output;
  return `${output.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n… [truncated]`;
}

function buildToolCallArguments(tool: HarnessToolCallUpdate): JsonObject {
  const args: JsonObject = Object.create(null);
  for (const [key, value] of Object.entries(tool.args)) {
    if (key !== HARNESS_TOOL_META_KEY && value !== undefined) {
      args[key] = toJsonValue(value);
    }
  }
  const meta: JsonObject = {
    rawName: tool.rawName,
    status: tool.status,
  };
  if (tool.description) meta.description = tool.description;
  if (tool.output !== undefined) meta.output = truncateToolOutput(tool.output);
  if (tool.isError || tool.status === "error") meta.isError = true;
  args[HARNESS_TOOL_META_KEY] = meta;
  return args;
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
  private readonly toolKeepaliveMs: number;
  private readonly sessions: ExternalHarnessSessionStore;
  private readonly threadContexts = new Map<string, HarnessThreadContext>();
  private detectedList: DetectedHarness[] = [];
  private detectedById = new Map<ExternalHarnessId, DetectedHarness>();

  constructor(options: ExternalHarnessRegistryOptions) {
    this.customAdapters = options.adapters !== undefined;
    this.adapters = options.adapters ?? [
      createAntigravityAdapter(),
      createCodexAdapter(),
      createPiAdapter({ getExtensionPaths: options.piExtensionPaths }),
    ];
    this.discoverTimeoutMs = options.discoverTimeoutMs ?? DEFAULT_DISCOVER_TIMEOUT_MS;
    this.modelCacheTtlMs = options.modelCacheTtlMs ?? DEFAULT_MODEL_CACHE_TTL_MS;
    this.toolKeepaliveMs = options.toolKeepaliveMs ?? DEFAULT_TOOL_KEEPALIVE_MS;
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
          const supportsQuota = adapter.readQuota
            ? adapter.supportsQuota
              ? await Promise.resolve(adapter.supportsQuota(binaryPath)).catch(() => false)
              : true
            : false;
          return {
            id: adapter.id,
            name: adapter.name,
            binaryPath,
            models,
            supportsQuota,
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

  /** Quota connections for detected local harnesses that support live subscription usage reads. */
  quotaConnections(): readonly { providerId: ExternalHarnessId; connectionId: string }[] {
    return this.detectedList
      .filter((item) => item.supportsQuota)
      .map((item) => ({ providerId: item.id, connectionId: `harness:${item.id}` }));
  }

  isQuotaConnection(providerId: string, connectionId: string): boolean {
    if (connectionId !== `harness:${providerId}`) return false;
    const item = this.detectedById.get(providerId as ExternalHarnessId);
    return Boolean(item?.supportsQuota);
  }

  async readQuota(
    providerId: string,
    signal?: AbortSignal,
  ): Promise<readonly HarnessQuotaWindow[]> {
    const detected = this.detectedById.get(providerId as ExternalHarnessId);
    if (!detected?.supportsQuota) return [];
    const adapter = this.adapters.find((entry) => entry.id === detected.id);
    if (!adapter?.readQuota) return [];
    return adapter.readQuota(detected.binaryPath, signal);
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

  /** Delete persisted external harness session bindings for a removed Eta thread. */
  async deleteThread(threadId: string): Promise<void> {
    await this.sessions.deleteThread(threadId);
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
    let currentModels = initial.models.map((spec) => toPiModel(adapter, spec));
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
        const toolSlots = new Map<string, { index: number; closed: boolean }>();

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

        const closeOpenToolCalls = (finalizeRunning: boolean) => {
          for (const slot of toolSlots.values()) {
            if (slot.closed) continue;
            const block = partial.content[slot.index];
            if (block?.type === "toolCall") {
              if (finalizeRunning || options?.signal?.aborted) {
                const meta = block.arguments[HARNESS_TOOL_META_KEY];
                if (
                  isJsonObject(meta) &&
                  (meta.status === "running" || meta.status === "pending")
                ) {
                  block.arguments = {
                    ...block.arguments,
                    [HARNESS_TOOL_META_KEY]: {
                      ...meta,
                      status: finalizeRunning ? "settled" : "stopped",
                    },
                  };
                }
              }
              stream.push({
                type: "toolcall_end",
                contentIndex: slot.index,
                toolCall: block,
                partial,
              });
            }
            slot.closed = true;
          }
        };

        const upsertToolCall = (tool: HarnessToolCallUpdate) => {
          closeOpenBlock();
          const toolArgs = buildToolCallArguments(tool);
          const existing = toolSlots.get(tool.callId);
          if (!existing) {
            const block: ToolCall = {
              type: "toolCall",
              id: tool.callId,
              name: tool.name,
              arguments: toolArgs,
            };
            const index = partial.content.push(block) - 1;
            const slot = { index, closed: false };
            toolSlots.set(tool.callId, slot);
            stream.push({ type: "toolcall_start", contentIndex: index, partial });
            stream.push({
              type: "toolcall_delta",
              contentIndex: index,
              delta: JSON.stringify(toolArgs),
              partial,
            });
            if (tool.status !== "running" && tool.status !== "pending") {
              stream.push({ type: "toolcall_end", contentIndex: index, toolCall: block, partial });
              slot.closed = true;
            }
            return;
          }

          const block = partial.content[existing.index];
          if (block?.type !== "toolCall") return;
          block.name = tool.name;
          block.arguments = toolArgs;
          if (!existing.closed) {
            if (tool.status !== "running" && tool.status !== "pending") {
              stream.push({
                type: "toolcall_end",
                contentIndex: existing.index,
                toolCall: block,
                partial,
              });
              existing.closed = true;
            } else {
              stream.push({
                type: "toolcall_delta",
                contentIndex: existing.index,
                delta: "",
                partial,
              });
            }
          }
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

        // CLIs run their own tools and stay silent until a command exits. Report that activity so the
        // host's idle timeout still catches a stalled model but does not kill a long-running command.
        const keepalive = setInterval(() => {
          if (options?.signal?.aborted) return;
          if (![...toolSlots.values()].some((slot) => !slot.closed)) return;
          void options?.onProviderStreamEvent?.({ type: "harness_tool_running" }, model);
        }, this.toolKeepaliveMs);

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
          if (!ephemeral && threadContext?.sshTarget) {
            throw new Error(
              `Local external harness (${adapter.name}) does not support remote SSH threads (${threadContext.sshTarget}). Switch to a direct API model.`,
            );
          }
          const sandboxMode: HarnessSandboxMode = ephemeral
            ? "read-only"
            : await threadContext.getSandboxMode();
          let sessionKey = threadId;
          if (
            !ephemeral &&
            threadId &&
            typeof rawSessionId === "string" &&
            rawSessionId.length > 0 &&
            rawSessionId !== threadId &&
            threadContext?.getRootSessionId
          ) {
            const rootSessionId = await threadContext.getRootSessionId().catch(() => undefined);
            if (!rootSessionId || rawSessionId !== rootSessionId) {
              sessionKey = `${threadId}\0${rawSessionId}`;
            }
          }
          const nativeSessionId =
            !ephemeral && sessionKey ? await this.sessions.get(sessionKey, adapter.id) : undefined;

          const images = latestUserImages(context);
          const hasVideo = images.some((item) => item.mimeType === "video/mp4");
          const hasImage = images.some((item) => item.mimeType !== "video/mp4");
          if (hasImage && (!adapter.supportsImages || !model.input.includes("image"))) {
            throw new Error(
              `Local external harness (${adapter.name}) does not support image attachments. Switch to a direct API model to send images.`,
            );
          }
          if (hasVideo && !adapter.supportsVideo) {
            throw new Error(
              `Local external harness (${adapter.name}) does not support video attachments.`,
            );
          }

          const prompt = buildHarnessPrompt(context, {
            hasNativeSession: Boolean(nativeSessionId),
            ephemeral,
          });

          if (!prompt.trim() && !images.length) {
            throw new Error(`No user prompt provided for ${adapter.name} harness`);
          }

          let latestSessionId = nativeSessionId;
          let streamError: string | undefined;

          const result = await adapter.runTurn(
            currentBinary,
            {
              modelId: model.id,
              prompt,
              ...(images.length ? { images } : {}),
              cwd,
              sandboxMode,
              requestPermission: ephemeral ? undefined : threadContext?.requestPermission,
              thinkingLevel: reasoning,
              nativeSessionId,
              ephemeral,
              signal: options?.signal,
            },
            (event) => {
              switch (event.type) {
                case "session":
                  latestSessionId = event.sessionId;
                  if (!ephemeral && sessionKey && event.sessionId) {
                    void this.sessions.set(sessionKey, adapter.id, event.sessionId).catch(() => {});
                  }
                  break;
                case "thinking_delta":
                  appendThinking(event.delta);
                  break;
                case "text_delta":
                  appendText(event.delta);
                  break;
                case "tool_call":
                  upsertToolCall(event.tool);
                  break;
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
          if (!ephemeral && sessionKey && latestSessionId) {
            await this.sessions.set(sessionKey, adapter.id, latestSessionId).catch(() => {});
          }
          if (result.usage) applyUsage(partial.usage, result.usage);
          if (!emittedText && result.finalText) {
            appendText(result.finalText);
          }

          closeOpenBlock();
          closeOpenToolCalls(!options?.signal?.aborted);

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
          closeOpenToolCalls(false);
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
          clearInterval(keepalive);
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
        currentModels = specs.map((spec) => toPiModel(adapter, spec));
        const nextDetected: DetectedHarness = {
          id: adapter.id,
          name: adapter.name,
          binaryPath,
          models: specs,
          supportsQuota: initial.supportsQuota,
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

import {
  createModels,
  type Api,
  type Model,
  type Provider,
  type ProviderStreams,
  type ThinkingLevelMap,
} from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { googleGenerativeAIApi } from "@earendil-works/pi-ai/api/google-generative-ai.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { getBuiltinModels, getBuiltinProviders } from "@earendil-works/pi-ai/providers/all";
import { Predicate } from "effect";
import { CoreError } from "../errors.ts";
import {
  CUSTOM_PROVIDER_RESERVED_IDS,
  hasControlChar,
  hasExplicitAuthHeader,
  hasVersionPathSegment,
  isOwnNetworkUrl,
  isSecretHeaderName,
  isValidCustomProviderApiKey,
  isValidCustomProviderHeaderName,
  isValidCustomProviderHeaderValue,
  isValidCustomProviderId,
  normalizeCustomProviderBaseUrl,
  normalizeCustomProviderCatalogUrl,
  slugifyCustomProviderId,
  type CustomProviderConfig,
  type CustomProviderDiscoveredModel,
  type CustomProviderHeader,
  type CustomProviderHeaderInput,
  type CustomProviderManualModel,
  type CustomProviderSaveInput,
  type CustomProviderTestInput,
  type CustomProviderTestResult,
  type CustomProviderWireApi,
} from "../../shared/custom-providers.ts";

const DISCOVERY_TIMEOUT_MS = 8_000;
const PROBE_TIMEOUT_MS = 15_000;
const MAX_DISCOVERY_BYTES = 2 * 1024 * 1024;
const MAX_DISCOVERY_PAGES = 10;
const MAX_DISCOVERY_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const DISCOVERY_TTL_MS = 5 * 60 * 1000;
const DEFAULT_CONTEXT_WINDOW = 128_000;
const DEFAULT_MAX_TOKENS = 16_384;
const REASONING_LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;

let reservedIdsCache: Set<string> | undefined;
let builtinModelIndexCache: Map<string, Model<Api>> | undefined;
let builtinModelIndexByApiCache: Map<string, Map<string, Model<Api>>> | undefined;

export function getReservedCustomProviderIds(): ReadonlySet<string> {
  if (!reservedIdsCache) {
    reservedIdsCache = new Set<string>(CUSTOM_PROVIDER_RESERVED_IDS);
    for (const providerId of getBuiltinProviders()) {
      reservedIdsCache.add(providerId.toLowerCase());
    }
  }
  return reservedIdsCache;
}

function getBuiltinModelIndexes(): {
  readonly any: Map<string, Model<Api>>;
  readonly byApi: Map<string, Map<string, Model<Api>>>;
} {
  if (builtinModelIndexCache && builtinModelIndexByApiCache) {
    return { any: builtinModelIndexCache, byApi: builtinModelIndexByApiCache };
  }
  const any = new Map<string, Model<Api>>();
  const byApi = new Map<string, Map<string, Model<Api>>>();
  const preferredSet = new Set(["openai", "anthropic", "google", "deepseek", "xai", "mistral"]);
  const allProviders = getBuiltinProviders();
  const ordered = [
    ...allProviders.filter((id) => preferredSet.has(id)),
    ...allProviders.filter((id) => !preferredSet.has(id)),
  ];
  for (const providerId of ordered) {
    const models = getBuiltinModels(providerId);
    for (const model of models) {
      if (!any.has(model.id)) any.set(model.id, model);
      let apiMap = byApi.get(model.api);
      if (!apiMap) {
        apiMap = new Map<string, Model<Api>>();
        byApi.set(model.api, apiMap);
      }
      if (!apiMap.has(model.id)) apiMap.set(model.id, model);
    }
  }
  builtinModelIndexCache = any;
  builtinModelIndexByApiCache = byApi;
  return { any, byApi };
}

function lookupBuiltinModelMetadata(
  modelId: string,
  wireApi: CustomProviderWireApi,
): Model<Api> | undefined {
  const { any, byApi } = getBuiltinModelIndexes();
  const apiMap = byApi.get(wireApi);
  const slashIndex = modelId.lastIndexOf("/");
  const stripped = slashIndex >= 0 ? modelId.slice(slashIndex + 1) : undefined;
  return (
    apiMap?.get(modelId) ??
    any.get(modelId) ??
    (stripped ? (apiMap?.get(stripped) ?? any.get(stripped)) : undefined)
  );
}

export function allocateCustomProviderId(
  name: string,
  baseUrl: string,
  existingIds: ReadonlySet<string>,
  extraReserved?: ReadonlySet<string>,
): string {
  const reserved = getReservedCustomProviderIds();
  const base = slugifyCustomProviderId(name, baseUrl);
  const taken = (candidate: string) =>
    existingIds.has(candidate) || reserved.has(candidate) || Boolean(extraReserved?.has(candidate));
  if (isValidCustomProviderId(base) && !taken(base)) return base;
  for (let suffix = 2; suffix < 10_000; suffix++) {
    const candidate = `${base.slice(0, 56)}-${suffix}`;
    if (isValidCustomProviderId(candidate) && !taken(candidate)) return candidate;
  }
  throw new CoreError({ code: "InvalidInput", message: "无法生成唯一的自定义服务 ID" });
}

export function collectCustomProviderSecrets(config: {
  readonly apiKey?: string;
  readonly headers: ReadonlyArray<CustomProviderHeader>;
}): string[] {
  const secrets: string[] = [];
  if (config.apiKey && config.apiKey.length >= 4) secrets.push(config.apiKey);
  for (const header of config.headers) {
    if (isSecretHeaderName(header.name) && header.value.length >= 4) {
      secrets.push(header.value);
    }
  }
  return secrets;
}

export function scrubCustomProviderSecrets(text: string, secrets: ReadonlyArray<string>): string {
  const ordered = [...new Set(secrets)]
    .filter((secret) => secret.length >= 4)
    .sort((a, b) => b.length - a.length);
  let result = text;
  for (const secret of ordered) {
    if (result.includes(secret)) {
      result = result.replaceAll(secret, "[redacted]");
    }
  }
  return result;
}

/** Merge base headers with user headers case-insensitively while preserving user key casing. */
export function mergeCustomRequestHeaders(
  base: Record<string, string>,
  custom: ReadonlyArray<CustomProviderHeader>,
): Record<string, string> {
  const entries = new Map<string, readonly [string, string]>();
  for (const [name, value] of Object.entries(base)) {
    entries.set(name.toLowerCase(), [name, value]);
  }
  for (const header of custom) {
    const lower = header.name.toLowerCase();
    const name = lower === "user-agent" ? "User-Agent" : header.name;
    entries.set(lower, [name, header.value]);
  }
  return Object.fromEntries(entries.values());
}

function validateAndResolveHeaders(
  inputs: ReadonlyArray<CustomProviderHeaderInput> | undefined,
  existing: ReadonlyArray<CustomProviderHeader> | undefined,
): CustomProviderHeader[] {
  const existingByLower = new Map<string, CustomProviderHeader>();
  for (const header of existing ?? []) {
    existingByLower.set(header.name.toLowerCase(), header);
  }
  const seen = new Set<string>();
  const resolved: CustomProviderHeader[] = [];
  for (const entry of inputs ?? []) {
    const name = entry.name;
    if (!isValidCustomProviderHeaderName(name)) {
      throw new CoreError({
        code: "InvalidInput",
        message: "自定义请求头名称无效或不允许覆盖该协议头",
      });
    }
    const lower = name.toLowerCase();
    if (seen.has(lower)) {
      throw new CoreError({
        code: "InvalidInput",
        message: `自定义请求头重复：${name}`,
      });
    }
    seen.add(lower);
    const secret = isSecretHeaderName(name);
    if (entry.preserveExisting) {
      const saved = existingByLower.get(lower);
      if (!saved) {
        throw new CoreError({
          code: "InvalidInput",
          message: `未找到可保留的已有请求头：${name}`,
        });
      }
      if (!isValidCustomProviderHeaderValue(saved.value, secret)) {
        throw new CoreError({
          code: "InvalidInput",
          message: "自定义请求头的值包含不支持的字符",
        });
      }
      resolved.push({ name, value: saved.value });
      continue;
    }
    if (entry.value === undefined) {
      throw new CoreError({
        code: "InvalidInput",
        message: `请填写请求头 ${name} 的值`,
      });
    }
    if (!isValidCustomProviderHeaderValue(entry.value, secret)) {
      throw new CoreError({
        code: "InvalidInput",
        message: secret
          ? `敏感请求头 ${name} 不能为空，且不能包含首尾空格、换行或非 ASCII 字符`
          : `请求头 ${name} 的值包含无效的控制字符或非 ASCII 字符`,
      });
    }
    resolved.push({ name, value: entry.value });
  }
  return resolved;
}

function validateManualModels(
  inputs: ReadonlyArray<CustomProviderManualModel> | undefined,
): CustomProviderManualModel[] {
  const seen = new Set<string>();
  const models: CustomProviderManualModel[] = [];
  for (const model of inputs ?? []) {
    const id = model.id;
    if (!id || id !== id.trim() || hasControlChar(id)) {
      throw new CoreError({
        code: "InvalidInput",
        message: "手动模型 ID 无效，不能包含首尾空格或控制字符",
      });
    }
    if (seen.has(id)) {
      throw new CoreError({
        code: "InvalidInput",
        message: `手动模型 ID 重复：${id}`,
      });
    }
    seen.add(id);
    if (
      model.contextWindow !== undefined &&
      (!Number.isSafeInteger(model.contextWindow) || model.contextWindow <= 0)
    ) {
      throw new CoreError({ code: "InvalidInput", message: "上下文窗口必须为正整数" });
    }
    if (
      model.maxTokens !== undefined &&
      (!Number.isSafeInteger(model.maxTokens) || model.maxTokens <= 0)
    ) {
      throw new CoreError({ code: "InvalidInput", message: "最大输出 Token 必须为正整数" });
    }
    if (
      model.contextWindow !== undefined &&
      model.maxTokens !== undefined &&
      model.maxTokens > model.contextWindow
    ) {
      throw new CoreError({
        code: "InvalidInput",
        message: "最大输出 Token 不能超过上下文窗口大小",
      });
    }
    const name = model.name?.trim();
    models.push({
      id,
      ...(name ? { name } : {}),
      ...(model.contextWindow !== undefined ? { contextWindow: model.contextWindow } : {}),
      ...(model.maxTokens !== undefined ? { maxTokens: model.maxTokens } : {}),
      ...(model.reasoning !== undefined ? { reasoning: model.reasoning } : {}),
      ...(model.vision !== undefined ? { vision: model.vision } : {}),
    });
  }
  return models;
}

function validateEnabledModelIds(
  input: ReadonlyArray<string> | null | undefined,
): string[] | undefined {
  if (input === undefined || input === null) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of input) {
    if (!id || hasControlChar(id)) {
      throw new CoreError({ code: "InvalidInput", message: "模型选择列表包含无效的模型 ID" });
    }
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

export function validatePersistedCustomProvider(
  config: CustomProviderConfig,
  extraReserved?: ReadonlySet<string>,
  errorCode: CoreError["code"] = "StorageCorrupt",
): CustomProviderConfig {
  const name = config.name.trim();
  if (!name) throw new CoreError({ code: errorCode, message: "自定义服务名称为空" });
  const reserved = getReservedCustomProviderIds();
  if (
    !isValidCustomProviderId(config.id) ||
    reserved.has(config.id) ||
    Boolean(extraReserved?.has(config.id))
  ) {
    throw new CoreError({ code: errorCode, message: "自定义服务 ID 无效或与内置服务冲突" });
  }
  const baseUrl = normalizeCustomProviderBaseUrl(config.baseUrl, config.wireApi);
  if (!baseUrl) {
    throw new CoreError({ code: errorCode, message: "自定义服务地址格式无效" });
  }
  let modelCatalogUrl: string | undefined;
  if (config.modelCatalogUrl !== undefined) {
    modelCatalogUrl = normalizeCustomProviderCatalogUrl(config.modelCatalogUrl);
    if (!modelCatalogUrl) {
      throw new CoreError({ code: errorCode, message: "自定义模型目录地址格式无效" });
    }
  }
  if (config.apiKey !== undefined && !isValidCustomProviderApiKey(config.apiKey)) {
    throw new CoreError({ code: errorCode, message: "自定义服务 API Key 格式无效" });
  }
  const headers = validateAndResolveHeaders(config.headers, undefined);
  const manualModels = validateManualModels(config.manualModels);
  const enabledModelIds = validateEnabledModelIds(config.enabledModelIds);
  if (!config.apiKey && !isOwnNetworkUrl(baseUrl) && !hasExplicitAuthHeader(headers)) {
    throw new CoreError({
      code: errorCode,
      message: "公网自定义服务缺少有效的 API Key 或认证请求头",
    });
  }
  return {
    id: config.id,
    name,
    wireApi: config.wireApi,
    baseUrl,
    ...(modelCatalogUrl ? { modelCatalogUrl } : {}),
    ...(config.apiKey !== undefined ? { apiKey: config.apiKey } : {}),
    ...(config.wireApi === "anthropic-messages" && config.authHeader
      ? { authHeader: config.authHeader }
      : {}),
    headers,
    modelDiscovery: config.modelDiscovery,
    manualModels,
    ...(enabledModelIds !== undefined ? { enabledModelIds } : {}),
    cachedModels: config.cachedModels,
    ...(config.lastDiscoveryAt !== undefined ? { lastDiscoveryAt: config.lastDiscoveryAt } : {}),
    ...(config.lastDiscoveryError !== undefined
      ? { lastDiscoveryError: config.lastDiscoveryError }
      : {}),
  };
}

export function resolveCustomProviderDraft(
  input: CustomProviderSaveInput | CustomProviderTestInput,
  existing: CustomProviderConfig | undefined,
  options: {
    readonly id?: string;
    readonly requireName?: boolean;
  } = {},
): CustomProviderConfig {
  const rawName = (input.name ?? existing?.name ?? "").trim();
  if (options.requireName !== false && !rawName) {
    throw new CoreError({ code: "InvalidInput", message: "服务名称不能为空" });
  }
  const name = rawName || "Custom Provider";

  const baseUrl = normalizeCustomProviderBaseUrl(input.baseUrl, input.wireApi);
  if (!baseUrl) {
    throw new CoreError({
      code: "InvalidInput",
      message: "Base URL 必须为有效的 http(s) 地址，且不能包含内嵌凭据、查询参数或空白字符",
    });
  }

  let modelCatalogUrl: string | undefined;
  if (input.modelCatalogUrl === undefined) {
    modelCatalogUrl = existing?.modelCatalogUrl;
  } else if (input.modelCatalogUrl !== null && input.modelCatalogUrl.trim() !== "") {
    modelCatalogUrl = normalizeCustomProviderCatalogUrl(input.modelCatalogUrl);
    if (!modelCatalogUrl) {
      throw new CoreError({
        code: "InvalidInput",
        message: "模型目录 URL 必须为有效的 http(s) 地址，且不能包含内嵌凭据",
      });
    }
  }

  if (input.clearApiKey && input.apiKey !== undefined && input.apiKey.length > 0) {
    throw new CoreError({
      code: "InvalidInput",
      message: "不能同时清除并设置新的 API Key",
    });
  }

  let apiKey: string | undefined;
  if (input.clearApiKey) {
    apiKey = undefined;
  } else if (input.apiKey !== undefined) {
    if (!isValidCustomProviderApiKey(input.apiKey)) {
      throw new CoreError({
        code: "InvalidInput",
        message: "API Key 格式无效，不能包含空格、换行、控制字符或非 ASCII 字符",
      });
    }
    apiKey = input.apiKey;
  } else {
    apiKey = existing?.apiKey;
  }

  const headers =
    input.headers === undefined
      ? [...(existing?.headers ?? [])]
      : validateAndResolveHeaders(input.headers, existing?.headers);
  const manualModels =
    input.manualModels === undefined
      ? [...(existing?.manualModels ?? [])]
      : validateManualModels(input.manualModels);
  const enabledModelIds =
    input.enabledModelIds === undefined
      ? existing?.enabledModelIds
        ? [...existing.enabledModelIds]
        : undefined
      : validateEnabledModelIds(input.enabledModelIds);
  const modelDiscovery = input.modelDiscovery ?? existing?.modelDiscovery ?? true;

  if (!apiKey && !isOwnNetworkUrl(baseUrl) && !hasExplicitAuthHeader(headers)) {
    throw new CoreError({
      code: "InvalidInput",
      message: "公网地址需要提供 API Key 或自定义认证请求头（如 Authorization）",
    });
  }

  const sameEndpoint =
    existing !== undefined &&
    existing.baseUrl === baseUrl &&
    existing.wireApi === input.wireApi &&
    existing.modelCatalogUrl === modelCatalogUrl;

  return {
    id: options.id ?? existing?.id ?? "custom-draft",
    name,
    wireApi: input.wireApi,
    baseUrl,
    ...(modelCatalogUrl ? { modelCatalogUrl } : {}),
    ...(apiKey !== undefined ? { apiKey } : {}),
    ...(input.wireApi === "anthropic-messages"
      ? { authHeader: input.authHeader ?? existing?.authHeader ?? "x-api-key" }
      : {}),
    headers,
    modelDiscovery,
    manualModels,
    ...(enabledModelIds !== undefined ? { enabledModelIds } : {}),
    cachedModels: sameEndpoint ? existing.cachedModels : [],
    ...(sameEndpoint && existing.lastDiscoveryAt !== undefined
      ? { lastDiscoveryAt: existing.lastDiscoveryAt }
      : {}),
    ...(sameEndpoint && existing.lastDiscoveryError !== undefined
      ? { lastDiscoveryError: existing.lastDiscoveryError }
      : {}),
  };
}

function isNonChatModel(
  id: string,
  entry: {
    readonly kind?: string;
    readonly domain?: string;
    readonly outputModalities?: ReadonlyArray<string>;
    readonly supportedGenerationMethods?: ReadonlyArray<string>;
  },
): boolean {
  if (entry.supportedGenerationMethods && entry.supportedGenerationMethods.length > 0) {
    const supportsChat = entry.supportedGenerationMethods.some((method) =>
      method.toLowerCase().includes("generatecontent"),
    );
    if (!supportsChat) return true;
  }
  const kind = entry.kind?.toLowerCase();
  if (
    kind &&
    ["image", "video", "audio", "embedding", "rerank", "decision", "tts", "asr"].includes(kind)
  ) {
    return true;
  }
  if (entry.domain === "ImageGeneration" || entry.domain === "VideoGeneration") return true;
  if (entry.outputModalities && entry.outputModalities.length > 0) {
    const hasText = entry.outputModalities.some((m) => m.toLowerCase().includes("text"));
    if (!hasText) return true;
  }
  const lower = id.toLowerCase();
  const leaf = lower.includes("/") ? lower.slice(lower.lastIndexOf("/") + 1) : lower;
  if (
    leaf.startsWith("bge-") ||
    leaf.startsWith("voyage-") ||
    leaf.startsWith("tts-") ||
    leaf.startsWith("veo-") ||
    leaf.startsWith("kling-")
  ) {
    return true;
  }
  const blockedSubstrings = [
    "embed",
    "rerank",
    "-tts",
    "whisper",
    "transcribe",
    "realtime",
    "moderation",
    "audio",
    "dall-e",
    "gpt-image",
    "chatgpt-image",
    "imagen",
    "sora",
    "flux",
    "seedream",
    "cogview",
    "stable-diffusion",
    "sdxl",
    "wanx",
    "kolors",
    "hidream",
  ];
  return blockedSubstrings.some((needle) => lower.includes(needle));
}

function positiveIntOrUndefined(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) return undefined;
  return value;
}

function extractStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.filter((item): item is string => typeof item === "string" && item.length > 0);
  return items.length > 0 ? items : undefined;
}

function normalizeDiscoveredRow(
  raw: unknown,
  wireApi: CustomProviderWireApi,
): CustomProviderDiscoveredModel | undefined {
  if (!Predicate.isObject(raw)) return undefined;
  const row = raw as Record<string, unknown>;
  let id =
    typeof row.id === "string" && row.id.length > 0
      ? row.id
      : typeof row.name === "string" && row.name.length > 0
        ? row.name
        : typeof row.slug === "string" && row.slug.length > 0
          ? row.slug
          : "";
  if (wireApi === "google-generative-ai" && id.startsWith("models/")) {
    id = id.slice("models/".length);
  }
  if (!id || hasControlChar(id)) return undefined;

  const modalities = Predicate.isObject(row.modalities)
    ? (row.modalities as Record<string, unknown>)
    : undefined;
  const inputModalities =
    extractStringArray(modalities?.input) ?? extractStringArray(modalities?.input_modalities);
  const outputModalities =
    extractStringArray(modalities?.output) ?? extractStringArray(modalities?.output_modalities);
  const supportedGenerationMethods = extractStringArray(row.supportedGenerationMethods);

  if (
    isNonChatModel(id, {
      kind: typeof row.kind === "string" ? row.kind : undefined,
      domain: typeof row.domain === "string" ? row.domain : undefined,
      outputModalities,
      supportedGenerationMethods,
    })
  ) {
    return undefined;
  }

  const displayName =
    typeof row.magpie_label === "string" && row.magpie_label.trim()
      ? row.magpie_label.trim()
      : typeof row.display_name === "string" && row.display_name.trim()
        ? row.display_name.trim()
        : typeof row.displayName === "string" && row.displayName.trim()
          ? row.displayName.trim()
          : typeof row.name === "string" &&
              row.name.trim() &&
              !row.name.startsWith("models/") &&
              !row.name.includes(": ")
            ? row.name.trim()
            : id;

  const contextWindow =
    positiveIntOrUndefined(row.context_window) ??
    positiveIntOrUndefined(row.context_length) ??
    positiveIntOrUndefined(row.max_input_tokens) ??
    positiveIntOrUndefined(row.inputTokenLimit);
  const maxTokens =
    positiveIntOrUndefined(row.max_output_tokens) ??
    positiveIntOrUndefined(row.max_tokens) ??
    positiveIntOrUndefined(row.outputTokenLimit);

  let reasoningLevels = extractStringArray(row.reasoning_levels);
  if (!reasoningLevels && Array.isArray(row.supported_reasoning_levels)) {
    const levels = row.supported_reasoning_levels
      .map((item) =>
        Predicate.isObject(item) && typeof (item as Record<string, unknown>).effort === "string"
          ? ((item as Record<string, unknown>).effort as string)
          : undefined,
      )
      .filter((item): item is string => Boolean(item));
    if (levels.length > 0) reasoningLevels = levels;
  }
  const reasoning =
    typeof row.reasoning === "boolean"
      ? row.reasoning
      : reasoningLevels && reasoningLevels.length > 0
        ? true
        : undefined;
  const vision = inputModalities
    ? inputModalities.some((m) => m.toLowerCase().includes("image"))
    : undefined;

  return {
    id,
    name: displayName,
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(reasoning !== undefined ? { reasoning } : {}),
    ...(reasoningLevels ? { reasoningLevels } : {}),
    ...(vision !== undefined ? { vision } : {}),
  };
}

function buildCatalogCandidateUrls(config: CustomProviderConfig): string[] {
  if (config.modelCatalogUrl) return [config.modelCatalogUrl];
  const base = config.baseUrl.replace(/\/+$/, "");
  const urls: string[] = [];
  const add = (candidate: string) => {
    if (!urls.includes(candidate)) urls.push(candidate);
  };
  if (config.wireApi === "google-generative-ai") {
    add(`${base}/models`);
    return urls;
  }
  if (config.wireApi === "anthropic-messages") {
    add(`${base}/v1/models`);
    add(`${base}/models`);
    return urls;
  }
  add(`${base}/models`);
  if (!hasVersionPathSegment(base)) {
    add(`${base}/v1/models`);
    let root = base;
    for (const suffix of ["/api/v1", "/api", "/v1"]) {
      if (root.toLowerCase().endsWith(suffix)) {
        root = root.slice(0, root.length - suffix.length);
      }
    }
    if (root && root !== base) {
      add(`${root}/v1/models`);
      add(`${root}/models`);
    }
  }
  return urls;
}

function buildDiscoveryHeaders(config: CustomProviderConfig): Record<string, string> {
  const base: Record<string, string> = {
    Accept: "application/json",
  };
  if (config.wireApi === "anthropic-messages") {
    base["anthropic-version"] = "2023-06-01";
    if (config.apiKey) {
      if (config.authHeader === "bearer") {
        base.Authorization = `Bearer ${config.apiKey}`;
      } else {
        base["x-api-key"] = config.apiKey;
      }
    }
  } else if (config.wireApi === "google-generative-ai") {
    if (config.apiKey) {
      base["x-goog-api-key"] = config.apiKey;
    }
  } else if (config.apiKey) {
    base.Authorization = `Bearer ${config.apiKey}`;
  }
  return mergeCustomRequestHeaders(base, config.headers);
}

async function readBoundedBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  const headerLength = response.headers.get("content-length")?.trim();
  if (headerLength && /^\d+$/u.test(headerLength)) {
    const declared = Number(headerLength);
    if (declared > maxBytes) {
      void response.body?.cancel().catch(() => {});
      throw new Error("模型列表响应体积超出限制");
    }
  }
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) {
      throw new Error("模型列表响应体积超出限制");
    }
    return bytes;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        chunks.length = 0;
        throw new Error("模型列表响应体积超出限制");
      }
      chunks.push(value);
    }
  } finally {
    // Uncooperative stream cancellation must not hang after hitting MAX_DISCOVERY_BYTES.
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

function sliceUtf16Safe(value: string, maxUnits: number): string {
  if (value.length <= maxUnits) return value;
  let end = maxUnits;
  if (
    end > 0 &&
    end < value.length &&
    value.charCodeAt(end - 1) >= 0xd800 &&
    value.charCodeAt(end - 1) <= 0xdbff &&
    value.charCodeAt(end) >= 0xdc00 &&
    value.charCodeAt(end) <= 0xdfff
  ) {
    end -= 1;
  }
  return value.slice(0, end);
}

export function parseRemoteErrorMessage(
  rawText: string,
  status: number,
  secrets: ReadonlyArray<string>,
): string {
  let detail = "";
  const trimmed = rawText.trim();
  if (trimmed) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Predicate.isObject(parsed)) {
        const record = parsed as Record<string, unknown>;
        if (typeof record.error === "string" && record.error.trim()) {
          detail = record.error.trim();
        } else if (
          Predicate.isObject(record.error) &&
          typeof (record.error as Record<string, unknown>).message === "string"
        ) {
          detail = ((record.error as Record<string, unknown>).message as string).trim();
        } else if (typeof record.message === "string" && record.message.trim()) {
          detail = record.message.trim();
        }
      }
    } catch {
      const stripped = trimmed
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      detail = stripped;
    }
  }
  const scrubbed = scrubCustomProviderSecrets(detail, secrets);
  const clipped = scrubbed.length > 200 ? `${sliceUtf16Safe(scrubbed, 200)}…` : scrubbed;
  return clipped ? `HTTP ${status}: ${clipped}` : `HTTP ${status}`;
}

async function fetchSameOriginCatalogPage(
  url: string,
  headers: Record<string, string>,
  fetcher: typeof fetch,
  signal: AbortSignal,
): Promise<Response> {
  const pageSignal = AbortSignal.any([signal, AbortSignal.timeout(DISCOVERY_TIMEOUT_MS)]);
  let current = new URL(url);
  for (let redirects = 0; ; redirects++) {
    const response = await fetcher(current.toString(), {
      method: "GET",
      headers,
      redirect: "manual",
      signal: pageSignal,
    });
    if (!REDIRECT_STATUSES.has(response.status)) return response;
    const location = response.headers.get("location");
    void response.body?.cancel().catch(() => {});
    if (!location) {
      throw new Error(`HTTP ${response.status}: 模型目录重定向缺少 Location 头`);
    }
    if (redirects >= MAX_DISCOVERY_REDIRECTS) {
      throw new Error("模型目录重定向次数过多");
    }
    let next: URL;
    try {
      next = new URL(location, current);
    } catch {
      throw new Error("模型目录重定向地址无效");
    }
    if (
      (next.protocol !== "http:" && next.protocol !== "https:") ||
      next.username ||
      next.password ||
      next.origin !== current.origin
    ) {
      throw new Error("模型目录拒绝跨源重定向以保护认证凭据");
    }
    current = next;
  }
}

async function fetchCatalogUrl(
  url: string,
  config: CustomProviderConfig,
  fetcher: typeof fetch,
  signal: AbortSignal,
  secrets: ReadonlyArray<string>,
): Promise<CustomProviderDiscoveredModel[]> {
  const headers = buildDiscoveryHeaders(config);
  const seen = new Set<string>();
  const collected: CustomProviderDiscoveredModel[] = [];
  let afterId: string | undefined;
  let pageToken: string | undefined;

  for (let page = 0; page < MAX_DISCOVERY_PAGES; page++) {
    let target = url;
    if (afterId) {
      const parsed = new URL(url);
      parsed.searchParams.set("after_id", afterId);
      parsed.searchParams.set("limit", "1000");
      target = parsed.toString();
    } else if (pageToken) {
      const parsed = new URL(url);
      parsed.searchParams.set("pageToken", pageToken);
      target = parsed.toString();
    }
    const response = await fetchSameOriginCatalogPage(target, headers, fetcher, signal);
    const bytes = await readBoundedBytes(response, MAX_DISCOVERY_BYTES);
    const text = new TextDecoder().decode(bytes);
    if (!response.ok) {
      throw new Error(parseRemoteErrorMessage(text, response.status, secrets));
    }
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new Error("模型目录返回的不是有效 JSON");
    }
    if (!Predicate.isObject(body)) {
      throw new Error("模型目录响应格式无效");
    }
    const record = body as Record<string, unknown>;
    const rows = Array.isArray(record.data)
      ? record.data
      : Array.isArray(record.models)
        ? record.models
        : undefined;
    if (!rows) {
      throw new Error("模型目录缺少 data 或 models 列表");
    }
    for (const row of rows) {
      const model = normalizeDiscoveredRow(row, config.wireApi);
      if (model && !seen.has(model.id)) {
        seen.add(model.id);
        collected.push(model);
      }
    }
    if (record.has_more === true) {
      const nextAfter = typeof record.last_id === "string" ? record.last_id : "";
      if (!nextAfter || nextAfter === afterId) break;
      afterId = nextAfter;
      continue;
    }
    if (typeof record.nextPageToken === "string" && record.nextPageToken) {
      if (record.nextPageToken === pageToken) break;
      pageToken = record.nextPageToken;
      continue;
    }
    break;
  }

  return collected;
}

export async function discoverCustomProviderModels(
  config: CustomProviderConfig,
  options: {
    readonly fetch?: typeof fetch;
    readonly signal?: AbortSignal;
  } = {},
): Promise<CustomProviderDiscoveredModel[]> {
  const fetcher = options.fetch ?? fetch;
  const signal = options.signal ?? new AbortController().signal;
  const secrets = collectCustomProviderSecrets(config);
  const candidates = buildCatalogCandidateUrls(config);
  const errors: string[] = [];

  for (const candidate of candidates) {
    signal.throwIfAborted();
    try {
      return await fetchCatalogUrl(candidate, config, fetcher, signal, secrets);
    } catch (error) {
      if (signal.aborted) throw error;
      const message = scrubCustomProviderSecrets(
        error instanceof Error ? error.message : String(error),
        secrets,
      );
      errors.push(message);
    }
  }
  throw new Error(errors[0] ?? "无法获取模型列表");
}

function buildThinkingLevelMap(
  levels: ReadonlyArray<string>,
  builtinMap?: ThinkingLevelMap,
): ThinkingLevelMap {
  const levelSet = new Set(levels.map((level) => level.toLowerCase()));
  const entries: Array<[string, string | null]> = REASONING_LEVELS.map((level) => [
    level,
    levelSet.has(level) ? level : null,
  ]);
  if (builtinMap?.off !== undefined) {
    entries.unshift(["off", builtinMap.off]);
  }
  return Object.fromEntries(entries) as ThinkingLevelMap;
}

function buildChatModel(
  config: CustomProviderConfig,
  id: string,
  discovered: CustomProviderDiscoveredModel | undefined,
  manual: CustomProviderManualModel | undefined,
): Model<CustomProviderWireApi> {
  const builtin = lookupBuiltinModelMetadata(id, config.wireApi);
  const contextWindow =
    manual?.contextWindow ??
    discovered?.contextWindow ??
    builtin?.contextWindow ??
    DEFAULT_CONTEXT_WINDOW;
  const rawMaxTokens =
    manual?.maxTokens ?? discovered?.maxTokens ?? builtin?.maxTokens ?? DEFAULT_MAX_TOKENS;
  const maxTokens = Math.min(rawMaxTokens, contextWindow);

  const vision =
    manual?.vision ?? discovered?.vision ?? (builtin ? builtin.input.includes("image") : true);
  const input: ("text" | "image")[] = vision ? ["text", "image"] : ["text"];

  const reasoning = manual?.reasoning ?? discovered?.reasoning ?? builtin?.reasoning ?? false;
  let thinkingLevelMap: ThinkingLevelMap | undefined;
  if (reasoning) {
    if (discovered?.reasoningLevels && discovered.reasoningLevels.length > 0) {
      thinkingLevelMap = buildThinkingLevelMap(
        discovered.reasoningLevels,
        builtin?.thinkingLevelMap,
      );
    } else if (builtin?.thinkingLevelMap) {
      thinkingLevelMap = { ...builtin.thinkingLevelMap };
    }
  }

  const name = manual?.name ?? discovered?.name ?? builtin?.name ?? id;

  return {
    id,
    name,
    provider: config.id,
    api: config.wireApi,
    baseUrl: config.baseUrl,
    input,
    ...(builtin?.inputLimits ? { inputLimits: structuredClone(builtin.inputLimits) } : {}),
    reasoning,
    ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
    contextWindow,
    maxTokens,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
}

/** Build the live chat model catalog for a custom provider from discovered + manual models. */
export function resolveCustomProviderChatModels(
  config: CustomProviderConfig,
  discoveredModels: ReadonlyArray<CustomProviderDiscoveredModel>,
): Model<CustomProviderWireApi>[] {
  const discoveredById = new Map<string, CustomProviderDiscoveredModel>();
  for (const model of discoveredModels) {
    if (!discoveredById.has(model.id)) discoveredById.set(model.id, model);
  }
  const manualById = new Map<string, CustomProviderManualModel>();
  for (const model of config.manualModels) {
    manualById.set(model.id, model);
  }
  const enabledSet =
    config.enabledModelIds !== undefined ? new Set(config.enabledModelIds) : undefined;

  const result: Model<CustomProviderWireApi>[] = [];
  const emitted = new Set<string>();

  // Always include manual models first (exempt from non-chat filters and enabledModelIds exclusion).
  for (const manual of config.manualModels) {
    emitted.add(manual.id);
    result.push(buildChatModel(config, manual.id, discoveredById.get(manual.id), manual));
  }

  for (const discovered of discoveredModels) {
    if (emitted.has(discovered.id)) continue;
    if (enabledSet && !enabledSet.has(discovered.id)) continue;
    emitted.add(discovered.id);
    result.push(buildChatModel(config, discovered.id, discovered, manualById.get(discovered.id)));
  }

  return result;
}

function streamsForWireApi(wireApi: CustomProviderWireApi): ProviderStreams {
  switch (wireApi) {
    case "openai-responses":
      return openAIResponsesApi();
    case "openai-completions":
      return openAICompletionsApi();
    case "anthropic-messages":
      return anthropicMessagesApi();
    case "google-generative-ai":
      return googleGenerativeAIApi();
  }
}

function hasHeaderNamed(headers: ReadonlyArray<CustomProviderHeader>, name: string): boolean {
  const target = name.toLowerCase();
  return headers.some((header) => header.name.toLowerCase() === target);
}

function resolveProviderAuthPayload(config: CustomProviderConfig) {
  const customHeaders = mergeCustomRequestHeaders({}, config.headers);
  const hasCustomHeaders = Object.keys(customHeaders).length > 0;
  const local = isOwnNetworkUrl(config.baseUrl);
  const hasAuthHeader = hasExplicitAuthHeader(config.headers);

  if (config.wireApi === "anthropic-messages") {
    if (config.apiKey) {
      if (config.authHeader === "bearer") {
        const headers = mergeCustomRequestHeaders(
          { Authorization: `Bearer ${config.apiKey}` },
          config.headers,
        );
        return { auth: { headers }, source: "Custom provider" };
      }
      return {
        auth: {
          apiKey: config.apiKey,
          ...(hasCustomHeaders ? { headers: customHeaders } : {}),
        },
        source: "Custom provider",
      };
    }
    if (hasAuthHeader) {
      if (
        hasHeaderNamed(config.headers, "authorization") ||
        hasHeaderNamed(config.headers, "x-api-key")
      ) {
        return { auth: { headers: customHeaders }, source: "Custom provider" };
      }
      // pi-ai's anthropic-messages requires apiKey or authorization/x-api-key; pass a placeholder
      // and suppress the SDK's default x-api-key header with null so custom headers (e.g. api-key) win cleanly.
      return {
        auth: {
          apiKey: "unused",
          headers: { "x-api-key": null, ...customHeaders },
        },
        source: "Custom provider",
      };
    }
    if (local) {
      return {
        auth: {
          apiKey: "unused",
          ...(hasCustomHeaders ? { headers: customHeaders } : {}),
        },
        source: "Custom provider (local)",
      };
    }
    return undefined;
  }

  if (config.wireApi === "google-generative-ai") {
    if (config.apiKey) {
      return {
        auth: {
          apiKey: config.apiKey,
          ...(hasCustomHeaders ? { headers: customHeaders } : {}),
        },
        source: "Custom provider",
      };
    }
    if (local || hasAuthHeader) {
      return {
        auth: {
          apiKey: "unused",
          ...(hasCustomHeaders ? { headers: customHeaders } : {}),
        },
        source: "Custom provider (local)",
      };
    }
    return undefined;
  }

  // OpenAI Responses & Chat Completions
  if (config.apiKey) {
    return {
      auth: {
        apiKey: config.apiKey,
        ...(hasCustomHeaders ? { headers: customHeaders } : {}),
      },
      source: "Custom provider",
    };
  }
  if (hasAuthHeader) {
    if (hasHeaderNamed(config.headers, "authorization")) {
      return { auth: { headers: customHeaders }, source: "Custom provider" };
    }
    // pi-ai's openai adapters only recognize authorization/cf-aig-authorization without apiKey;
    // suppress default Authorization with null so api-key / x-api-key headers authenticate alone.
    return {
      auth: {
        apiKey: "unused",
        headers: { Authorization: null, ...customHeaders },
      },
      source: "Custom provider",
    };
  }
  if (local) {
    return {
      auth: {
        apiKey: "unused",
        ...(hasCustomHeaders ? { headers: customHeaders } : {}),
      },
      source: "Custom provider (local)",
    };
  }
  return undefined;
}

export interface CreateCustomProviderOptions {
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly ttlMs?: number;
  readonly onDiscovery?: (
    outcome:
      | { readonly ok: true; readonly models: CustomProviderDiscoveredModel[]; readonly at: number }
      | { readonly ok: false; readonly error: string; readonly at: number },
  ) => void | Promise<void>;
}

/** Build a pi-ai Provider runtime adapter for a persisted or draft custom provider config. */
export function createCustomProvider(
  config: CustomProviderConfig,
  options: CreateCustomProviderOptions = {},
): Provider<CustomProviderWireApi> {
  const fetcher = options.fetch;
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? DISCOVERY_TTL_MS;
  const streams = streamsForWireApi(config.wireApi);
  const secrets = collectCustomProviderSecrets(config);

  let currentModels = resolveCustomProviderChatModels(config, config.cachedModels);
  let lastAttemptedAt =
    config.cachedModels.length > 0 && config.lastDiscoveryAt !== undefined
      ? config.lastDiscoveryAt
      : undefined;

  const withCustomFetch = <T extends { fetch?: typeof fetch }>(
    streamOptions: T | undefined,
  ): T | undefined => {
    if (!fetcher || streamOptions?.fetch) return streamOptions;
    return { ...(streamOptions ?? ({} as T)), fetch: fetcher };
  };

  return {
    id: config.id,
    name: config.name,
    baseUrl: config.baseUrl,
    chatApis: [config.wireApi],
    auth: {
      apiKey: {
        name: config.name,
        resolve: async () => resolveProviderAuthPayload(config),
      },
    },
    getModels: () => currentModels,
    refreshModels: async (context) => {
      if (!config.modelDiscovery || !context.allowNetwork || context.signal.aborted) return;
      if (!context.force && lastAttemptedAt !== undefined && now() - lastAttemptedAt < ttlMs) {
        return;
      }
      const attemptedAt = now();
      lastAttemptedAt = attemptedAt;
      try {
        const fetched = await discoverCustomProviderModels(config, {
          fetch: fetcher,
          signal: context.signal,
        });
        if (context.signal.aborted) return;
        const nextModels = resolveCustomProviderChatModels(config, fetched);
        const published = await context.publish({
          update: () => {
            currentModels = nextModels;
          },
        });
        if (published) {
          await options.onDiscovery?.({ ok: true, models: fetched, at: now() });
        }
      } catch (error) {
        if (context.signal.aborted) return;
        const message = scrubCustomProviderSecrets(
          error instanceof Error ? error.message : String(error),
          secrets,
        );
        await options.onDiscovery?.({ ok: false, error: message, at: now() });
        throw new Error(message);
      }
    },
    stream: (model, context, streamOptions) =>
      streams.stream(model, context, withCustomFetch(streamOptions)),
    streamSimple: (model, context, streamOptions) =>
      streams.streamSimple(model, context, withCustomFetch(streamOptions)),
  };
}

/** Execute a read-only discovery and/or live streaming connectivity probe without persisting. */
export async function probeCustomProvider(
  config: CustomProviderConfig,
  options: {
    readonly mode: "discover" | "probe";
    readonly testModelId?: string;
    readonly fetch?: typeof fetch;
    readonly signal?: AbortSignal;
    readonly now?: () => number;
  },
): Promise<CustomProviderTestResult> {
  const now = options.now ?? Date.now;
  const startedAt = now();
  const signal = options.signal ?? new AbortController().signal;
  const secrets = collectCustomProviderSecrets(config);

  let discoveredModels: CustomProviderDiscoveredModel[] = [...config.cachedModels];
  let discoveryOk: boolean | undefined;
  let discoveryError: string | undefined;

  if (options.mode === "discover" || config.modelDiscovery) {
    try {
      discoveredModels = await discoverCustomProviderModels(config, {
        fetch: options.fetch,
        signal,
      });
      discoveryOk = true;
    } catch (error) {
      if (signal.aborted) throw error;
      discoveryOk = false;
      discoveryError = scrubCustomProviderSecrets(
        error instanceof Error ? error.message : String(error),
        secrets,
      );
    }
  }

  if (options.mode === "discover") {
    return {
      ok: discoveryOk === true,
      latencyMs: Math.max(0, now() - startedAt),
      discoveredModels,
      discoveryOk,
      ...(discoveryError ? { discoveryError } : {}),
    };
  }

  const enabledSet =
    config.enabledModelIds !== undefined ? new Set(config.enabledModelIds) : undefined;
  const firstEnabledDiscovered = discoveredModels.find(
    (model) => !enabledSet || enabledSet.has(model.id),
  );
  const testedModelId =
    options.testModelId ??
    config.manualModels[0]?.id ??
    firstEnabledDiscovered?.id ??
    discoveredModels[0]?.id;

  if (!testedModelId) {
    return {
      ok: false,
      latencyMs: Math.max(0, now() - startedAt),
      discoveredModels,
      ...(discoveryOk !== undefined ? { discoveryOk } : {}),
      ...(discoveryError ? { discoveryError } : {}),
      probeOk: false,
      probeError: "未找到可用于测试的模型 ID，请先获取模型或手动添加至少一个模型 ID",
    };
  }

  const probeConfig: CustomProviderConfig = {
    ...config,
    modelDiscovery: false,
    cachedModels: discoveredModels,
    manualModels: config.manualModels.some((model) => model.id === testedModelId)
      ? config.manualModels
      : [...config.manualModels, { id: testedModelId }],
  };
  const models = createModels();
  models.setProvider(createCustomProvider(probeConfig, { fetch: options.fetch }));
  const targetModel = models.getModel(probeConfig.id, testedModelId);
  if (!targetModel) {
    return {
      ok: false,
      latencyMs: Math.max(0, now() - startedAt),
      testedModelId,
      discoveredModels,
      ...(discoveryOk !== undefined ? { discoveryOk } : {}),
      ...(discoveryError ? { discoveryError } : {}),
      probeOk: false,
      probeError: `无法解析测试模型：${testedModelId}`,
    };
  }

  const probeStart = now();
  try {
    const reply = await models
      .streamSimple(
        targetModel,
        {
          messages: [
            {
              role: "user",
              content: [{ type: "text", text: "Reply with OK" }],
              timestamp: now(),
            },
          ],
        },
        {
          maxTokens: 32,
          maxRetries: 0,
          timeoutMs: PROBE_TIMEOUT_MS,
          signal: AbortSignal.any([signal, AbortSignal.timeout(PROBE_TIMEOUT_MS)]),
        },
      )
      .result();
    if (reply.stopReason === "error" || reply.stopReason === "aborted") {
      if (signal.aborted) {
        signal.throwIfAborted();
      }
      const probeError = scrubCustomProviderSecrets(
        reply.errorMessage || "模型连通性测试失败",
        secrets,
      );
      return {
        ok: false,
        latencyMs: Math.max(0, now() - probeStart),
        testedModelId,
        discoveredModels,
        ...(discoveryOk !== undefined ? { discoveryOk } : {}),
        ...(discoveryError ? { discoveryError } : {}),
        probeOk: false,
        probeError,
      };
    }
    return {
      ok: true,
      latencyMs: Math.max(0, now() - probeStart),
      testedModelId,
      discoveredModels,
      ...(discoveryOk !== undefined ? { discoveryOk } : {}),
      ...(discoveryError ? { discoveryError } : {}),
      probeOk: true,
    };
  } catch (error) {
    if (signal.aborted) throw error;
    const probeError = scrubCustomProviderSecrets(
      error instanceof Error ? error.message : String(error),
      secrets,
    );
    return {
      ok: false,
      latencyMs: Math.max(0, now() - probeStart),
      testedModelId,
      discoveredModels,
      ...(discoveryOk !== undefined ? { discoveryOk } : {}),
      ...(discoveryError ? { discoveryError } : {}),
      probeOk: false,
      probeError,
    };
  }
}

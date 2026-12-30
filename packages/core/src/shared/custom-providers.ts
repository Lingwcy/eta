import { Schema } from "effect";

export const customProviderWireApis = [
  "openai-responses",
  "openai-completions",
  "anthropic-messages",
  "google-generative-ai",
] as const;
export type CustomProviderWireApi = (typeof customProviderWireApis)[number];
export const CustomProviderWireApiSchema = Schema.Literals(customProviderWireApis);

export const customProviderAnthropicAuthHeaders = ["x-api-key", "bearer"] as const;
export type CustomProviderAnthropicAuthHeader = (typeof customProviderAnthropicAuthHeaders)[number];
export const CustomProviderAnthropicAuthHeaderSchema = Schema.Literals(
  customProviderAnthropicAuthHeaders,
);

export const customProviderTestModes = ["discover", "probe"] as const;
export type CustomProviderTestMode = (typeof customProviderTestModes)[number];
export const CustomProviderTestModeSchema = Schema.Literals(customProviderTestModes);

const PositiveInt = Schema.Int.check(Schema.isGreaterThan(0));

export const CustomProviderHeaderSchema = Schema.Struct({
  name: Schema.NonEmptyString,
  value: Schema.String,
});
export type CustomProviderHeader = typeof CustomProviderHeaderSchema.Type;

export const CustomProviderHeaderInputSchema = Schema.Struct({
  name: Schema.NonEmptyString,
  value: Schema.optionalKey(Schema.String),
  preserveExisting: Schema.optionalKey(Schema.Boolean),
});
export type CustomProviderHeaderInput = typeof CustomProviderHeaderInputSchema.Type;

export const CustomProviderHeaderSummarySchema = Schema.Struct({
  name: Schema.NonEmptyString,
  value: Schema.optionalKey(Schema.String),
  maskedValue: Schema.optionalKey(Schema.String),
  secret: Schema.Boolean,
});
export type CustomProviderHeaderSummary = typeof CustomProviderHeaderSummarySchema.Type;

export const CustomProviderManualModelSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.optionalKey(Schema.NonEmptyString),
  contextWindow: Schema.optionalKey(PositiveInt),
  maxTokens: Schema.optionalKey(PositiveInt),
  reasoning: Schema.optionalKey(Schema.Boolean),
  vision: Schema.optionalKey(Schema.Boolean),
});
export type CustomProviderManualModel = typeof CustomProviderManualModelSchema.Type;

export const CustomProviderDiscoveredModelSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  contextWindow: Schema.optionalKey(PositiveInt),
  maxTokens: Schema.optionalKey(PositiveInt),
  reasoning: Schema.optionalKey(Schema.Boolean),
  reasoningLevels: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  vision: Schema.optionalKey(Schema.Boolean),
});
export type CustomProviderDiscoveredModel = typeof CustomProviderDiscoveredModelSchema.Type;

export const CustomProviderConfigSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  wireApi: CustomProviderWireApiSchema,
  baseUrl: Schema.NonEmptyString,
  modelCatalogUrl: Schema.optionalKey(Schema.NonEmptyString),
  apiKey: Schema.optionalKey(Schema.NonEmptyString),
  authHeader: Schema.optionalKey(CustomProviderAnthropicAuthHeaderSchema),
  headers: Schema.Array(CustomProviderHeaderSchema),
  modelDiscovery: Schema.Boolean,
  manualModels: Schema.Array(CustomProviderManualModelSchema),
  enabledModelIds: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  cachedModels: Schema.Array(CustomProviderDiscoveredModelSchema),
  lastDiscoveryAt: Schema.optionalKey(Schema.Number.check(Schema.isFinite())),
  lastDiscoveryError: Schema.optionalKey(Schema.String),
});
export type CustomProviderConfig = typeof CustomProviderConfigSchema.Type;

export const CustomProvidersFileSchema = Schema.Struct({
  version: Schema.Literal(1),
  providers: Schema.Array(CustomProviderConfigSchema),
});
export type CustomProvidersFile = typeof CustomProvidersFileSchema.Type;

/** Non-secret projection sent across IPC; raw API keys and secret headers remain in main. */
export interface CustomProviderSummary {
  readonly id: string;
  readonly name: string;
  readonly wireApi: CustomProviderWireApi;
  readonly baseUrl: string;
  readonly modelCatalogUrl?: string;
  readonly hasApiKey: boolean;
  readonly apiKeyPreview?: string;
  readonly keyOptional: boolean;
  readonly authHeader?: CustomProviderAnthropicAuthHeader;
  readonly headers: ReadonlyArray<CustomProviderHeaderSummary>;
  readonly modelDiscovery: boolean;
  readonly manualModels: ReadonlyArray<CustomProviderManualModel>;
  readonly enabledModelIds?: ReadonlyArray<string>;
  readonly discoveredModels: ReadonlyArray<CustomProviderDiscoveredModel>;
  readonly availableModelCount: number;
  readonly lastDiscoveryAt?: number;
  readonly lastDiscoveryError?: string;
}

export const CustomProviderSaveInputSchema = Schema.Struct({
  id: Schema.optionalKey(Schema.NonEmptyString),
  name: Schema.NonEmptyString,
  wireApi: CustomProviderWireApiSchema,
  baseUrl: Schema.NonEmptyString,
  modelCatalogUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
  apiKey: Schema.optionalKey(Schema.String),
  clearApiKey: Schema.optionalKey(Schema.Boolean),
  authHeader: Schema.optionalKey(CustomProviderAnthropicAuthHeaderSchema),
  headers: Schema.optionalKey(Schema.Array(CustomProviderHeaderInputSchema)),
  modelDiscovery: Schema.optionalKey(Schema.Boolean),
  manualModels: Schema.optionalKey(Schema.Array(CustomProviderManualModelSchema)),
  enabledModelIds: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.NonEmptyString))),
});
export type CustomProviderSaveInput = typeof CustomProviderSaveInputSchema.Type;

export const CustomProviderTestInputSchema = Schema.Struct({
  existingProviderId: Schema.optionalKey(Schema.NonEmptyString),
  name: Schema.optionalKey(Schema.String),
  wireApi: CustomProviderWireApiSchema,
  baseUrl: Schema.NonEmptyString,
  modelCatalogUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
  apiKey: Schema.optionalKey(Schema.String),
  clearApiKey: Schema.optionalKey(Schema.Boolean),
  authHeader: Schema.optionalKey(CustomProviderAnthropicAuthHeaderSchema),
  headers: Schema.optionalKey(Schema.Array(CustomProviderHeaderInputSchema)),
  modelDiscovery: Schema.optionalKey(Schema.Boolean),
  manualModels: Schema.optionalKey(Schema.Array(CustomProviderManualModelSchema)),
  enabledModelIds: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.NonEmptyString))),
  mode: CustomProviderTestModeSchema,
  testModelId: Schema.optionalKey(Schema.NonEmptyString),
});
export type CustomProviderTestInput = typeof CustomProviderTestInputSchema.Type;

export interface CustomProviderTestResult {
  readonly ok: boolean;
  readonly latencyMs?: number;
  readonly testedModelId?: string;
  readonly discoveredModels: ReadonlyArray<CustomProviderDiscoveredModel>;
  readonly discoveryOk?: boolean;
  readonly discoveryError?: string;
  readonly probeOk?: boolean;
  readonly probeError?: string;
}

export const CUSTOM_PROVIDER_RESERVED_IDS = new Set([
  "magpie",
  "auto",
  "group",
  "custom",
  "default",
  "unknown",
  "eta",
  "all",
  "local",
  "cloud",
  "ssh",
  "antigravity",
  "codex",
  "pi",
  "claude-code",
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
]);

const CUSTOM_PROVIDER_ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,128}$/;
const SECRET_HEADER_PATTERN = /(?:authorization|api[-_]?key|token|secret|cookie|password)/i;
const FORBIDDEN_HEADER_NAMES = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "proxy-connection",
  "te",
  "trailer",
  "upgrade",
]);
const EXPLICIT_AUTH_HEADER_NAMES = new Set([
  "authorization",
  "x-api-key",
  "x-goog-api-key",
  "api-key",
]);
const PRINTABLE_ASCII_NO_SPACE_PATTERN = /^[\x21-\x7e]+$/;

export function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function isValidCustomProviderId(id: string): boolean {
  return CUSTOM_PROVIDER_ID_PATTERN.test(id);
}

export function isSecretHeaderName(name: string): boolean {
  return SECRET_HEADER_PATTERN.test(name);
}

export function isExplicitAuthHeaderName(name: string): boolean {
  return EXPLICIT_AUTH_HEADER_NAMES.has(name.toLowerCase());
}

export function isValidCustomProviderHeaderName(name: string): boolean {
  if (!HEADER_NAME_PATTERN.test(name)) return false;
  return !FORBIDDEN_HEADER_NAMES.has(name.toLowerCase());
}

export function isValidCustomProviderHeaderValue(value: string, secret = false): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code !== 0x09 && (code < 0x20 || code > 0x7e)) return false;
  }
  if (secret && (value.length === 0 || value !== value.trim())) return false;
  return true;
}

/**
 * Validate raw API key bytes without rewriting or trimming them.
 * Rejects whitespace, control characters, and non-ASCII characters that fail HTTP header auth.
 */
export function isValidCustomProviderApiKey(key: string): boolean {
  return key.length > 0 && key.length <= 4096 && PRINTABLE_ASCII_NO_SPACE_PATTERN.test(key);
}

export function maskCustomProviderSecret(value: string): string {
  if (value.length <= 8) return "••••";
  if (value.length <= 12) return `${value.slice(0, 2)}••••${value.slice(-2)}`;
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

function hasControlOrWhitespace(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || /\s/u.test(value[i]!)) return true;
  }
  return false;
}

function parseIpv4(host: string): [number, number, number, number] | undefined {
  const parts = host.split(".");
  if (parts.length !== 4) return undefined;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return undefined;
    const n = Number(part);
    if (n < 0 || n > 255) return undefined;
    nums.push(n);
  }
  return nums as [number, number, number, number];
}

function isPrivateIpv4(octets: [number, number, number, number]): boolean {
  const [a, b] = octets;
  if (a === 127 || a === 10 || a === 0) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

/** True when URL targets localhost, loopback, RFC1918 LAN, link-local, CGNAT, or `.local`. */
export function isOwnNetworkUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host) return false;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
  if (host === "::1" || host === "::") return true;
  if (host.startsWith("::ffff:")) {
    const mapped = host.slice(7);
    const v4 = parseIpv4(mapped);
    if (v4) return isPrivateIpv4(v4);
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(mapped);
    if (hexMatch) {
      const hi = Number.parseInt(hexMatch[1]!, 16);
      const lo = Number.parseInt(hexMatch[2]!, 16);
      return isPrivateIpv4([(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff]);
    }
  }
  if (host.includes(":")) {
    const first = host.split(":")[0] ?? "";
    if (/^fe[89ab][0-9a-f]?$/i.test(first)) return true;
    if (/^f[cd][0-9a-f]{0,2}$/i.test(first)) return true;
    return false;
  }
  const ipv4 = parseIpv4(host);
  return ipv4 ? isPrivateIpv4(ipv4) : false;
}

function stripPathSuffix(pathname: string, suffix: string): string {
  if (pathname.toLowerCase().endsWith(suffix.toLowerCase())) {
    return pathname.slice(0, pathname.length - suffix.length);
  }
  return pathname;
}

/** Validate and normalize a custom provider base URL per wire API protocol. */
export function normalizeCustomProviderBaseUrl(
  raw: string,
  wireApi: CustomProviderWireApi,
): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || hasControlOrWhitespace(trimmed)) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
  if (parsed.username || parsed.password || !parsed.hostname) return undefined;
  if (parsed.search || parsed.hash) return undefined;

  let pathname = parsed.pathname.replace(/\/+$/u, "");

  // Strip accidentally pasted endpoint paths.
  pathname = stripPathSuffix(pathname, "/chat/completions");
  pathname = stripPathSuffix(pathname, "/responses");
  if (wireApi === "anthropic-messages") {
    pathname = stripPathSuffix(pathname, "/v1/messages");
    pathname = stripPathSuffix(pathname, "/messages");
    pathname = stripPathSuffix(pathname, "/v1");
  } else if (wireApi === "google-generative-ai") {
    const modelsIdx = pathname.toLowerCase().indexOf("/models/");
    if (modelsIdx >= 0) pathname = pathname.slice(0, modelsIdx);
    pathname = stripPathSuffix(pathname, "/models");
    if (!pathname) pathname = "/v1beta";
  }
  pathname = pathname.replace(/\/+$/u, "");
  return `${parsed.origin}${pathname}`;
}

/** Validate and normalize an optional explicit model catalog URL. */
export function normalizeCustomProviderCatalogUrl(
  raw: string | null | undefined,
): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (hasControlOrWhitespace(trimmed)) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
  if (parsed.username || parsed.password || !parsed.hostname) return undefined;
  if (parsed.hash) return undefined;
  const pathname = parsed.pathname.replace(/\/+$/u, "");
  return `${parsed.origin}${pathname}${parsed.search}`;
}

export function hasVersionPathSegment(baseUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return false;
  }
  return parsed.pathname.split("/").some((segment) => segment.length >= 2 && /^v\d/i.test(segment));
}

/** Best-guess default `/models` endpoint derived from a normalized base URL for UI display. */
export function deriveDefaultModelCatalogUrl(
  baseUrl: string,
  wireApi: CustomProviderWireApi,
): string {
  const normalized =
    normalizeCustomProviderBaseUrl(baseUrl, wireApi) ?? baseUrl.replace(/\/+$/, "");
  if (!normalized) return "";
  if (wireApi === "anthropic-messages") return `${normalized}/v1/models`;
  if (wireApi === "google-generative-ai") return `${normalized}/models`;
  return hasVersionPathSegment(normalized) ? `${normalized}/models` : `${normalized}/v1/models`;
}

export function slugifyCustomProviderId(name: string, baseUrl: string): string {
  const toSlug = (input: string) =>
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48)
      .replace(/-+$/g, "");
  const fromName = toSlug(name);
  if (fromName) return fromName;
  try {
    const hostSlug = toSlug(new URL(baseUrl).hostname);
    if (hostSlug) return hostSlug;
  } catch {
    /* Fall through to generic slug. */
  }
  return "custom-provider";
}

export function hasExplicitAuthHeader(
  headers: ReadonlyArray<{ readonly name: string; readonly value?: string }>,
): boolean {
  return headers.some(
    (header) =>
      isExplicitAuthHeaderName(header.name) &&
      (header.value === undefined || header.value.trim().length > 0),
  );
}

/** Compute the non-secret summary DTO for IPC/UI consumption. */
export function toCustomProviderSummary(config: CustomProviderConfig): CustomProviderSummary {
  const headers: CustomProviderHeaderSummary[] = config.headers.map((header) => {
    const secret = isSecretHeaderName(header.name);
    return secret
      ? {
          name: header.name,
          maskedValue: maskCustomProviderSecret(header.value),
          secret: true,
        }
      : {
          name: header.name,
          value: header.value,
          secret: false,
        };
  });
  const manualIds = new Set(config.manualModels.map((model) => model.id));
  const enabledSet = config.enabledModelIds ? new Set(config.enabledModelIds) : undefined;
  const activeDiscovered = config.cachedModels.filter(
    (model) => !manualIds.has(model.id) && (!enabledSet || enabledSet.has(model.id)),
  );
  const availableModelCount = manualIds.size + activeDiscovered.length;
  const keyOptional = isOwnNetworkUrl(config.baseUrl) || hasExplicitAuthHeader(config.headers);
  return {
    id: config.id,
    name: config.name,
    wireApi: config.wireApi,
    baseUrl: config.baseUrl,
    ...(config.modelCatalogUrl ? { modelCatalogUrl: config.modelCatalogUrl } : {}),
    hasApiKey: Boolean(config.apiKey),
    ...(config.apiKey ? { apiKeyPreview: maskCustomProviderSecret(config.apiKey) } : {}),
    keyOptional,
    ...(config.authHeader ? { authHeader: config.authHeader } : {}),
    headers,
    modelDiscovery: config.modelDiscovery,
    manualModels: config.manualModels,
    ...(config.enabledModelIds ? { enabledModelIds: config.enabledModelIds } : {}),
    discoveredModels: config.cachedModels,
    availableModelCount,
    ...(config.lastDiscoveryAt !== undefined ? { lastDiscoveryAt: config.lastDiscoveryAt } : {}),
    ...(config.lastDiscoveryError ? { lastDiscoveryError: config.lastDiscoveryError } : {}),
  };
}

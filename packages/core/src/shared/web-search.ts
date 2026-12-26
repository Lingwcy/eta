import { Schema } from "effect";

export const webSearchStandaloneProviderIds = ["exa", "tavily", "brave", "searxng"] as const;
export type WebSearchStandaloneProviderId = (typeof webSearchStandaloneProviderIds)[number];

export const webSearchKeyedProviderIds = ["exa", "tavily", "brave"] as const;
export type WebSearchKeyedProviderId = (typeof webSearchKeyedProviderIds)[number];

export const webSearchNativeProviderIds = ["openai-codex", "deepseek", "google", "openai"] as const;
export type WebSearchNativeProviderId = (typeof webSearchNativeProviderIds)[number];

export const webSearchModelProviderIds = ["openai-codex", "google", "openai"] as const;
export type WebSearchModelProviderId = (typeof webSearchModelProviderIds)[number];

export const DEFAULT_WEB_SEARCH_MODELS: Readonly<Record<WebSearchModelProviderId, string>> = {
  "openai-codex": "gpt-6-luna",
  google: "gemini-2.5-flash",
  openai: "gpt-4.1-mini",
};

export const webSearchProviderIds = [
  ...webSearchStandaloneProviderIds,
  ...webSearchNativeProviderIds,
] as const;
export type WebSearchProviderId = (typeof webSearchProviderIds)[number];

export const webSearchSelectionValues = ["auto", ...webSearchProviderIds] as const;
export type WebSearchSelection = (typeof webSearchSelectionValues)[number];

export const webSearchModes = ["auto", "fast", "deep"] as const;
export type WebSearchMode = (typeof webSearchModes)[number];

export const webSearchRecencies = ["day", "week", "month", "year"] as const;
export type WebSearchRecency = (typeof webSearchRecencies)[number];

export const webFetchFormats = ["markdown", "text", "html"] as const;
export type WebFetchFormat = (typeof webFetchFormats)[number];

export const WebSearchProviderIdSchema = Schema.Literals(webSearchProviderIds);
export const WebSearchKeyedProviderIdSchema = Schema.Literals(webSearchKeyedProviderIds);
export const WebSearchSelectionSchema = Schema.Literals(webSearchSelectionValues);

export const WebSearchModelsSchema = Schema.Struct({
  "openai-codex": Schema.optionalKey(Schema.NullOr(Schema.NonEmptyString)),
  google: Schema.optionalKey(Schema.NullOr(Schema.NonEmptyString)),
  openai: Schema.optionalKey(Schema.NullOr(Schema.NonEmptyString)),
});
export type WebSearchModels = typeof WebSearchModelsSchema.Type;

export const WebSearchSettingsSchema = Schema.Struct({
  provider: Schema.optionalKey(WebSearchSelectionSchema),
  searxngUrl: Schema.optionalKey(Schema.NullOr(Schema.NonEmptyString)),
  models: Schema.optionalKey(WebSearchModelsSchema),
});
export type WebSearchSettings = typeof WebSearchSettingsSchema.Type;

export type WebSearchResultItem = {
  readonly url: string;
  readonly title: string;
  readonly domain: string;
  readonly snippet?: string;
  readonly publishedAt?: string;
};

export type WebSearchToolDetails = {
  readonly kind: "web_search";
  readonly provider: WebSearchProviderId;
  readonly providerName: string;
  readonly model?: string;
  readonly query: string;
  readonly cached: boolean;
  readonly resultCount: number;
  readonly results: WebSearchResultItem[];
};

export type WebFetchToolDetails = {
  readonly kind: "web_fetch";
  readonly url: string;
  readonly finalUrl: string;
  readonly status: number;
  readonly contentType: string;
  readonly format: WebFetchFormat;
  readonly truncated: boolean;
  readonly bytes: number;
  readonly title?: string;
};

export type WebSearchAuthSource = "credential" | "env" | "keyless" | "url" | "none";

export interface WebSearchProviderStatus {
  readonly id: WebSearchProviderId;
  readonly name: string;
  readonly category: "search" | "native";
  readonly available: boolean;
  readonly authSource: WebSearchAuthSource;
  readonly requiresKey: boolean;
  readonly defaultModel?: string;
  readonly model?: string;
  readonly coolingDownUntil?: number;
}

export interface WebSearchStatusSnapshot {
  readonly mode: WebSearchSelection;
  readonly searxngUrl?: string;
  readonly providers: readonly WebSearchProviderStatus[];
}

export interface WebSearchTestResult {
  readonly ok: boolean;
  readonly provider: WebSearchProviderId;
  readonly providerName: string;
  readonly resultCount?: number;
  readonly durationMs: number;
  readonly error?: string;
}

export const WEB_SEARCH_CREDENTIAL_PREFIX = "websearch:";

export function webSearchCredentialKey(providerId: WebSearchKeyedProviderId): string {
  return `${WEB_SEARCH_CREDENTIAL_PREFIX}${providerId}`;
}

export function isWebSearchKeyedProviderId(value: string): value is WebSearchKeyedProviderId {
  return (webSearchKeyedProviderIds as readonly string[]).includes(value);
}

export function isWebSearchModelProviderId(value: string): value is WebSearchModelProviderId {
  return (webSearchModelProviderIds as readonly string[]).includes(value);
}

const VALID_WEB_SEARCH_MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

/** Validate and trim a user-selected search model ID without allowing URL path/query injection. */
export function normalizeWebSearchModelId(raw: string | null | undefined): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || !VALID_WEB_SEARCH_MODEL_PATTERN.test(trimmed)) return undefined;
  return trimmed;
}

export function resolveWebSearchModel(
  providerId: WebSearchModelProviderId,
  models?: WebSearchModels,
): string {
  const configured = models ? normalizeWebSearchModelId(models[providerId]) : undefined;
  return configured ?? DEFAULT_WEB_SEARCH_MODELS[providerId];
}

function hasControlOrWhitespace(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || /\s/u.test(value[i]!)) return true;
  }
  return false;
}

/** Validate and normalize a user-configured SearXNG base URL without accepting embedded credentials. */
export function normalizeSearxngUrl(raw: string | null | undefined): string | undefined {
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
  parsed.hash = "";
  parsed.search = "";
  const pathname = parsed.pathname.replace(/\/+$/u, "");
  return `${parsed.origin}${pathname}`;
}

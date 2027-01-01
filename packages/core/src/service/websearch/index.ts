import { Context, Effect, Layer } from "effect";
import type { CredentialStore } from "@earendil-works/pi-ai";
import {
  isWebSearchModelProviderId,
  normalizeSearxngUrl,
  normalizeWebSearchModelId,
  resolveWebSearchModel,
  webSearchModelProviderIds,
  type WebSearchMode,
  type WebSearchModelProviderId,
  type WebSearchModels,
  type WebSearchProviderId,
  type WebSearchProviderStatus,
  type WebSearchRecency,
  type WebSearchResultItem,
  type WebSearchSelection,
  type WebSearchStatusSnapshot,
  type WebSearchTestResult,
} from "../../shared/web-search.ts";
import { CoreEnvironmentService } from "../environment.ts";
import { RuntimeSettingsService } from "../settings/index.ts";
import { CredentialService } from "../credentials/index.ts";
import {
  DEFAULT_RATE_LIMIT_COOLDOWN_MS,
  DEFAULT_SEARCH_TIMEOUT_MS,
  MAX_COOLDOWN_MS,
  canonicalizeResultUrl,
  normalizeDomainFilters,
  type FetchImpl,
} from "./http.ts";
import { builtinWebSearchAdapters, webSearchAdapterMap } from "./providers/index.ts";
import {
  WebSearchProviderError,
  type NormalizedWebSearchQuery,
  type WebSearchAdapter,
  type WebSearchAdapterContext,
} from "./providers/types.ts";

const CACHE_TTL_MS = 3 * 60_000;
const CACHE_MAX_ENTRIES = 64;
const MAX_SESSION_AFFINITY_ENTRIES = 256;
const UPSTREAM_COOLDOWN_MS = 30_000;
const MAX_SNIPPET_CHARS = 1000;

function sliceSurrogateSafe(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let end = maxChars;
  if (end > 0) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  return text.slice(0, end);
}

function cloneSearchResponse(response: WebSearchResponse, cached: boolean): WebSearchResponse {
  return {
    ...response,
    cached,
    results: response.results.map((item) => ({ ...item })),
  };
}

export interface WebSearchQueryInput {
  readonly query: string;
  readonly maxResults?: number;
  readonly mode?: WebSearchMode;
  readonly recency?: WebSearchRecency;
  readonly includeDomains?: readonly string[];
  readonly excludeDomains?: readonly string[];
  readonly providerOverride?: WebSearchProviderId;
}

export interface WebSearchExecutionOptions {
  readonly sessionId?: string;
  readonly preferredModelProvider?: string;
  readonly signal?: AbortSignal;
  readonly bypassCache?: boolean;
}

export interface WebSearchResponse {
  readonly provider: WebSearchProviderId;
  readonly providerName: string;
  readonly model?: string;
  readonly query: string;
  readonly cached: boolean;
  readonly results: readonly WebSearchResultItem[];
}

export interface WebSearchEngineOptions {
  readonly adapters?: readonly WebSearchAdapter[];
  readonly fetchImpl?: FetchImpl;
  readonly userAgent?: string;
  readonly timeoutMs?: number;
  readonly now?: () => number;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly credentials?: CredentialStore;
  readonly readSettings: () => Promise<{
    readonly provider?: WebSearchSelection;
    readonly searxngUrl?: string | null;
    readonly models?: WebSearchModels;
  }>;
}

export interface WebSearchEngine {
  search(
    input: WebSearchQueryInput,
    options?: WebSearchExecutionOptions,
  ): Promise<WebSearchResponse>;
  status(): Promise<WebSearchStatusSnapshot>;
  testProvider(
    providerId: WebSearchProviderId,
    options?: { readonly signal?: AbortSignal },
  ): Promise<WebSearchTestResult>;
  clearSession(sessionId: string): void;
  invalidateCache(): void;
}

function normalizeQuery(input: WebSearchQueryInput): NormalizedWebSearchQuery {
  const query = input.query.replace(/\s+/gu, " ").trim();
  if (!query) throw new Error("Search query must not be empty");
  if (query.length > 500) {
    throw new Error("Search query must be 500 characters or fewer");
  }
  const maxResults =
    typeof input.maxResults === "number" && Number.isFinite(input.maxResults)
      ? Math.max(1, Math.min(10, Math.round(input.maxResults)))
      : 8;
  const mode: WebSearchMode = input.mode === "fast" || input.mode === "deep" ? input.mode : "auto";
  const recency: WebSearchRecency | undefined =
    input.recency === "day" ||
    input.recency === "week" ||
    input.recency === "month" ||
    input.recency === "year"
      ? input.recency
      : undefined;
  return {
    query,
    maxResults,
    mode,
    ...(recency ? { recency } : {}),
    includeDomains: normalizeDomainFilters(input.includeDomains),
    excludeDomains: normalizeDomainFilters(input.excludeDomains),
  };
}

function deduplicateResults(
  results: readonly WebSearchResultItem[],
  maxResults: number,
): WebSearchResultItem[] {
  const seen = new Set<string>();
  const deduped: WebSearchResultItem[] = [];
  for (const item of results) {
    const key = canonicalizeResultUrl(item.url);
    if (seen.has(key)) continue;
    seen.add(key);
    const snippet =
      item.snippet && item.snippet.length > MAX_SNIPPET_CHARS
        ? `${sliceSurrogateSafe(item.snippet, MAX_SNIPPET_CHARS - 1).trimEnd()}…`
        : item.snippet;
    deduped.push(snippet ? { ...item, snippet } : item);
    if (deduped.length >= maxResults) break;
  }
  return deduped;
}

function computeCooldownUntil(error: WebSearchProviderError, nowMs: number): number | undefined {
  let duration: number | undefined;
  if (error.kind === "rate_limit") {
    duration = error.retryAfterMs ?? DEFAULT_RATE_LIMIT_COOLDOWN_MS;
  } else if (error.kind === "quota") {
    duration = MAX_COOLDOWN_MS;
  } else if (error.kind === "upstream" || error.kind === "timeout") {
    duration = UPSTREAM_COOLDOWN_MS;
  }
  if (duration === undefined || !Number.isFinite(duration) || duration <= 0) return undefined;
  const until = nowMs + Math.min(MAX_COOLDOWN_MS, duration);
  return Number.isFinite(until) ? until : undefined;
}

export function createWebSearchEngine(options: WebSearchEngineOptions): WebSearchEngine {
  const adapters = options.adapters ?? builtinWebSearchAdapters;
  const byId = webSearchAdapterMap(adapters);
  const now = options.now ?? (() => Date.now());
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const userAgent = options.userAgent ?? "eta";
  const timeoutMs = options.timeoutMs ?? DEFAULT_SEARCH_TIMEOUT_MS;
  const env = options.env ?? process.env;

  const cooldowns = new Map<
    WebSearchProviderId,
    { readonly until: number; readonly error: WebSearchProviderError }
  >();
  const sessionAffinity = new Map<string, WebSearchProviderId>();
  const cache = new Map<
    string,
    { readonly expiresAt: number; readonly value: WebSearchResponse }
  >();
  interface InFlightEntry {
    readonly generation: number;
    readonly controller: AbortController;
    readonly promise: Promise<WebSearchResponse>;
    waiters: number;
  }
  let cacheGeneration = 0;
  const inFlight = new Map<string, InFlightEntry>();

  const pruneCooldowns = (timestamp: number) => {
    for (const [id, entry] of cooldowns) {
      if (entry.until <= timestamp || !byId.has(id)) cooldowns.delete(id);
    }
  };

  const sanitizeModels = (
    models: WebSearchModels | undefined,
  ): Readonly<Partial<Record<WebSearchModelProviderId, string>>> => {
    const resolved: Partial<Record<WebSearchModelProviderId, string>> = {};
    if (!models) return resolved;
    for (const id of webSearchModelProviderIds) {
      const normalized = normalizeWebSearchModelId(models[id]);
      if (normalized) resolved[id] = normalized;
    }
    return resolved;
  };

  const activeModelFor = (
    adapter: WebSearchAdapter,
    models: WebSearchModels | undefined,
  ): string | undefined => {
    if (!adapter.defaultModel) return undefined;
    if (isWebSearchModelProviderId(adapter.id)) {
      return resolveWebSearchModel(adapter.id, models);
    }
    return adapter.defaultModel;
  };

  const buildAdapterContext = (
    searxngUrl: string | null | undefined,
    models: WebSearchModels | undefined,
    signal?: AbortSignal,
  ): WebSearchAdapterContext => ({
    fetchImpl,
    userAgent,
    signal,
    timeoutMs,
    now,
    env,
    credentials: options.credentials,
    searxngUrl: normalizeSearxngUrl(searxngUrl),
    searchModels: sanitizeModels(models),
  });

  const orderedAutoCandidates = async (
    ctx: WebSearchAdapterContext,
    sessionId?: string,
    preferredModelProvider?: string,
  ): Promise<WebSearchAdapter[]> => {
    const entries = await Promise.all(
      adapters.map(async (adapter) => ({
        adapter,
        status: await adapter.availability(ctx),
      })),
    );
    const tier1ConfiguredSearch: WebSearchAdapter[] = [];
    const tier2MatchingNative: WebSearchAdapter[] = [];
    const tier3OtherNative: WebSearchAdapter[] = [];
    const tier4KeylessFallback: WebSearchAdapter[] = [];

    for (const { adapter, status } of entries) {
      if (!status.available) continue;
      if (adapter.category === "search" || adapter.id === "deepseek") {
        if (status.authSource === "keyless") {
          tier4KeylessFallback.push(adapter);
        } else {
          tier1ConfiguredSearch.push(adapter);
        }
      } else if (preferredModelProvider && adapter.id === preferredModelProvider) {
        tier2MatchingNative.push(adapter);
      } else {
        tier3OtherNative.push(adapter);
      }
    }

    const ordered = [
      ...tier1ConfiguredSearch,
      ...tier2MatchingNative,
      ...tier3OtherNative,
      ...tier4KeylessFallback,
    ];

    const stickyId = sessionId ? sessionAffinity.get(sessionId) : undefined;
    if (stickyId) {
      const idx = ordered.findIndex((item) => item.id === stickyId);
      // Keep sticky affinity within the highest non-empty tier so adding a keyed provider takes effect immediately.
      const topTier =
        tier1ConfiguredSearch.length > 0
          ? tier1ConfiguredSearch
          : tier2MatchingNative.length > 0
            ? tier2MatchingNative
            : tier3OtherNative.length > 0
              ? tier3OtherNative
              : tier4KeylessFallback;
      if (idx > 0 && topTier.some((item) => item.id === stickyId)) {
        const [sticky] = ordered.splice(idx, 1);
        if (sticky) ordered.unshift(sticky);
      }
    }
    return ordered;
  };

  const recordSessionAffinity = (sessionId: string, providerId: WebSearchProviderId) => {
    sessionAffinity.delete(sessionId);
    sessionAffinity.set(sessionId, providerId);
    while (sessionAffinity.size > MAX_SESSION_AFFINITY_ENTRIES) {
      const oldest = sessionAffinity.keys().next().value;
      if (oldest === undefined) break;
      sessionAffinity.delete(oldest);
    }
  };

  const cacheKeyFor = (
    selection: WebSearchSelection,
    preferredModelProvider: string | undefined,
    searxngUrl: string | null | undefined,
    models: WebSearchModels | undefined,
    query: NormalizedWebSearchQuery,
  ) =>
    JSON.stringify([
      selection,
      selection === "auto" ? (preferredModelProvider ?? "") : "",
      normalizeSearxngUrl(searxngUrl) ?? "",
      webSearchModelProviderIds.map((id) => normalizeWebSearchModelId(models?.[id]) ?? ""),
      query.query.toLowerCase(),
      query.maxResults,
      query.mode,
      query.recency ?? "",
      query.includeDomains,
      query.excludeDomains,
    ]);

  const readCache = (key: string): WebSearchResponse | undefined => {
    const entry = cache.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= now()) {
      cache.delete(key);
      return undefined;
    }
    // Refresh LRU order.
    cache.delete(key);
    cache.set(key, entry);
    return cloneSearchResponse(entry.value, true);
  };

  const writeCache = (key: string, value: WebSearchResponse) => {
    if (cache.has(key)) cache.delete(key);
    cache.set(key, { expiresAt: now() + CACHE_TTL_MS, value: cloneSearchResponse(value, false) });
    while (cache.size > CACHE_MAX_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  };

  const executeSearch = async (
    normalized: NormalizedWebSearchQuery,
    selection: WebSearchSelection,
    searxngUrl: string | null | undefined,
    models: WebSearchModels | undefined,
    execOptions: WebSearchExecutionOptions,
  ): Promise<WebSearchResponse> => {
    const ctx = buildAdapterContext(searxngUrl, models, execOptions.signal);
    const timestamp = now();
    pruneCooldowns(timestamp);

    if (selection !== "auto") {
      const adapter = byId.get(selection);
      if (!adapter) {
        throw new WebSearchProviderError({
          providerId: selection,
          kind: "unconfigured",
          message: `Unknown web search provider: ${selection}`,
        });
      }
      const rawResults = await adapter.search(normalized, ctx);
      const model = activeModelFor(adapter, models);
      return {
        provider: adapter.id,
        providerName: adapter.name,
        ...(model ? { model } : {}),
        query: normalized.query,
        cached: false,
        results: deduplicateResults(rawResults, normalized.maxResults),
      };
    }

    const candidates = await orderedAutoCandidates(
      ctx,
      execOptions.sessionId,
      execOptions.preferredModelProvider,
    );
    if (candidates.length === 0) {
      throw new WebSearchProviderError({
        providerId: "exa",
        kind: "unconfigured",
        message:
          "No web search provider is available. Configure a search provider in Settings → Tools.",
      });
    }

    let lastError: WebSearchProviderError | undefined;
    let triedAny = false;

    for (const adapter of candidates) {
      if (execOptions.signal?.aborted) {
        throw new WebSearchProviderError({
          providerId: adapter.id,
          kind: "aborted",
          message: "Web search cancelled",
        });
      }
      const currentCooldown = cooldowns.get(adapter.id);
      if (currentCooldown && currentCooldown.until > now()) {
        lastError = currentCooldown.error;
        continue;
      }
      triedAny = true;
      try {
        const rawResults = await adapter.search(normalized, ctx);
        const deduped = deduplicateResults(rawResults, normalized.maxResults);
        if (execOptions.sessionId && deduped.length > 0) {
          recordSessionAffinity(execOptions.sessionId, adapter.id);
        }
        const model = activeModelFor(adapter, models);
        return {
          provider: adapter.id,
          providerName: adapter.name,
          ...(model ? { model } : {}),
          query: normalized.query,
          cached: false,
          results: deduped,
        };
      } catch (error) {
        const providerError =
          error instanceof WebSearchProviderError
            ? error
            : new WebSearchProviderError({
                providerId: adapter.id,
                kind: "upstream",
                message: error instanceof Error ? error.message : `${adapter.name} search failed`,
                cause: error,
              });
        if (providerError.kind === "aborted") throw providerError;
        lastError = providerError;
        const until = computeCooldownUntil(providerError, now());
        if (until !== undefined) {
          cooldowns.set(adapter.id, { until, error: providerError });
        }
        // Auth failures do not silently vanish if this was the sole candidate,
        // but in auto mode we still try remaining healthy providers before failing.
      }
    }

    if (!triedAny && lastError) throw lastError;
    throw (
      lastError ??
      new WebSearchProviderError({
        providerId: candidates[0]!.id,
        kind: "upstream",
        message: "All web search providers failed",
      })
    );
  };

  return {
    async search(input, execOptions = {}) {
      const normalized = normalizeQuery(input);
      const generation = cacheGeneration;
      const settings = await options.readSettings();
      const selection: WebSearchSelection = input.providerOverride ?? settings.provider ?? "auto";
      const abortError = () =>
        new WebSearchProviderError({
          providerId: selection === "auto" ? "exa" : selection,
          kind: "aborted",
          message: "Web search cancelled",
        });
      if (execOptions.signal?.aborted) throw abortError();
      const key = cacheKeyFor(
        selection,
        execOptions.preferredModelProvider,
        settings.searxngUrl,
        settings.models,
        normalized,
      );

      if (!execOptions.bypassCache && generation === cacheGeneration) {
        const cached = readCache(key);
        if (cached) return cached;
      }

      if (execOptions.bypassCache || generation !== cacheGeneration) {
        return await executeSearch(
          normalized,
          selection,
          settings.searxngUrl,
          settings.models,
          execOptions,
        );
      }

      // Coalesce concurrent callers onto a shared controller so one caller's abort
      // cancels only itself; abort upstream only when every waiter has cancelled.
      let entry = inFlight.get(key);
      if (!entry || entry.generation !== cacheGeneration) {
        const controller = new AbortController();
        const sharedPromise = executeSearch(
          normalized,
          selection,
          settings.searxngUrl,
          settings.models,
          { ...execOptions, signal: controller.signal },
        ).then((result) => {
          if (generation === cacheGeneration && result.results.length > 0) {
            writeCache(key, result);
          }
          return result;
        });
        const created: InFlightEntry = {
          generation,
          controller,
          promise: sharedPromise,
          waiters: 0,
        };
        sharedPromise
          .finally(() => {
            if (inFlight.get(key) === created) inFlight.delete(key);
          })
          .catch(() => {});
        inFlight.set(key, created);
        entry = created;
      }

      const active = entry;
      active.waiters++;
      return await new Promise<WebSearchResponse>((resolve, reject) => {
        let settled = false;
        const onAbort = () => {
          if (settled) return;
          settled = true;
          active.waiters--;
          if (active.waiters <= 0) {
            if (inFlight.get(key) === active) inFlight.delete(key);
            active.controller.abort();
          }
          reject(abortError());
        };
        execOptions.signal?.addEventListener("abort", onAbort, { once: true });
        active.promise.then(
          (res) => {
            if (settled) return;
            settled = true;
            execOptions.signal?.removeEventListener("abort", onAbort);
            resolve(cloneSearchResponse(res, res.cached));
          },
          (err) => {
            if (settled) return;
            settled = true;
            execOptions.signal?.removeEventListener("abort", onAbort);
            reject(err);
          },
        );
      });
    },

    async status(): Promise<WebSearchStatusSnapshot> {
      const settings = await options.readSettings();
      const timestamp = now();
      pruneCooldowns(timestamp);
      const searxngUrl = normalizeSearxngUrl(settings.searxngUrl ?? env.SEARXNG_URL);
      const ctx = buildAdapterContext(settings.searxngUrl, settings.models);
      const providers: WebSearchProviderStatus[] = await Promise.all(
        adapters.map(async (adapter) => {
          const availability = await adapter.availability(ctx);
          const cooldown = cooldowns.get(adapter.id);
          const model = activeModelFor(adapter, settings.models);
          return {
            id: adapter.id,
            name: adapter.name,
            category: adapter.category,
            available: availability.available,
            authSource: availability.authSource,
            requiresKey: adapter.requiresKey,
            ...(adapter.defaultModel ? { defaultModel: adapter.defaultModel } : {}),
            ...(model ? { model } : {}),
            ...(cooldown && cooldown.until > timestamp ? { coolingDownUntil: cooldown.until } : {}),
          };
        }),
      );
      return {
        mode: settings.provider ?? "auto",
        ...(searxngUrl ? { searxngUrl } : {}),
        providers,
      };
    },

    async testProvider(
      providerId: WebSearchProviderId,
      testOptions: { readonly signal?: AbortSignal } = {},
    ): Promise<WebSearchTestResult> {
      const adapter = byId.get(providerId);
      const started = now();
      if (!adapter) {
        return {
          ok: false,
          provider: providerId,
          providerName: providerId,
          durationMs: 0,
          error: `Unknown provider: ${providerId}`,
        };
      }
      try {
        const result = await this.search(
          { query: "OpenAI", maxResults: 3, mode: "fast", providerOverride: providerId },
          { signal: testOptions.signal, bypassCache: true },
        );
        cooldowns.delete(providerId);
        return {
          ok: true,
          provider: adapter.id,
          providerName: adapter.name,
          resultCount: result.results.length,
          durationMs: Math.max(0, now() - started),
        };
      } catch (error) {
        return {
          ok: false,
          provider: adapter.id,
          providerName: adapter.name,
          durationMs: Math.max(0, now() - started),
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },

    clearSession(sessionId: string) {
      sessionAffinity.delete(sessionId);
    },

    invalidateCache() {
      cacheGeneration++;
      cache.clear();
      cooldowns.clear();
      inFlight.clear();
    },
  };
}

export class WebSearchService extends Context.Service<WebSearchService, WebSearchEngine>()(
  "eta/core/service/websearch/WebSearchService",
) {
  static readonly layer = Layer.effect(
    WebSearchService,
    Effect.gen(function* () {
      const settingsService = yield* RuntimeSettingsService;
      const environment = yield* CoreEnvironmentService;
      const maybeCredentials = yield* Effect.serviceOption(CredentialService);
      const credentialStore =
        maybeCredentials._tag === "Some"
          ? maybeCredentials.value.store
          : environment.credentials?.store;
      const subscribeCredentials =
        maybeCredentials._tag === "Some"
          ? (listener: () => void) => maybeCredentials.value.subscribe(listener)
          : environment.credentials?.subscribe
            ? (listener: () => void) => environment.credentials!.subscribe!(listener)
            : undefined;

      const engine = createWebSearchEngine({
        userAgent: environment.userAgent,
        credentials: credentialStore,
        readSettings: async () => (await Effect.runPromise(settingsService.read)).webSearch ?? {},
      });

      const unsubscribeSettings = settingsService.subscribe(() => engine.invalidateCache());
      const unsubscribeCreds = subscribeCredentials?.(() => engine.invalidateCache());
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          unsubscribeSettings();
          unsubscribeCreds?.();
        }),
      );

      return WebSearchService.of(engine);
    }),
  );
}

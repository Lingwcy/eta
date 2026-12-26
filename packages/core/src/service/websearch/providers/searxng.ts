import { normalizeSearxngUrl, type WebSearchResultItem } from "../../../shared/web-search.ts";
import {
  MAX_SEARCH_RESPONSE_BYTES,
  applyDomainOperators,
  fetchWithSafeRedirects,
  readBoundedText,
} from "../http.ts";
import { httpStatusToProviderError, toResultItem, wrapProviderThrownError } from "./helpers.ts";
import {
  WebSearchProviderError,
  type WebSearchAdapter,
  type WebSearchAdapterContext,
} from "./types.ts";

function resolveSearxngBaseUrl(ctx: WebSearchAdapterContext): {
  readonly baseUrl?: string;
  readonly authSource: "url" | "env" | "none";
} {
  const configured = normalizeSearxngUrl(ctx.searxngUrl);
  if (configured) return { baseUrl: configured, authSource: "url" };
  const fromEnv = normalizeSearxngUrl(ctx.env.SEARXNG_URL);
  if (fromEnv) return { baseUrl: fromEnv, authSource: "env" };
  return { authSource: "none" };
}

export const searxngAdapter: WebSearchAdapter = {
  id: "searxng",
  name: "SearXNG",
  category: "search",
  requiresKey: false,
  async availability(ctx) {
    const resolved = resolveSearxngBaseUrl(ctx);
    return { available: Boolean(resolved.baseUrl), authSource: resolved.authSource };
  },
  async search(input, ctx) {
    try {
      const { baseUrl } = resolveSearxngBaseUrl(ctx);
      if (!baseUrl) {
        throw new WebSearchProviderError({
          providerId: "searxng",
          kind: "unconfigured",
          message: "SearXNG URL is not configured",
        });
      }
      const url = new URL(`${baseUrl}/search`);
      url.searchParams.set("format", "json");
      url.searchParams.set(
        "q",
        applyDomainOperators(input.query, input.includeDomains, input.excludeDomains),
      );
      if (input.recency) {
        url.searchParams.set("time_range", input.recency);
      }
      const { response } = await fetchWithSafeRedirects(
        url.href,
        {
          method: "GET",
          headers: {
            Accept: "application/json",
            "User-Agent": ctx.userAgent,
          },
        },
        { fetchImpl: ctx.fetchImpl, signal: ctx.signal, timeoutMs: ctx.timeoutMs },
      );
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw httpStatusToProviderError("searxng", "SearXNG", response, ctx.now());
      }
      const body = await readBoundedText(response, MAX_SEARCH_RESPONSE_BYTES, "SearXNG");
      const parsed = JSON.parse(body) as {
        results?: Array<{
          url?: unknown;
          title?: unknown;
          content?: unknown;
          publishedDate?: unknown;
        }>;
      };
      const items: WebSearchResultItem[] = [];
      for (const row of parsed.results ?? []) {
        const item = toResultItem({
          url: row.url,
          title: row.title,
          snippet: row.content,
          publishedAt: row.publishedDate,
        });
        if (item) items.push(item);
        if (items.length >= input.maxResults) break;
      }
      return items;
    } catch (error) {
      throw wrapProviderThrownError("searxng", "SearXNG", error, ctx.signal);
    }
  },
};

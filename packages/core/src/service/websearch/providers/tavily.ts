import { webSearchCredentialKey, type WebSearchResultItem } from "../../../shared/web-search.ts";
import { MAX_SEARCH_RESPONSE_BYTES, fetchWithSafeRedirects, readBoundedText } from "../http.ts";
import { httpStatusToProviderError, toResultItem, wrapProviderThrownError } from "./helpers.ts";
import {
  WebSearchProviderError,
  extractApiKey,
  readStoredCredential,
  type WebSearchAdapter,
  type WebSearchAdapterContext,
} from "./types.ts";

export const TAVILY_ENDPOINT = "https://api.tavily.com/search";

async function resolveTavilyKey(ctx: WebSearchAdapterContext): Promise<{
  readonly key?: string;
  readonly authSource: "credential" | "env" | "none";
}> {
  const stored = extractApiKey(
    await readStoredCredential(ctx.credentials, webSearchCredentialKey("tavily"), ctx.signal),
  );
  if (stored) return { key: stored, authSource: "credential" };
  const envKey = ctx.env.TAVILY_API_KEY?.trim();
  if (envKey) return { key: envKey, authSource: "env" };
  return { authSource: "none" };
}

export const tavilyAdapter: WebSearchAdapter = {
  id: "tavily",
  name: "Tavily",
  category: "search",
  requiresKey: true,
  async availability(ctx) {
    const resolved = await resolveTavilyKey(ctx);
    return { available: Boolean(resolved.key), authSource: resolved.authSource };
  },
  async search(input, ctx) {
    try {
      const { key } = await resolveTavilyKey(ctx);
      if (!key) {
        throw new WebSearchProviderError({
          providerId: "tavily",
          kind: "unconfigured",
          message: "Tavily API key is not configured",
        });
      }
      const { response } = await fetchWithSafeRedirects(
        TAVILY_ENDPOINT,
        {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            "User-Agent": ctx.userAgent,
            Authorization: `Bearer ${key}`,
          },
          body: JSON.stringify({
            query: input.query,
            search_depth: input.mode === "deep" ? "advanced" : "basic",
            chunks_per_source: 3,
            max_results: input.maxResults,
            ...(input.recency ? { time_range: input.recency } : {}),
            ...(input.includeDomains.length ? { include_domains: [...input.includeDomains] } : {}),
            ...(input.excludeDomains.length ? { exclude_domains: [...input.excludeDomains] } : {}),
          }),
        },
        { fetchImpl: ctx.fetchImpl, signal: ctx.signal, timeoutMs: ctx.timeoutMs },
      );
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw httpStatusToProviderError("tavily", "Tavily", response, ctx.now());
      }
      const body = await readBoundedText(response, MAX_SEARCH_RESPONSE_BYTES, "Tavily");
      const parsed = JSON.parse(body) as {
        results?: Array<{
          url?: unknown;
          title?: unknown;
          content?: unknown;
          published_date?: unknown;
        }>;
      };
      const items: WebSearchResultItem[] = [];
      for (const row of parsed.results ?? []) {
        const item = toResultItem({
          url: row.url,
          title: row.title,
          snippet: row.content,
          publishedAt: row.published_date,
        });
        if (item) items.push(item);
      }
      return items;
    } catch (error) {
      throw wrapProviderThrownError("tavily", "Tavily", error, ctx.signal);
    }
  },
};

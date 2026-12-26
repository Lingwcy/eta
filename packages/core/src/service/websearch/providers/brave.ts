import {
  webSearchCredentialKey,
  type WebSearchRecency,
  type WebSearchResultItem,
} from "../../../shared/web-search.ts";
import {
  MAX_SEARCH_RESPONSE_BYTES,
  applyDomainOperators,
  fetchWithSafeRedirects,
  readBoundedText,
} from "../http.ts";
import { httpStatusToProviderError, toResultItem, wrapProviderThrownError } from "./helpers.ts";
import {
  WebSearchProviderError,
  extractApiKey,
  readStoredCredential,
  type WebSearchAdapter,
  type WebSearchAdapterContext,
} from "./types.ts";

export const BRAVE_ENDPOINT = "https://api.search.brave.com/res/v1/web/search";

const FRESHNESS: Record<WebSearchRecency, string> = {
  day: "pd",
  week: "pw",
  month: "pm",
  year: "py",
};

async function resolveBraveKey(ctx: WebSearchAdapterContext): Promise<{
  readonly key?: string;
  readonly authSource: "credential" | "env" | "none";
}> {
  const stored = extractApiKey(
    await readStoredCredential(ctx.credentials, webSearchCredentialKey("brave"), ctx.signal),
  );
  if (stored) return { key: stored, authSource: "credential" };
  const envKey = ctx.env.BRAVE_API_KEY?.trim();
  if (envKey) return { key: envKey, authSource: "env" };
  return { authSource: "none" };
}

export const braveAdapter: WebSearchAdapter = {
  id: "brave",
  name: "Brave Search",
  category: "search",
  requiresKey: true,
  async availability(ctx) {
    const resolved = await resolveBraveKey(ctx);
    return { available: Boolean(resolved.key), authSource: resolved.authSource };
  },
  async search(input, ctx) {
    try {
      const { key } = await resolveBraveKey(ctx);
      if (!key) {
        throw new WebSearchProviderError({
          providerId: "brave",
          kind: "unconfigured",
          message: "Brave Search API key is not configured",
        });
      }
      const url = new URL(BRAVE_ENDPOINT);
      url.searchParams.set(
        "q",
        applyDomainOperators(input.query, input.includeDomains, input.excludeDomains),
      );
      url.searchParams.set("count", String(input.maxResults));
      if (input.recency) {
        url.searchParams.set("freshness", FRESHNESS[input.recency]);
      }
      const { response } = await fetchWithSafeRedirects(
        url.href,
        {
          method: "GET",
          headers: {
            Accept: "application/json",
            "User-Agent": ctx.userAgent,
            "X-Subscription-Token": key,
          },
        },
        { fetchImpl: ctx.fetchImpl, signal: ctx.signal, timeoutMs: ctx.timeoutMs },
      );
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw httpStatusToProviderError("brave", "Brave Search", response, ctx.now());
      }
      const body = await readBoundedText(response, MAX_SEARCH_RESPONSE_BYTES, "Brave Search");
      const parsed = JSON.parse(body) as {
        web?: {
          results?: Array<{
            url?: unknown;
            title?: unknown;
            description?: unknown;
            extra_snippets?: unknown;
            age?: unknown;
            page_age?: unknown;
          }>;
        };
      };
      const items: WebSearchResultItem[] = [];
      for (const row of parsed.web?.results ?? []) {
        const snippets = [
          typeof row.description === "string" ? row.description : "",
          ...(Array.isArray(row.extra_snippets)
            ? row.extra_snippets.filter((value): value is string => typeof value === "string")
            : []),
        ].filter(Boolean);
        const item = toResultItem({
          url: row.url,
          title: row.title,
          snippet: snippets.join("\n"),
          publishedAt: row.page_age ?? row.age,
        });
        if (item) items.push(item);
      }
      return items;
    } catch (error) {
      throw wrapProviderThrownError("brave", "Brave Search", error, ctx.signal);
    }
  },
};

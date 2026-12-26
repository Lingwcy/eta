import { webSearchCredentialKey, type WebSearchResultItem } from "../../../shared/web-search.ts";
import {
  MAX_SEARCH_RESPONSE_BYTES,
  applyDomainOperators,
  fetchWithSafeRedirects,
  parseMcpToolResult,
  readBoundedText,
} from "../http.ts";
import {
  httpStatusToProviderError,
  recencyStartDateIso,
  toResultItem,
  wrapProviderThrownError,
} from "./helpers.ts";
import {
  extractApiKey,
  readStoredCredential,
  type NormalizedWebSearchQuery,
  type WebSearchAdapter,
  type WebSearchAdapterContext,
} from "./types.ts";

export const EXA_REST_ENDPOINT = "https://api.exa.ai/search";
export const EXA_MCP_ENDPOINT = "https://mcp.exa.ai/mcp";

async function resolveExaKey(ctx: WebSearchAdapterContext): Promise<{
  readonly key?: string;
  readonly authSource: "credential" | "env" | "keyless";
}> {
  const stored = extractApiKey(
    await readStoredCredential(ctx.credentials, webSearchCredentialKey("exa"), ctx.signal),
  );
  if (stored) return { key: stored, authSource: "credential" };
  const envKey = ctx.env.EXA_API_KEY?.trim();
  if (envKey) return { key: envKey, authSource: "env" };
  return { authSource: "keyless" };
}

export function parseExaMcpBlocks(text: string): WebSearchResultItem[] {
  const results: WebSearchResultItem[] = [];
  for (const block of text.split(/\n\n---\n\n/u)) {
    const url = block.match(/^URL:\s*(.+)$/mu)?.[1]?.trim();
    if (!url) continue;
    const title = block.match(/^Title:\s*(.+)$/mu)?.[1]?.trim();
    const published = block.match(/^Published(?:\s+Date)?:\s*(.+)$/imu)?.[1]?.trim();
    const content = block.match(/^(?:Highlights|Text):\s*\n?([\s\S]*)$/mu)?.[1]?.trim();
    const item = toResultItem({ url, title, snippet: content, publishedAt: published });
    if (item) results.push(item);
  }
  return results;
}

async function searchExaRest(
  key: string,
  input: NormalizedWebSearchQuery,
  ctx: WebSearchAdapterContext,
): Promise<readonly WebSearchResultItem[]> {
  const startPublishedDate = recencyStartDateIso(input.recency, ctx.now());
  const payload = {
    query: input.query,
    numResults: input.maxResults,
    type: input.mode === "fast" ? "fast" : input.mode === "deep" ? "deep" : "auto",
    ...(input.includeDomains.length ? { includeDomains: [...input.includeDomains] } : {}),
    ...(input.excludeDomains.length ? { excludeDomains: [...input.excludeDomains] } : {}),
    ...(startPublishedDate ? { startPublishedDate } : {}),
    contents: {
      highlights: { numSentences: 4, highlightsPerUrl: 2 },
    },
  };
  const { response } = await fetchWithSafeRedirects(
    EXA_REST_ENDPOINT,
    {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "User-Agent": ctx.userAgent,
        "x-api-key": key,
      },
      body: JSON.stringify(payload),
    },
    { fetchImpl: ctx.fetchImpl, signal: ctx.signal, timeoutMs: ctx.timeoutMs },
  );
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw httpStatusToProviderError("exa", "Exa", response, ctx.now());
  }
  const text = await readBoundedText(response, MAX_SEARCH_RESPONSE_BYTES, "Exa");
  const parsed = JSON.parse(text) as {
    results?: Array<{
      url?: unknown;
      title?: unknown;
      publishedDate?: unknown;
      highlights?: unknown;
      text?: unknown;
    }>;
  };
  const items: WebSearchResultItem[] = [];
  for (const row of parsed.results ?? []) {
    const snippet = Array.isArray(row.highlights)
      ? row.highlights.filter((value): value is string => typeof value === "string").join("\n")
      : row.text;
    const item = toResultItem({
      url: row.url,
      title: row.title,
      snippet,
      publishedAt: row.publishedDate,
    });
    if (item) items.push(item);
  }
  return items;
}

async function searchExaMcp(
  input: NormalizedWebSearchQuery,
  ctx: WebSearchAdapterContext,
): Promise<readonly WebSearchResultItem[]> {
  const query = applyDomainOperators(input.query, input.includeDomains, input.excludeDomains);
  const { response } = await fetchWithSafeRedirects(
    EXA_MCP_ENDPOINT,
    {
      method: "POST",
      headers: {
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
        "User-Agent": ctx.userAgent,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "web_search_exa",
          arguments: {
            query,
            numResults: input.maxResults,
            type: input.mode,
            livecrawl: "fallback",
            contextMaxCharacters: 10_000,
          },
        },
      }),
    },
    { fetchImpl: ctx.fetchImpl, signal: ctx.signal, timeoutMs: ctx.timeoutMs },
  );
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw httpStatusToProviderError("exa", "Exa", response, ctx.now());
  }
  const body = await readBoundedText(response, MAX_SEARCH_RESPONSE_BYTES, "Exa MCP");
  const result = parseMcpToolResult(body, "web_search_exa") as {
    content?: Array<{ type?: string; text?: string }>;
  } | null;
  const textBlock = result?.content?.find((item) => typeof item.text === "string")?.text;
  return textBlock ? parseExaMcpBlocks(textBlock) : [];
}

export const exaAdapter: WebSearchAdapter = {
  id: "exa",
  name: "Exa",
  category: "search",
  requiresKey: false,
  async availability(ctx) {
    const resolved = await resolveExaKey(ctx);
    return { available: true, authSource: resolved.authSource };
  },
  async search(input, ctx) {
    try {
      const resolved = await resolveExaKey(ctx);
      if (resolved.key) {
        return await searchExaRest(resolved.key, input, ctx);
      }
      return await searchExaMcp(input, ctx);
    } catch (error) {
      throw wrapProviderThrownError("exa", "Exa", error, ctx.signal);
    }
  },
};

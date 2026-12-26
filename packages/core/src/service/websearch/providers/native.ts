import {
  DEFAULT_WEB_SEARCH_MODELS,
  normalizeWebSearchModelId,
  type WebSearchModelProviderId,
  type WebSearchProviderId,
  type WebSearchResultItem,
} from "../../../shared/web-search.ts";
import {
  MAX_SEARCH_RESPONSE_BYTES,
  applyDomainOperators,
  fetchWithSafeRedirects,
  readBoundedText,
} from "../http.ts";
import {
  cleanSnippet,
  httpStatusToProviderError,
  toResultItem,
  wrapProviderThrownError,
} from "./helpers.ts";
import {
  WebSearchProviderError,
  extractApiKey,
  extractBearerToken,
  readStoredCredential,
  type NormalizedWebSearchQuery,
  type WebSearchAdapter,
  type WebSearchAdapterContext,
} from "./types.ts";

const CODEX_RESPONSES_ENDPOINT = "https://chatgpt.com/backend-api/codex/responses";
const OPENAI_RESPONSES_ENDPOINT = "https://api.openai.com/v1/responses";
const DEEPSEEK_SEARCH_ENDPOINT = "https://api.deepseek.com/v1/tools/search";
const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const CODEX_JWT_CLAIM_PATH = "https://api.openai.com/auth";
const NATIVE_SSE_MAX_BYTES = 512 * 1024;

function resolveNativeModel(
  providerId: WebSearchModelProviderId,
  ctx: WebSearchAdapterContext,
): string {
  return (
    normalizeWebSearchModelId(ctx.searchModels?.[providerId]) ??
    DEFAULT_WEB_SEARCH_MODELS[providerId]
  );
}

const NATIVE_SEARCH_INSTRUCTIONS =
  "Use the web_search tool to find current, authoritative sources for the query. Write plain, concise sentences citing each source inline without Markdown tables. Do not invent URLs.";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function buildNativePrompt(input: NormalizedWebSearchQuery): string {
  const effectiveQuery = applyDomainOperators(
    input.query,
    input.includeDomains,
    input.excludeDomains,
  );
  const hints: string[] = [];
  if (input.recency) hints.push(`Prefer sources from the past ${input.recency}.`);
  hints.push(`Return up to ${input.maxResults} distinct, high-signal sources.`);
  return `Search the web for: ${effectiveQuery}\n${hints.join(" ")}`;
}

function decodeBase64Url(value: string): string {
  const padded = value.replace(/-/gu, "+").replace(/_/gu, "/");
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(`${padded}${"=".repeat(padLen)}`, "base64").toString("utf8");
}

export function extractCodexAccountId(token: string): string | undefined {
  try {
    const parts = token.split(".");
    if (parts.length !== 3 || !parts[1]) return undefined;
    const payload = JSON.parse(decodeBase64Url(parts[1])) as Record<string, unknown>;
    const auth = payload[CODEX_JWT_CLAIM_PATH];
    if (!isRecord(auth)) return undefined;
    return typeof auth.chatgpt_account_id === "string" && auth.chatgpt_account_id.trim()
      ? auth.chatgpt_account_id.trim()
      : undefined;
  } catch {
    return undefined;
  }
}

function extractInlineMarkdownLinks(text: string): WebSearchResultItem[] {
  const results: WebSearchResultItem[] = [];
  const pattern = /\[([^\]\n]{1,180})\]\((https?:\/\/[^\s)]+)\)/gu;
  for (const match of text.matchAll(pattern)) {
    const title = match[1]?.trim();
    const url = match[2]?.trim();
    const item = toResultItem({ url, title });
    if (item) results.push(item);
  }
  return results;
}

/** Extract url_citation annotations, web_search_call results, and inline citations from Responses API output items. */
export function extractResponsesOutput(
  outputItems: readonly unknown[],
  maxResults: number,
): WebSearchResultItem[] {
  const found: WebSearchResultItem[] = [];
  const textParts: string[] = [];

  const collectMessageContent = (content: unknown) => {
    if (!Array.isArray(content)) return;
    for (const part of content) {
      if (!isRecord(part)) continue;
      const partText = typeof part.text === "string" ? part.text : "";
      if (partText.trim()) textParts.push(partText.trim());
      if (Array.isArray(part.annotations)) {
        for (const annotation of part.annotations) {
          if (!isRecord(annotation)) continue;
          const url =
            annotation.url ??
            (isRecord(annotation.url_citation) ? annotation.url_citation.url : undefined);
          const title =
            annotation.title ??
            (isRecord(annotation.url_citation) ? annotation.url_citation.title : undefined);
          const start =
            typeof annotation.start_index === "number"
              ? annotation.start_index
              : isRecord(annotation.url_citation) &&
                  typeof annotation.url_citation.start_index === "number"
                ? annotation.url_citation.start_index
                : undefined;
          const end =
            typeof annotation.end_index === "number"
              ? annotation.end_index
              : isRecord(annotation.url_citation) &&
                  typeof annotation.url_citation.end_index === "number"
                ? annotation.url_citation.end_index
                : undefined;
          let snippet: string | undefined;
          if (partText && start !== undefined && end !== undefined && end >= start) {
            const windowStart = Math.max(0, start - 180);
            const windowEnd = Math.min(partText.length, end + 180);
            snippet = partText.slice(windowStart, windowEnd);
          }
          const item = toResultItem({ url, title, snippet });
          if (item) found.push(item);
        }
      }
      if (Array.isArray(part.citations)) {
        for (const citation of part.citations) {
          if (!isRecord(citation)) continue;
          const source = isRecord(citation.source) ? citation.source : citation;
          const start = typeof citation.start_index === "number" ? citation.start_index : undefined;
          const end = typeof citation.end_index === "number" ? citation.end_index : undefined;
          let snippet: string | undefined;
          if (partText && start !== undefined && end !== undefined && end >= start) {
            snippet = partText.slice(
              Math.max(0, start - 180),
              Math.min(partText.length, end + 180),
            );
          }
          const item = toResultItem({
            url: source.url,
            title: source.title,
            snippet,
            publishedAt: source.page_age ?? source.date,
          });
          if (item) found.push(item);
        }
      }
    }
  };

  for (const item of outputItems) {
    if (!isRecord(item)) continue;
    if (item.type === "message") {
      collectMessageContent(item.content);
    } else if (item.type === "web_search_call" && isRecord(item.action)) {
      const sources = item.action.sources;
      if (Array.isArray(sources)) {
        for (const source of sources) {
          if (!isRecord(source)) continue;
          const parsed = toResultItem({
            url: source.url,
            title: source.title,
            snippet: source.snippet ?? source.text,
          });
          if (parsed) found.push(parsed);
        }
      }
    }
  }

  const fullText = textParts.join("\n\n").trim();
  if (found.length === 0 && fullText) {
    found.push(...extractInlineMarkdownLinks(fullText));
  }
  const summary = cleanSnippet(fullText, 900);
  if (summary && found.length > 0 && !found[0]!.snippet) {
    found[0] = { ...found[0]!, snippet: summary };
  }
  return found.slice(0, maxResults);
}

/** Parse Responses API payloads whether returned as JSON or SSE stream. */
export function parseResponsesSearchBody(body: string, maxResults: number): WebSearchResultItem[] {
  const trimmed = body.trim();
  if (trimmed.startsWith("{")) {
    const parsed = JSON.parse(trimmed) as { output?: unknown };
    return Array.isArray(parsed.output) ? extractResponsesOutput(parsed.output, maxResults) : [];
  }
  const outputItems: unknown[] = [];
  const streamedAnnotations: WebSearchResultItem[] = [];
  let completedOutput: unknown[] | undefined;
  for (const block of body.replace(/\r\n/gu, "\n").split("\n\n")) {
    if (!block.trim()) continue;
    const dataLines: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
    }
    const payload = dataLines.join("\n").trim();
    if (!payload || payload === "[DONE]") continue;
    let event: unknown;
    try {
      event = JSON.parse(payload);
    } catch {
      continue;
    }
    if (!isRecord(event)) continue;
    if (
      event.type === "response.completed" &&
      isRecord(event.response) &&
      Array.isArray(event.response.output) &&
      event.response.output.length > 0
    ) {
      completedOutput = event.response.output;
    } else if (event.type === "response.output_item.done" && isRecord(event.item)) {
      outputItems.push(event.item);
    } else if (
      event.type === "response.output_text.annotation.added" &&
      isRecord(event.annotation)
    ) {
      const ann = event.annotation;
      const item = toResultItem({
        url: ann.url ?? (isRecord(ann.url_citation) ? ann.url_citation.url : undefined),
        title: ann.title ?? (isRecord(ann.url_citation) ? ann.url_citation.title : undefined),
      });
      if (item) streamedAnnotations.push(item);
    }
  }
  const extracted = extractResponsesOutput(completedOutput ?? outputItems, maxResults);
  if (extracted.length > 0) return extracted;
  return streamedAnnotations.slice(0, maxResults);
}

/** Parse DeepSeek's standalone /v1/tools/search JSON response. */
export function parseDeepSeekSearchBody(body: string, maxResults: number): WebSearchResultItem[] {
  const parsed = JSON.parse(body) as {
    results?: Array<{
      url?: unknown;
      title?: unknown;
      snippet?: unknown;
      summary?: unknown;
      content?: unknown;
      date?: unknown;
    }>;
  };
  const items: WebSearchResultItem[] = [];
  for (const row of parsed.results ?? []) {
    const snippet =
      (typeof row.snippet === "string" && row.snippet.trim() ? row.snippet : undefined) ??
      (typeof row.summary === "string" && row.summary.trim() ? row.summary : undefined) ??
      (typeof row.content === "string" && row.content.trim() ? row.content : undefined);
    const item = toResultItem({
      url: row.url,
      title: row.title,
      snippet,
      publishedAt: row.date,
    });
    if (item) items.push(item);
    if (items.length >= maxResults) break;
  }
  return items;
}

export function parseGeminiGroundingBody(body: string, maxResults: number): WebSearchResultItem[] {
  const parsed = JSON.parse(body) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: unknown }> };
      groundingMetadata?: {
        groundingChunks?: Array<{ web?: { uri?: unknown; title?: unknown } }>;
        groundingSupports?: Array<{
          segment?: { text?: unknown };
          groundingChunkIndices?: unknown;
        }>;
      };
    }>;
  };
  const candidate = parsed.candidates?.[0];
  if (!candidate) return [];
  const chunks = candidate.groundingMetadata?.groundingChunks ?? [];
  const supports = candidate.groundingMetadata?.groundingSupports ?? [];
  const snippetsByChunk = new Map<number, string[]>();
  for (const support of supports) {
    const text = typeof support.segment?.text === "string" ? support.segment.text.trim() : "";
    if (!text || !Array.isArray(support.groundingChunkIndices)) continue;
    for (const idx of support.groundingChunkIndices) {
      if (typeof idx !== "number") continue;
      const list = snippetsByChunk.get(idx) ?? [];
      list.push(text);
      snippetsByChunk.set(idx, list);
    }
  }
  const items: WebSearchResultItem[] = [];
  chunks.forEach((chunk, index) => {
    const snippet = snippetsByChunk.get(index)?.join(" ");
    const item = toResultItem({
      url: chunk.web?.uri,
      title: chunk.web?.title,
      snippet,
    });
    if (item) items.push(item);
  });
  const answerText = (candidate.content?.parts ?? [])
    .flatMap((part) =>
      typeof part.text === "string" && part.text.trim() ? [part.text.trim()] : [],
    )
    .join("\n\n");
  if (items.length === 0 && answerText) {
    items.push(...extractInlineMarkdownLinks(answerText));
  }
  const summary = cleanSnippet(answerText, 900);
  if (summary && items.length > 0 && !items[0]!.snippet) {
    items[0] = { ...items[0]!, snippet: summary };
  }
  return items.slice(0, maxResults);
}

async function resolveNativeKey(
  ctx: WebSearchAdapterContext,
  providerId: WebSearchProviderId,
  envKeys: readonly string[],
): Promise<{ readonly token?: string; readonly authSource: "credential" | "env" | "none" }> {
  const cred = await readStoredCredential(ctx.credentials, providerId, ctx.signal);
  const fromStore = extractApiKey(cred) ?? extractBearerToken(cred);
  if (fromStore) return { token: fromStore, authSource: "credential" };
  for (const name of envKeys) {
    const envVal = ctx.env[name]?.trim();
    if (envVal) return { token: envVal, authSource: "env" };
  }
  return { authSource: "none" };
}

export const codexNativeAdapter: WebSearchAdapter = {
  id: "openai-codex",
  name: "Codex",
  category: "native",
  requiresKey: true,
  defaultModel: DEFAULT_WEB_SEARCH_MODELS["openai-codex"],
  async availability(ctx) {
    const cred = await readStoredCredential(ctx.credentials, "openai-codex", ctx.signal);
    const token = extractBearerToken(cred);
    if (!token || !extractCodexAccountId(token)) {
      return { available: false, authSource: "none" };
    }
    return { available: true, authSource: "credential" };
  },
  async search(input, ctx) {
    try {
      const cred = await readStoredCredential(ctx.credentials, "openai-codex", ctx.signal);
      const token = extractBearerToken(cred);
      const accountId = token ? extractCodexAccountId(token) : undefined;
      if (!token || !accountId) {
        throw new WebSearchProviderError({
          providerId: "openai-codex",
          kind: "unconfigured",
          message: "Codex subscription is not signed in",
        });
      }
      const model = resolveNativeModel("openai-codex", ctx);
      const { response } = await fetchWithSafeRedirects(
        CODEX_RESPONSES_ENDPOINT,
        {
          method: "POST",
          headers: {
            Accept: "text/event-stream",
            "Content-Type": "application/json",
            "OpenAI-Beta": "responses=experimental",
            originator: "pi",
            Authorization: `Bearer ${token}`,
            "chatgpt-account-id": accountId,
            "User-Agent": ctx.userAgent,
          },
          body: JSON.stringify({
            model,
            store: false,
            stream: true,
            reasoning: { effort: "low" },
            instructions: NATIVE_SEARCH_INSTRUCTIONS,
            tools: [{ type: "web_search" }],
            input: [{ role: "user", content: buildNativePrompt(input) }],
          }),
        },
        { fetchImpl: ctx.fetchImpl, signal: ctx.signal, timeoutMs: ctx.timeoutMs },
      );
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw httpStatusToProviderError("openai-codex", "Codex", response, ctx.now());
      }
      const body = await readBoundedText(response, NATIVE_SSE_MAX_BYTES, "Codex web search");
      return parseResponsesSearchBody(body, input.maxResults);
    } catch (error) {
      throw wrapProviderThrownError("openai-codex", "Codex", error, ctx.signal);
    }
  },
};

export const deepseekNativeAdapter: WebSearchAdapter = {
  id: "deepseek",
  name: "DeepSeek",
  category: "native",
  requiresKey: true,
  async availability(ctx) {
    const resolved = await resolveNativeKey(ctx, "deepseek", ["DEEPSEEK_API_KEY"]);
    return { available: Boolean(resolved.token), authSource: resolved.authSource };
  },
  async search(input, ctx) {
    try {
      const { token } = await resolveNativeKey(ctx, "deepseek", ["DEEPSEEK_API_KEY"]);
      if (!token) {
        throw new WebSearchProviderError({
          providerId: "deepseek",
          kind: "unconfigured",
          message: "DeepSeek API key is not configured",
        });
      }
      const effectiveQuery = applyDomainOperators(
        input.query,
        input.includeDomains,
        input.excludeDomains,
      );
      const { response } = await fetchWithSafeRedirects(
        DEEPSEEK_SEARCH_ENDPOINT,
        {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            "User-Agent": ctx.userAgent,
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            type: "text",
            query: effectiveQuery,
          }),
        },
        { fetchImpl: ctx.fetchImpl, signal: ctx.signal, timeoutMs: ctx.timeoutMs },
      );
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw httpStatusToProviderError("deepseek", "DeepSeek", response, ctx.now());
      }
      const body = await readBoundedText(
        response,
        MAX_SEARCH_RESPONSE_BYTES,
        "DeepSeek web search",
      );
      return parseDeepSeekSearchBody(body, input.maxResults);
    } catch (error) {
      throw wrapProviderThrownError("deepseek", "DeepSeek", error, ctx.signal);
    }
  },
};

export const geminiNativeAdapter: WebSearchAdapter = {
  id: "google",
  name: "Google Gemini",
  category: "native",
  requiresKey: true,
  defaultModel: DEFAULT_WEB_SEARCH_MODELS.google,
  async availability(ctx) {
    const resolved = await resolveNativeKey(ctx, "google", ["GEMINI_API_KEY", "GOOGLE_API_KEY"]);
    return { available: Boolean(resolved.token), authSource: resolved.authSource };
  },
  async search(input, ctx) {
    try {
      const { token } = await resolveNativeKey(ctx, "google", ["GEMINI_API_KEY", "GOOGLE_API_KEY"]);
      if (!token) {
        throw new WebSearchProviderError({
          providerId: "google",
          kind: "unconfigured",
          message: "Google Gemini API key is not configured",
        });
      }
      const model = resolveNativeModel("google", ctx);
      const { response } = await fetchWithSafeRedirects(
        `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`,
        {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            "User-Agent": ctx.userAgent,
            "x-goog-api-key": token,
          },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: buildNativePrompt(input) }] }],
            tools: [{ googleSearch: {} }],
          }),
        },
        { fetchImpl: ctx.fetchImpl, signal: ctx.signal, timeoutMs: ctx.timeoutMs },
      );
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw httpStatusToProviderError("google", "Google Gemini", response, ctx.now());
      }
      const body = await readBoundedText(
        response,
        MAX_SEARCH_RESPONSE_BYTES,
        "Google Gemini search",
      );
      return parseGeminiGroundingBody(body, input.maxResults);
    } catch (error) {
      throw wrapProviderThrownError("google", "Google Gemini", error, ctx.signal);
    }
  },
};

export const openaiNativeAdapter: WebSearchAdapter = {
  id: "openai",
  name: "OpenAI",
  category: "native",
  requiresKey: true,
  defaultModel: DEFAULT_WEB_SEARCH_MODELS.openai,
  async availability(ctx) {
    const resolved = await resolveNativeKey(ctx, "openai", ["OPENAI_API_KEY"]);
    return { available: Boolean(resolved.token), authSource: resolved.authSource };
  },
  async search(input, ctx) {
    try {
      const { token } = await resolveNativeKey(ctx, "openai", ["OPENAI_API_KEY"]);
      if (!token) {
        throw new WebSearchProviderError({
          providerId: "openai",
          kind: "unconfigured",
          message: "OpenAI API key is not configured",
        });
      }
      const model = resolveNativeModel("openai", ctx);
      const { response } = await fetchWithSafeRedirects(
        OPENAI_RESPONSES_ENDPOINT,
        {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            "User-Agent": ctx.userAgent,
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            model,
            instructions: NATIVE_SEARCH_INSTRUCTIONS,
            tools: [{ type: "web_search" }],
            input: buildNativePrompt(input),
          }),
        },
        { fetchImpl: ctx.fetchImpl, signal: ctx.signal, timeoutMs: ctx.timeoutMs },
      );
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw httpStatusToProviderError("openai", "OpenAI", response, ctx.now());
      }
      const body = await readBoundedText(response, MAX_SEARCH_RESPONSE_BYTES, "OpenAI web search");
      return parseResponsesSearchBody(body, input.maxResults);
    } catch (error) {
      throw wrapProviderThrownError("openai", "OpenAI", error, ctx.signal);
    }
  },
};

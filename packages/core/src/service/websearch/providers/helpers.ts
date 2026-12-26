import type {
  WebSearchProviderId,
  WebSearchRecency,
  WebSearchResultItem,
} from "../../../shared/web-search.ts";
import {
  BoundedResponseError,
  McpToolError,
  isAbortError,
  parseRetryAfterMs,
  sanitizeResultUrl,
} from "../http.ts";
import { WebSearchProviderError } from "./types.ts";

function stripControlChars(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (
      (code >= 0x00 && code <= 0x08) ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0x7f
    ) {
      continue;
    }
    out += value[i];
  }
  return out;
}

export function cleanSnippet(raw: unknown, maxChars = 1000): string | undefined {
  if (typeof raw !== "string") return undefined;
  const cleaned = stripControlChars(raw)
    .replace(/\r\n/gu, "\n")
    .replace(/[ \t]+/gu, " ")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
  if (!cleaned) return undefined;
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars - 1).trimEnd()}…` : cleaned;
}

export function normalizePublishedAt(raw: unknown): string | undefined {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const ms = raw < 1e12 ? raw * 1000 : raw;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString().slice(0, 10);
  }
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || /^n\/a$/iu.test(trimmed)) return undefined;
  const isoDatePrefix = trimmed.match(/^(\d{4}-\d{2}-\d{2})(?:$|[T\s])/u)?.[1];
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return undefined;
  return isoDatePrefix ?? new Date(parsed).toISOString().slice(0, 10);
}

export function recencyStartDateIso(
  recency: WebSearchRecency | undefined,
  nowMs: number,
): string | undefined {
  if (!recency) return undefined;
  const days = recency === "day" ? 1 : recency === "week" ? 7 : recency === "month" ? 30 : 365;
  return new Date(nowMs - days * 86_400_000).toISOString();
}

export function toResultItem(candidate: {
  readonly url: unknown;
  readonly title?: unknown;
  readonly snippet?: unknown;
  readonly publishedAt?: unknown;
}): WebSearchResultItem | undefined {
  const safe = sanitizeResultUrl(candidate.url);
  if (!safe) return undefined;
  const rawTitle =
    typeof candidate.title === "string" &&
    candidate.title.trim() &&
    !/^n\/a$/iu.test(candidate.title.trim())
      ? candidate.title.replace(/\s+/gu, " ").trim().slice(0, 240)
      : safe.domain;
  const snippet = cleanSnippet(candidate.snippet);
  const publishedAt = normalizePublishedAt(candidate.publishedAt);
  return {
    url: safe.url,
    title: rawTitle,
    domain: safe.domain,
    ...(snippet ? { snippet } : {}),
    ...(publishedAt ? { publishedAt } : {}),
  };
}

export function httpStatusToProviderError(
  providerId: WebSearchProviderId,
  providerName: string,
  response: Response,
  nowMs: number,
): WebSearchProviderError {
  const status = response.status;
  if (status === 401 || status === 403) {
    return new WebSearchProviderError({
      providerId,
      kind: "auth",
      status,
      message: `${providerName} authentication failed (HTTP ${status})`,
    });
  }
  if (status === 429) {
    return new WebSearchProviderError({
      providerId,
      kind: "rate_limit",
      status,
      retryAfterMs: parseRetryAfterMs(response.headers.get("retry-after"), nowMs),
      message: `${providerName} rate limited (HTTP 429)`,
    });
  }
  if (status === 402 || status === 432) {
    return new WebSearchProviderError({
      providerId,
      kind: "quota",
      status,
      message: `${providerName} quota exhausted (HTTP ${status})`,
    });
  }
  return new WebSearchProviderError({
    providerId,
    kind: "upstream",
    status,
    message: `${providerName} request failed (HTTP ${status})`,
  });
}

export function wrapProviderThrownError(
  providerId: WebSearchProviderId,
  providerName: string,
  error: unknown,
  callerSignal?: AbortSignal,
): WebSearchProviderError {
  if (error instanceof WebSearchProviderError) return error;
  if (callerSignal?.aborted) {
    return new WebSearchProviderError({
      providerId,
      kind: "aborted",
      message: "Web search cancelled",
      cause: error,
    });
  }
  if (isAbortError(error)) {
    return new WebSearchProviderError({
      providerId,
      kind: "timeout",
      message: `${providerName} request timed out`,
      cause: error,
    });
  }
  if (error instanceof McpToolError) {
    return new WebSearchProviderError({
      providerId,
      kind: "quota",
      message: `${providerName} search error: ${error.message}`,
      cause: error,
    });
  }
  if (error instanceof BoundedResponseError) {
    return new WebSearchProviderError({
      providerId,
      kind: "upstream",
      message: error.message,
      cause: error,
    });
  }
  return new WebSearchProviderError({
    providerId,
    kind: "upstream",
    message: `${providerName} request failed`,
    cause: error,
  });
}

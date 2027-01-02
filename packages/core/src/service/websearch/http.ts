export const MAX_SEARCH_RESPONSE_BYTES = 256 * 1024;
export const MAX_FETCH_RESPONSE_BYTES = 2 * 1024 * 1024;
export const DEFAULT_SEARCH_TIMEOUT_MS = 20_000;
export const DEFAULT_FETCH_TIMEOUT_MS = 25_000;
export const MAX_FETCH_TIMEOUT_MS = 120_000;
export const MAX_REDIRECTS = 10;
export const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 60_000;
export const MAX_COOLDOWN_MS = 15 * 60_000;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const TRACKING_QUERY_PARAMS = new Set([
  "fbclid",
  "gclid",
  "dclid",
  "gbraid",
  "wbraid",
  "msclkid",
  "mc_cid",
  "mc_eid",
  "ref_src",
  "igsh",
]);

export type FetchImpl = (input: string | URL, init?: RequestInit) => Promise<Response>;

export class BoundedResponseError extends Error {
  readonly code = "RESPONSE_TOO_LARGE";
  constructor(label: string, maxBytes: number) {
    super(`${label} response exceeded ${maxBytes} bytes`);
    this.name = "BoundedResponseError";
  }
}

export class McpToolError extends Error {
  readonly code = "MCP_TOOL_ERROR";
  constructor(message: string) {
    super(message);
    this.name = "McpToolError";
  }
}

const MAX_TIMER_MS = 2_147_483_647;

export function combineAbortSignals(
  signal: AbortSignal | undefined,
  timeoutMs: number,
): AbortSignal {
  const safeTimeoutMs =
    typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0
      ? Math.min(MAX_TIMER_MS, Math.max(1, Math.floor(timeoutMs)))
      : DEFAULT_FETCH_TIMEOUT_MS;
  const timeout = AbortSignal.timeout(safeTimeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = "name" in error ? String((error as { name?: unknown }).name) : "";
  return name === "AbortError" || name === "TimeoutError";
}

/** Validate a derived Retry-After cooldown so malformed/oversized headers cannot produce Infinity or stuck deadlines. */
export function parseRetryAfterMs(
  headerValue: string | null | undefined,
  nowMs: number,
  fallbackMs = DEFAULT_RATE_LIMIT_COOLDOWN_MS,
): number {
  const trimmed = headerValue?.trim();
  if (!trimmed) return fallbackMs;
  if (/^\d+(?:\.\d+)?$/u.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds) || seconds < 0) return fallbackMs;
    const ms = seconds * 1000;
    if (!Number.isFinite(ms) || !Number.isFinite(nowMs + ms)) return MAX_COOLDOWN_MS;
    return Math.min(MAX_COOLDOWN_MS, Math.max(1_000, Math.round(ms)));
  }
  const timestamp = Date.parse(trimmed);
  if (!Number.isFinite(timestamp)) return fallbackMs;
  const delta = timestamp - nowMs;
  if (!Number.isFinite(delta)) return fallbackMs;
  return Math.min(MAX_COOLDOWN_MS, Math.max(1_000, Math.round(delta)));
}

/** Validate an outbound http(s) URL, rejecting unsupported schemes and embedded credentials. */
export function validateHttpUrl(raw: string): URL {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("URL must not be empty");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid URL format");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported URL protocol: ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error("URLs with embedded credentials are not allowed");
  }
  parsed.hash = "";
  return parsed;
}

/** Validate and normalize a search result URL; drops non-http(s) and credentialed URLs. */
export function sanitizeResultUrl(raw: unknown): { url: string; domain: string } | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
  if (parsed.username || parsed.password || !parsed.hostname) return undefined;
  return {
    url: parsed.href,
    domain: parsed.hostname.replace(/^www\./iu, "").toLowerCase(),
  };
}

/** Canonical deduplication key for search results (strips tracking query params, fragments, and trailing slashes). */
export function canonicalizeResultUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    const kept = new URLSearchParams();
    const entries = [...parsed.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b));
    for (const [key, value] of entries) {
      const lower = key.toLowerCase();
      if (lower.startsWith("utm_") || TRACKING_QUERY_PARAMS.has(lower)) continue;
      kept.append(key, value);
    }
    const host = parsed.hostname.replace(/^www\./iu, "").toLowerCase();
    const pathname = parsed.pathname.replace(/\/+$/u, "") || "/";
    const query = kept.toString();
    return `${host}${pathname}${query ? `?${query}` : ""}`;
  } catch {
    return raw.trim().toLowerCase();
  }
}

export function normalizeDomainFilters(domains?: readonly string[]): string[] {
  if (!domains?.length) return [];
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of domains) {
    const cleaned = raw
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//u, "")
      .replace(/^www\./u, "")
      .split(/[/?#\s:]/u)[0]
      ?.replace(/^\.+|\.+$/gu, "");
    if (
      !cleaned ||
      !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}$/u.test(
        cleaned,
      )
    )
      continue;
    if (seen.has(cleaned)) continue;
    seen.add(cleaned);
    normalized.push(cleaned);
    if (normalized.length >= 10) break;
  }
  return normalized;
}

export function applyDomainOperators(
  query: string,
  includeDomains: readonly string[],
  excludeDomains: readonly string[],
): string {
  const parts = [query.trim()];
  if (includeDomains.length === 1) {
    parts.push(`site:${includeDomains[0]}`);
  } else if (includeDomains.length > 1) {
    parts.push(`(${includeDomains.map((domain) => `site:${domain}`).join(" OR ")})`);
  }
  for (const domain of excludeDomains) {
    parts.push(`-site:${domain}`);
  }
  return parts.filter(Boolean).join(" ");
}

/** Stream a Response body up to `maxBytes`, aborting reading immediately if the cap is exceeded. */
export async function readBoundedBytes(
  response: Response,
  maxBytes: number,
  label: string,
): Promise<Uint8Array> {
  const limit =
    typeof maxBytes === "number" && Number.isFinite(maxBytes)
      ? Math.max(0, Math.floor(maxBytes))
      : MAX_FETCH_RESPONSE_BYTES;
  const headerLength = response.headers.get("content-length")?.trim();
  if (headerLength && /^\d+$/u.test(headerLength)) {
    const declared = Number(headerLength);
    if (declared > limit) {
      await response.body?.cancel().catch(() => {});
      throw new BoundedResponseError(label, limit);
    }
  }
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > limit) throw new BoundedResponseError(label, limit);
    return bytes;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let completed = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        completed = true;
        break;
      }
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > limit) {
        chunks.length = 0;
        throw new BoundedResponseError(label, limit);
      }
      chunks.push(value);
    }
  } finally {
    if (!completed) {
      await reader.cancel().catch(() => {});
    }
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export async function readBoundedText(
  response: Response,
  maxBytes: number,
  label: string,
): Promise<string> {
  const bytes = await readBoundedBytes(response, maxBytes, label);
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

function buildRedirectRequest(init: RequestInit, status: number, from: URL, to: URL): RequestInit {
  const method = (init.method ?? "GET").toUpperCase();
  const switchToGet =
    status === 303 ? method !== "HEAD" : (status === 301 || status === 302) && method === "POST";
  const headers = new Headers(init.headers);
  if (switchToGet) {
    for (const name of [
      "content-type",
      "content-length",
      "content-encoding",
      "content-language",
      "content-location",
    ]) {
      headers.delete(name);
    }
  }
  if (from.origin !== to.origin) {
    for (const name of [
      "authorization",
      "cookie",
      "proxy-authorization",
      "api-key",
      "x-api-key",
      "x-auth-token",
      "x-goog-api-key",
      "x-subscription-token",
      "chatgpt-account-id",
    ]) {
      headers.delete(name);
    }
  }
  return {
    ...init,
    method: switchToGet ? "GET" : init.method,
    headers,
    body: switchToGet ? undefined : init.body,
  };
}

/** Fetch an http(s) URL with manual, validated redirects and optional Cloudflare challenge retry. */
export async function fetchWithSafeRedirects(
  rawUrl: string,
  init: RequestInit,
  options: {
    readonly fetchImpl?: FetchImpl;
    readonly signal?: AbortSignal;
    readonly timeoutMs: number;
    readonly maxRedirects?: number;
    readonly cloudflareFallbackUserAgent?: string;
  },
): Promise<{ readonly response: Response; readonly finalUrl: string }> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const maxRedirects =
    typeof options.maxRedirects === "number" && Number.isFinite(options.maxRedirects)
      ? Math.max(0, Math.floor(options.maxRedirects))
      : MAX_REDIRECTS;
  const signal = combineAbortSignals(options.signal, options.timeoutMs);

  const runOnce = async (startUrl: URL, startInit: RequestInit) => {
    let currentUrl = startUrl;
    let currentInit = startInit;
    for (let redirects = 0; ; redirects++) {
      const response = await fetchImpl(currentUrl.href, {
        ...currentInit,
        redirect: "manual",
        signal,
      });
      const location = response.headers.get("location");
      if (!REDIRECT_STATUSES.has(response.status) || !location) {
        return { response, finalUrl: currentUrl.href };
      }
      await response.body?.cancel().catch(() => {});
      if (redirects >= maxRedirects) {
        throw new Error(`Too many redirects (more than ${maxRedirects})`);
      }
      let nextUrl: URL;
      try {
        nextUrl = new URL(location, currentUrl);
      } catch {
        throw new Error("Invalid redirect URL");
      }
      if (nextUrl.protocol !== "http:" && nextUrl.protocol !== "https:") {
        throw new Error(`Refused redirect to unsupported protocol: ${nextUrl.protocol}`);
      }
      if (nextUrl.username || nextUrl.password) {
        throw new Error("Refused redirect with embedded credentials");
      }
      nextUrl.hash = "";
      currentInit = buildRedirectRequest(currentInit, response.status, currentUrl, nextUrl);
      currentUrl = nextUrl;
    }
  };

  const parsedStart = validateHttpUrl(rawUrl);
  const first = await runOnce(parsedStart, init);
  if (
    options.cloudflareFallbackUserAgent &&
    first.response.status === 403 &&
    first.response.headers.get("cf-mitigated") === "challenge"
  ) {
    await first.response.body?.cancel().catch(() => {});
    const retryHeaders = new Headers(init.headers);
    retryHeaders.set("User-Agent", options.cloudflareFallbackUserAgent);
    return runOnce(parsedStart, { ...init, headers: retryHeaders });
  }
  return first;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function extractJsonRpcPayload(
  payload: string,
): { readonly result: unknown } | { readonly error: Error } | undefined {
  const trimmed = payload.trim();
  if (!trimmed.startsWith("{")) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed) || !("id" in parsed) || "method" in parsed) return undefined;
  if (isRecord(parsed.error)) {
    const message =
      typeof parsed.error.message === "string" && parsed.error.message.trim()
        ? parsed.error.message.trim()
        : "MCP request failed";
    return { error: new Error(message) };
  }
  if (!("result" in parsed)) return undefined;
  return { result: parsed.result };
}

/**
 * Parse a JSON-RPC MCP tool response delivered either as raw JSON or as an SSE stream.
 * Ignores server notifications/requests without matching id and throws McpToolError when `isError` is true.
 */
export function parseMcpToolResult(body: string, toolName: string): unknown {
  let extracted = extractJsonRpcPayload(body);
  if (!extracted) {
    const normalized = body.replace(/\r\n|\r/gu, "\n");
    const events = normalized.split("\n\n");
    for (const block of events) {
      if (!block.trim()) continue;
      const dataLines: string[] = [];
      for (const line of block.split("\n")) {
        if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
      if (dataLines.length === 0) continue;
      extracted = extractJsonRpcPayload(dataLines.join("\n"));
      if (extracted) break;
    }
  }
  if (!extracted) return undefined;
  if ("error" in extracted) throw extracted.error;
  const result = extracted.result;
  if (isRecord(result) && result.isError === true) {
    const content = Array.isArray(result.content)
      ? result.content
          .flatMap((item) =>
            isRecord(item) && typeof item.text === "string" && item.text.trim()
              ? [item.text.trim()]
              : [],
          )
          .join("\n")
      : "";
    throw new McpToolError(content || `${toolName} returned an error`);
  }
  return result;
}

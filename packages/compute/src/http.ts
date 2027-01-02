import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { ComputeError } from "./types.ts";

export const MAX_HTTP_RESPONSE_BYTES = 16 * 1024 * 1024;
const DEFAULT_HTTP_TIMEOUT_MS = 20_000;
const MAX_TIMER_MS = 2_147_483_647;

function normalizeTimeoutMs(value: number | undefined, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(MAX_TIMER_MS, Math.max(1, Math.floor(value)));
}

function sliceUtf16Safe(value: string, maxUnits: number): string {
  if (value.length <= maxUnits) return value;
  let end = maxUnits;
  if (
    end > 0 &&
    end < value.length &&
    value.charCodeAt(end - 1) >= 0xd800 &&
    value.charCodeAt(end - 1) <= 0xdbff &&
    value.charCodeAt(end) >= 0xdc00 &&
    value.charCodeAt(end) <= 0xdfff
  ) {
    end -= 1;
  }
  return value.slice(0, end);
}

export interface HttpJsonRequest {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  url: string;
  headers?: Readonly<Record<string, string>>;
  body?: unknown;
  timeoutMs?: number;
  maxResponseBytes?: number;
  signal?: AbortSignal;
}

export interface HttpJsonResponse {
  status: number;
  text: string;
}

export type HttpTransport = (request: HttpJsonRequest) => Promise<HttpJsonResponse>;

/** Normalize and validate an API base URL (only http/https origins are accepted). */
export function normalizeApiBaseUrl(raw: string | undefined, fallback: string): string {
  const candidate = (raw?.trim() || fallback).replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new ComputeError("InvalidInput", `Invalid API base URL: ${candidate}`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new ComputeError(
      "InvalidInput",
      `Unsupported API base URL protocol (${parsed.protocol}); expected http: or https:.`,
    );
  }
  if (parsed.username || parsed.password) {
    throw new ComputeError("InvalidInput", "API base URL must not contain embedded credentials.");
  }
  if (parsed.search || parsed.hash) {
    throw new ComputeError("InvalidInput", "API base URL must not contain query or fragment.");
  }
  return candidate;
}

function mergeRequestHeaders(
  ...sources: ReadonlyArray<Readonly<Record<string, string>> | undefined>
): Record<string, string> {
  const merged = new Map<string, readonly [string, string]>();
  for (const source of sources) {
    if (!source) continue;
    for (const [name, value] of Object.entries(source)) {
      merged.set(name.toLowerCase(), [name, value]);
    }
  }
  return Object.fromEntries(merged.values());
}

/**
 * Default transport backed by `node:http` / `node:https`.
 * Unlike WHATWG `fetch()`, this also supports JSON request bodies on GET (required by AutoDL Pro API).
 */
export const nodeHttpTransport: HttpTransport = (req) =>
  new Promise((resolve, reject) => {
    let url: URL;
    try {
      url = new URL(req.url);
    } catch {
      reject(new ComputeError("InvalidInput", `Invalid request URL: ${req.url}`));
      return;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      reject(
        new ComputeError(
          "InvalidInput",
          `Unsupported request URL protocol (${url.protocol}); expected http: or https:.`,
        ),
      );
      return;
    }
    if (url.username || url.password) {
      reject(
        new ComputeError("InvalidInput", "Request URL must not contain embedded credentials."),
      );
      return;
    }

    if (req.signal?.aborted) {
      reject(new ComputeError("Timeout", `Request aborted: ${req.method} ${url.pathname}`));
      return;
    }

    const hasBody = req.body !== undefined;
    let payload: Buffer | undefined;
    if (hasBody) {
      try {
        const serialized = JSON.stringify(req.body);
        if (serialized !== undefined) {
          payload = Buffer.from(serialized, "utf8");
        }
      } catch {
        reject(new ComputeError("InvalidInput", "Request body is not JSON-serializable."));
        return;
      }
    }
    const headers = mergeRequestHeaders(
      { Accept: "application/json" },
      req.headers,
      payload
        ? {
            "Content-Type": "application/json",
            "Content-Length": String(payload.length),
          }
        : undefined,
    );

    const transport = url.protocol === "https:" ? httpsRequest : httpRequest;
    const timeoutMs = normalizeTimeoutMs(req.timeoutMs, DEFAULT_HTTP_TIMEOUT_MS);
    const maxBytes =
      req.maxResponseBytes !== undefined &&
      Number.isSafeInteger(req.maxResponseBytes) &&
      req.maxResponseBytes > 0
        ? req.maxResponseBytes
        : MAX_HTTP_RESPONSE_BYTES;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      if (onAbort) {
        req.signal?.removeEventListener("abort", onAbort);
        onAbort = undefined;
      }
      fn();
    };

    let clientReq: ReturnType<typeof httpRequest>;
    try {
      clientReq = transport(
        url,
        {
          method: req.method,
          headers,
        },
        (res) => {
          const declared = Number.parseInt(String(res.headers["content-length"] ?? ""), 10);
          if (Number.isSafeInteger(declared) && declared > maxBytes) {
            res.destroy();
            clientReq.destroy();
            finish(() =>
              reject(
                new ComputeError(
                  "CommandFailed",
                  `HTTP response exceeded maximum allowed size (${maxBytes} bytes).`,
                ),
              ),
            );
            return;
          }
          const chunks: Buffer[] = [];
          let totalBytes = 0;
          res.on("data", (chunk: Buffer) => {
            totalBytes += chunk.length;
            if (totalBytes > maxBytes) {
              chunks.length = 0;
              res.destroy();
              clientReq.destroy();
              finish(() =>
                reject(
                  new ComputeError(
                    "CommandFailed",
                    `HTTP response exceeded maximum allowed size (${maxBytes} bytes).`,
                  ),
                ),
              );
              return;
            }
            chunks.push(chunk);
          });
          res.on("end", () => {
            const text = Buffer.concat(chunks, totalBytes).toString("utf8");
            chunks.length = 0;
            finish(() => resolve({ status: res.statusCode ?? 0, text }));
          });
          res.on("close", () => {
            chunks.length = 0;
            if (!settled && !res.complete) {
              finish(() =>
                reject(new ComputeError("CommandFailed", "HTTP response ended prematurely.")),
              );
            }
          });
          res.on("error", (error) => {
            chunks.length = 0;
            finish(() =>
              reject(new ComputeError("CommandFailed", `HTTP response failed: ${error.message}`)),
            );
          });
        },
      );
    } catch (error) {
      finish(() =>
        reject(
          new ComputeError(
            "InvalidInput",
            `Invalid HTTP request: ${error instanceof Error ? error.message : String(error)}`,
          ),
        ),
      );
      return;
    }

    onAbort = () => {
      clientReq.destroy();
      finish(() =>
        reject(new ComputeError("Timeout", `Request aborted: ${req.method} ${url.pathname}`)),
      );
    };
    timer = setTimeout(() => {
      clientReq.destroy();
      finish(() =>
        reject(
          new ComputeError(
            "Timeout",
            `Request timed out after ${timeoutMs}ms: ${req.method} ${url.pathname}`,
          ),
        ),
      );
    }, timeoutMs);
    timer.unref?.();

    if (req.signal?.aborted) {
      onAbort();
      return;
    }
    req.signal?.addEventListener("abort", onAbort, { once: true });

    clientReq.on("error", (error) => {
      finish(() =>
        reject(
          new ComputeError("CommandFailed", `Network error calling ${url.host}: ${error.message}`),
        ),
      );
    });

    try {
      if (payload) clientReq.write(payload);
      clientReq.end();
    } catch (error) {
      clientReq.destroy();
      finish(() =>
        reject(
          new ComputeError(
            "InvalidInput",
            `Failed to send HTTP request: ${error instanceof Error ? error.message : String(error)}`,
          ),
        ),
      );
    }
  });

function snippet(text: string): string {
  return sliceUtf16Safe(text.trim().replace(/\s+/g, " "), 400);
}

/** Execute a JSON request and fail with a sanitized diagnostic on HTTP or parse errors. */
export async function requestJson<T>(
  transport: HttpTransport,
  req: HttpJsonRequest,
  label: string,
): Promise<T> {
  const response = await transport(req);
  if (response.status === 204) {
    return undefined as T;
  }
  if (response.status < 200 || response.status >= 300) {
    let detail = snippet(response.text);
    try {
      const rawParsed: unknown = JSON.parse(response.text);
      if (rawParsed && typeof rawParsed === "object" && !Array.isArray(rawParsed)) {
        const parsed = rawParsed as Record<string, unknown>;
        const extracted =
          (typeof parsed.msg === "string" && parsed.msg) ||
          (typeof parsed.message === "string" && parsed.message) ||
          (typeof parsed.error === "string" && parsed.error) ||
          (parsed.error &&
          typeof parsed.error === "object" &&
          typeof (parsed.error as Record<string, unknown>).message === "string"
            ? String((parsed.error as Record<string, unknown>).message)
            : "");
        if (extracted) detail = extracted;
      }
    } catch {
      // Keep plain-text snippet.
    }
    throw new ComputeError(
      "CommandFailed",
      `${label} returned HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
      detail || undefined,
    );
  }
  if (!response.text.trim()) {
    return undefined as T;
  }
  try {
    return JSON.parse(response.text) as T;
  } catch (error) {
    throw new ComputeError(
      "CommandFailed",
      `${label} returned invalid JSON.`,
      error instanceof Error ? error.message : snippet(response.text),
    );
  }
}

/** Build a safe direct SSH port-forwarding argv list without shell interpolation. */
export function buildDirectSshTunnelArgs(options: {
  host: string;
  port: number;
  username?: string;
  localPort: number;
  remotePort: number;
}): string[] {
  const host = options.host.trim();
  const rawUsername = options.username?.trim();
  const username = rawUsername === undefined || rawUsername === "" ? "root" : rawUsername;
  if (!host || host.startsWith("-") || !/^[A-Za-z0-9.:_-]+$/.test(host)) {
    throw new ComputeError("TunnelFailed", `Invalid SSH host: ${JSON.stringify(options.host)}`);
  }
  if (!/^[A-Za-z0-9._][A-Za-z0-9._-]*$/.test(username)) {
    throw new ComputeError(
      "TunnelFailed",
      `Invalid SSH username: ${JSON.stringify(options.username)}`,
    );
  }
  if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) {
    throw new ComputeError("TunnelFailed", `Invalid SSH port: ${options.port}`);
  }
  if (!Number.isInteger(options.localPort) || options.localPort < 1 || options.localPort > 65535) {
    throw new ComputeError("TunnelFailed", `Invalid SSH localPort: ${options.localPort}`);
  }
  if (
    !Number.isInteger(options.remotePort) ||
    options.remotePort < 1 ||
    options.remotePort > 65535
  ) {
    throw new ComputeError("TunnelFailed", `Invalid SSH remotePort: ${options.remotePort}`);
  }
  return [
    "-N",
    "-T",
    "-p",
    String(options.port),
    "-o",
    "BatchMode=yes",
    "-o",
    "ExitOnForwardFailure=yes",
    "-o",
    "ServerAliveInterval=30",
    "-o",
    "ServerAliveCountMax=3",
    "-o",
    "StrictHostKeyChecking=no",
    "-o",
    "UserKnownHostsFile=/dev/null",
    "-L",
    `127.0.0.1:${options.localPort}:127.0.0.1:${options.remotePort}`,
    "--",
    `${username}@${host}`,
  ];
}

export function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function round2(value: number): number {
  return Number(value.toFixed(2));
}

import type { BrowserRequest, BrowserRoute } from "./protocol.ts";
import { redactUrl } from "./policy.ts";

const REQUEST_LIMIT = 300;
const POST_LIMIT = 20_000;
/** Header values that would let a reader act as the user. */
const SECRET_HEADER = /^(?:proxy-)?authorization$|cookie|token|secret|api-?key|session|csrf|xsrf/i;

type Headers = Record<string, string>;
interface Entry extends BrowserRequest {
  cdpId: string;
  session?: string;
  started: number;
  requestHeaders: Headers;
  responseHeaders?: Headers;
  postData?: string;
  mimeType?: string;
  finished?: boolean;
}

const text = (value: unknown) => (typeof value === "string" ? value : "");
const record = (value: unknown) => (value ?? {}) as Record<string, unknown>;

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

export function redactHeaders(headers: Headers): Headers {
  return Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [
      name,
      SECRET_HEADER.test(name) ? "(hidden)" : value,
    ]),
  );
}

/** `*` matches anything; without one the pattern may appear anywhere in the address. */
export function urlMatches(pattern: string, url: string) {
  if (!pattern.includes("*")) return url.includes(pattern);
  let pi = 0;
  let ui = 0;
  let star = -1;
  let match = 0;
  while (ui < url.length) {
    if (pi < pattern.length && pattern[pi] === "*") {
      while (pi < pattern.length && pattern[pi] === "*") pi++;
      star = pi - 1;
      match = ui;
    } else if (pi < pattern.length && pattern[pi] === url[ui]) {
      pi++;
      ui++;
    } else if (star !== -1) {
      pi = star + 1;
      match++;
      ui = match;
    } else {
      return false;
    }
  }
  while (pi < pattern.length && pattern[pi] === "*") pi++;
  return pi === pattern.length;
}

/** The route that answers a request, the most recently added first. */
export function routeFor(routes: readonly BrowserRoute[], method: string, url: string) {
  return routes.findLast(
    (route) =>
      urlMatches(route.url, url) &&
      // A preflight asks on behalf of the method that follows it.
      (!route.method || method === "OPTIONS" || route.method.toUpperCase() === method),
  );
}

/** The most recent requests of a page, across its documents and frames. */
export class NetworkLog {
  private readonly entries = new Map<string, Entry>();
  private next = 1;

  private key(cdpId: unknown, session?: string) {
    return `${session ?? ""}:${text(cdpId)}`;
  }

  event(method: string, params: Record<string, unknown>, session?: string) {
    const key = this.key(params.requestId, session);
    const entry = this.entries.get(key);
    const time = Number(params.timestamp) * 1000;
    switch (method) {
      case "Network.requestWillBeSent": {
        const request = record(params.request);
        if (entry && params.redirectResponse) {
          this.respond(entry, record(params.redirectResponse));
          this.finish(entry, time);
          // The redirect target reuses the id; the first hop stays listed under its own.
          this.entries.delete(key);
          this.entries.set(`${key}#${entry.id}`, entry);
        }
        this.entries.delete(key);
        this.entries.set(key, {
          id: `r${this.next++}`,
          cdpId: text(params.requestId),
          ...(session ? { session } : {}),
          method: text(request.method),
          url: redactUrl(text(request.url)),
          type: text(params.type).toLowerCase() || "other",
          started: time,
          requestHeaders: (request.headers ?? {}) as Headers,
          ...(request.postData
            ? { postData: sliceUtf16Safe(text(request.postData), POST_LIMIT) }
            : {}),
        });
        while (this.entries.size > REQUEST_LIMIT)
          this.entries.delete(this.entries.keys().next().value!);
        break;
      }
      case "Network.responseReceived":
        if (entry) this.respond(entry, record(params.response));
        break;
      case "Network.loadingFinished":
        if (entry) {
          entry.bytes = Number(params.encodedDataLength) || 0;
          this.finish(entry, time);
        }
        break;
      case "Network.loadingFailed":
        if (entry) {
          entry.error = params.canceled === true ? "canceled" : text(params.errorText);
          this.finish(entry, time);
        }
        break;
      default:
    }
  }

  private respond(entry: Entry, response: Record<string, unknown>) {
    entry.status = Number(response.status);
    entry.mimeType = text(response.mimeType);
    entry.responseHeaders = (response.headers ?? {}) as Headers;
  }

  private finish(entry: Entry, time: number) {
    entry.finished = true;
    if (Number.isFinite(time) && Number.isFinite(entry.started)) {
      entry.durationMs = Math.max(0, Math.round(time - entry.started));
    }
  }

  mocked(networkId: unknown, session?: string) {
    const entry = this.entries.get(this.key(networkId, session));
    if (entry) entry.mocked = true;
  }

  list(filter: { url?: string; type?: string; limit?: number }): {
    total: number;
    requests: BrowserRequest[];
  } {
    const found = [...this.entries.values()].filter(
      (entry) =>
        (!filter.url || urlMatches(filter.url, entry.url)) &&
        (!filter.type || entry.type === filter.type.toLowerCase()),
    );
    const limit =
      filter.limit === undefined ||
      typeof filter.limit !== "number" ||
      !Number.isFinite(filter.limit)
        ? 50
        : Math.trunc(filter.limit);
    const slice = limit <= 0 ? [] : found.slice(-limit);
    return {
      total: found.length,
      requests: slice.map(
        ({ id, method, url, type, status, error, mocked, durationMs, bytes }) => ({
          id,
          method,
          url: url.length > 500 ? `${sliceUtf16Safe(url, 500)}…` : url,
          type,
          ...(status === undefined ? {} : { status }),
          ...(error ? { error } : {}),
          ...(mocked ? { mocked } : {}),
          ...(durationMs === undefined ? {} : { durationMs }),
          ...(bytes === undefined ? {} : { bytes }),
        }),
      ),
    };
  }

  find(id: string) {
    for (const entry of this.entries.values()) if (entry.id === id) return entry;
    return undefined;
  }
}

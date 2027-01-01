import type { CredentialStore, Models } from "@earendil-works/pi-ai";
import type {
  QuotaConnection,
  QuotaWindow,
  SubscriptionQuota,
} from "../../shared/subscription-quota.ts";
import { codexWindows, copilotWindows } from "./adapters.ts";

type ExternalQuotaSource = {
  list: () => readonly QuotaConnection[] | Promise<readonly QuotaConnection[]>;
  isCurrent: (providerId: string, connectionId: string) => boolean;
  query: (providerId: string, signal: AbortSignal) => Promise<readonly QuotaWindow[]>;
};

type Options = {
  models: Models;
  credentials: CredentialStore;
  connections: () => Promise<readonly QuotaConnection[]>;
  isCurrent: (providerId: string, connectionId: string) => boolean;
  externalQuotas?: ExternalQuotaSource;
  fetch?: typeof fetch;
  now?: () => number;
};
type Failure = NonNullable<SubscriptionQuota["error"]>;
class QueryFailure extends Error {
  constructor(
    readonly kind: Failure,
    readonly retryAt?: number,
  ) {
    super(kind);
  }
}
const supported = new Set(["openai-codex", "github-copilot"]);
const MAX_BODY = 1024 * 1024;
const TTL = 60_000;
const MAX_RETRY_AFTER_MS = 24 * 60 * 60 * 1000;
const MAX_EPOCH_MS = 8.64e15;

function parseRetryAfter(header: string | null, currentNow: number): number {
  const trimmed = header?.trim();
  if (!trimmed) return currentNow + TTL;
  let candidate: number;
  if (/^\d+(?:\.\d+)?$/u.test(trimmed)) {
    const seconds = Number(trimmed);
    candidate = Number.isFinite(seconds) && seconds >= 0 ? currentNow + seconds * 1000 : NaN;
  } else {
    candidate = Date.parse(trimmed);
  }
  // Out-of-range or non-finite values fall back to TTL; finite far-future deadlines clamp to 24h.
  if (!Number.isFinite(candidate) || candidate < 0 || candidate > MAX_EPOCH_MS) {
    return currentNow + TTL;
  }
  return Math.min(candidate, Math.min(currentNow + MAX_RETRY_AFTER_MS, MAX_EPOCH_MS));
}

async function json(response: Response): Promise<unknown> {
  if (!response.body) throw new QueryFailure("unavailable");
  const reader = response.body.getReader();
  const bytes = new Uint8Array(MAX_BODY);
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      if (size + part.value.byteLength > MAX_BODY) throw new QueryFailure("unavailable");
      bytes.set(part.value, size);
      size += part.value.byteLength;
    }
  } finally {
    // Uncooperative source cleanup must not hold the failure, flight, or concurrency slot.
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return JSON.parse(new TextDecoder().decode(bytes.subarray(0, size)));
}

export function createSubscriptionQuotaService(options: Options) {
  const fetcher = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const cache = new Map<string, SubscriptionQuota>();
  const flights = new Map<
    string,
    {
      connectionId: string;
      promise: Promise<SubscriptionQuota | null>;
      controller: AbortController;
    }
  >();
  const cooldowns = new Map<string, { connectionId: string; until: number }>();
  let closed = false;
  let active = 0;
  const waiting: Array<() => void> = [];
  async function acquire(signal: AbortSignal) {
    while (active >= 3) {
      await new Promise<void>((resolve, reject) => {
        const wake = () => {
          signal.removeEventListener("abort", abort);
          resolve();
        };
        const abort = () => {
          const index = waiting.indexOf(wake);
          if (index >= 0) waiting.splice(index, 1);
          reject(signal.reason);
        };
        if (signal.aborted) return abort();
        waiting.push(wake);
        signal.addEventListener("abort", abort, { once: true });
      });
    }
    if (signal.aborted) {
      // A waiter aborted after being handed a slot must pass the wakeup to the next queued waiter.
      if (active < 3) waiting.shift()?.();
      signal.throwIfAborted();
    }
    active++;
    return () => {
      active--;
      waiting.shift()?.();
    };
  }
  function isExternal(providerId: string, connectionId: string) {
    return Boolean(!closed && options.externalQuotas?.isCurrent(providerId, connectionId));
  }
  function isCurrentConnection(providerId: string, connectionId: string) {
    return isExternal(providerId, connectionId) || options.isCurrent(providerId, connectionId);
  }
  async function eligible(providerId: string, connectionId: string) {
    if (closed) return false;
    if (isExternal(providerId, connectionId)) return true;
    if (!supported.has(providerId)) return false;
    const provider = options.models.getProviders().find((entry) => entry.id === providerId);
    if (!provider?.auth.oauth) return false;
    const connections = await options.connections();
    if (
      closed ||
      !connections.some((c) => c.providerId === providerId && c.connectionId === connectionId)
    )
      return false;
    const credential = await options.credentials.read(providerId);
    if (credential?.type !== "oauth" || closed) return false;
    if (
      providerId === "github-copilot" &&
      typeof credential.enterpriseUrl === "string" &&
      credential.enterpriseUrl
    )
      return false;
    const current = await options.connections();
    return (
      !closed &&
      options.isCurrent(providerId, connectionId) &&
      current.some((c) => c.providerId === providerId && c.connectionId === connectionId)
    );
  }
  async function list(): Promise<QuotaConnection[]> {
    const connections = await options.connections();
    const oauthResults = await Promise.all(
      connections.map(async (c) => ((await eligible(c.providerId, c.connectionId)) ? c : null)),
    );
    const externalResults = options.externalQuotas ? await options.externalQuotas.list() : [];
    return closed
      ? []
      : [
          ...oauthResults.filter(
            (c): c is QuotaConnection =>
              c !== null && options.isCurrent(c.providerId, c.connectionId),
          ),
          ...externalResults.filter((c) => isExternal(c.providerId, c.connectionId)),
        ];
  }
  async function query(
    providerId: string,
    connectionId: string,
    refresh = false,
  ): Promise<SubscriptionQuota | null> {
    if (
      !(await eligible(providerId, connectionId)) ||
      !isCurrentConnection(providerId, connectionId)
    )
      return null;
    const oldFlight = flights.get(providerId);
    if (oldFlight?.connectionId === connectionId) {
      const result = await oldFlight.promise;
      return result &&
        (await eligible(providerId, connectionId)) &&
        isCurrentConnection(providerId, connectionId)
        ? structuredClone(result)
        : null;
    }
    if (oldFlight) oldFlight.controller.abort();
    const cached = cache.get(providerId);
    const previous = cached?.connectionId === connectionId ? cached : undefined;
    const cooldown = cooldowns.get(providerId);
    if (
      (previous?.retryAt && previous.retryAt > now()) ||
      (previous && cooldown?.connectionId === connectionId && cooldown.until > now()) ||
      (!refresh &&
        previous?.status === "ready" &&
        previous.readAt !== undefined &&
        now() - previous.readAt < TTL)
    )
      return (await eligible(providerId, connectionId)) &&
        isCurrentConnection(providerId, connectionId)
        ? structuredClone(previous)
        : null;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
    const owner = {
      connectionId,
      controller,
      promise: Promise.resolve(null) as Promise<SubscriptionQuota | null>,
    };
    flights.set(providerId, owner);
    const minimumRetryAt = now() + 5000;
    cooldowns.set(providerId, { connectionId, until: minimumRetryAt });
    owner.promise = (async () => {
      let result: SubscriptionQuota;
      try {
        if (isExternal(providerId, connectionId) && options.externalQuotas) {
          const release = await acquire(signal);
          try {
            if (!isExternal(providerId, connectionId) || signal.aborted) return null;
            const windows = [...(await options.externalQuotas.query(providerId, signal))];
            if (!windows.length) throw new QueryFailure("unavailable");
            result = { providerId, connectionId, status: "ready", windows, readAt: now() };
          } finally {
            release();
          }
        } else {
          const credential = await options.credentials.read(providerId, { signal });
          if (
            credential?.type !== "oauth" ||
            !(await eligible(providerId, connectionId)) ||
            !options.isCurrent(providerId, connectionId)
          )
            return null;
          let url: string;
          let headers: Record<string, string>;
          if (providerId === "openai-codex") {
            const auth = await options.models.getAuth(providerId, { signal });
            if (
              !(await eligible(providerId, connectionId)) ||
              !options.isCurrent(providerId, connectionId)
            )
              return null;
            const latest = await options.credentials.read(providerId, { signal });
            if (
              latest?.type !== "oauth" ||
              typeof latest.accountId !== "string" ||
              !latest.accountId ||
              !auth?.auth.apiKey
            )
              throw new QueryFailure("unauthorized");
            url = "https://chatgpt.com/backend-api/wham/usage";
            headers = {
              Authorization: `Bearer ${auth.auth.apiKey}`,
              "ChatGPT-Account-Id": latest.accountId,
              Accept: "application/json",
            };
          } else {
            if (typeof credential.enterpriseUrl === "string" && credential.enterpriseUrl)
              throw new QueryFailure("unavailable");
            if (!credential.refresh) throw new QueryFailure("unauthorized");
            url = "https://api.github.com/copilot_internal/user";
            headers = {
              Authorization: `token ${credential.refresh}`,
              Accept: "application/json",
              "User-Agent": "Eta",
              "Editor-Version": "vscode/1.99.0",
              "Editor-Plugin-Version": "copilot-chat/0.26.7",
              "Copilot-Integration-Id": "vscode-chat",
            };
          }
          if (
            !(await eligible(providerId, connectionId)) ||
            !options.isCurrent(providerId, connectionId) ||
            signal.aborted
          )
            return null;
          const release = await acquire(signal);
          try {
            if (
              !(await eligible(providerId, connectionId)) ||
              !options.isCurrent(providerId, connectionId) ||
              signal.aborted
            )
              return null;
            const response = await fetcher(url, { headers, signal, redirect: "manual" });
            if (!response.ok) {
              void response.body?.cancel().catch(() => {});
              if (response.status === 401 || response.status === 403)
                throw new QueryFailure("unauthorized");
              if (response.status === 429) {
                throw new QueryFailure(
                  "rate-limit",
                  parseRetryAfter(response.headers.get("retry-after"), now()),
                );
              }
              throw new QueryFailure("unavailable");
            }
            const body = await json(response);
            const windows =
              providerId === "openai-codex" ? codexWindows(body, now()) : copilotWindows(body);
            if (!windows.length) throw new QueryFailure("unavailable");
            result = { providerId, connectionId, status: "ready", windows, readAt: now() };
          } finally {
            release();
          }
        }
      } catch (error) {
        const failure = error instanceof QueryFailure ? error : new QueryFailure("unavailable");
        result = {
          providerId,
          connectionId,
          status: "error",
          windows: previous?.windows ?? [],
          ...(previous?.readAt === undefined ? {} : { readAt: previous.readAt, stale: true }),
          error: failure.kind,
          ...(failure.retryAt === undefined ? {} : { retryAt: failure.retryAt }),
        };
      }
      if (
        (signal.aborted && controller.signal.aborted) ||
        !(await eligible(providerId, connectionId)) ||
        flights.get(providerId) !== owner ||
        !isCurrentConnection(providerId, connectionId)
      )
        return null;
      result = { ...result, retryAt: Math.max(result.retryAt ?? 0, minimumRetryAt) };
      cache.set(providerId, structuredClone(result));
      return structuredClone(result);
    })().finally(() => {
      if (flights.get(providerId) === owner) flights.delete(providerId);
    });
    return owner.promise;
  }
  function invalidate() {
    for (const [providerId, flight] of flights) {
      if (!isCurrentConnection(providerId, flight.connectionId)) {
        flight.controller.abort();
        flights.delete(providerId);
      }
    }
    for (const [providerId, value] of cache)
      if (!isCurrentConnection(providerId, value.connectionId)) cache.delete(providerId);
    for (const [providerId, value] of cooldowns)
      if (!isCurrentConnection(providerId, value.connectionId)) cooldowns.delete(providerId);
  }
  function close() {
    closed = true;
    for (const flight of flights.values()) flight.controller.abort();
    flights.clear();
    cache.clear();
    cooldowns.clear();
  }
  return { list, query, invalidate, close };
}

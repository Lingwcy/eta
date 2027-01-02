import { z } from "zod";
import { getMessages } from "../i18n/index.ts";
import {
  rootGroup,
  AdmissionSchema,
  WithdrawnInputSchema,
  ConnectionSchema,
  ErrorSchema,
  LibrarySchema,
  OpenThreadSchema,
  OperationSchema,
  ProjectSchema,
  SnapshotDeltaPayloadSchema,
  SnapshotResponseSchema,
  ThreadSchema,
} from "./contracts.ts";
import type { Configuration, Connection, ImageAttachment, SnapshotResponse } from "./contracts.ts";
import type { DesktopChannel } from "../desktop/channel.ts";
import { delay, readEvents, type ServerEvent } from "./stream.ts";

export class BotError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

export function normalizeConnection(input: Connection): Connection {
  const parsed = ConnectionSchema.parse(input);
  let url: URL;
  try {
    url = new URL(parsed.url.trim());
  } catch {
    throw new Error(getMessages().errors.invalidUrl);
  }
  if (
    (parsed.desktop
      ? url.protocol !== "ws:" || url.pathname !== "/"
      : !["http:", "https:"].includes(url.protocol)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error(getMessages().errors.invalidUrl);
  if (!parsed.token.trim()) throw new Error(getMessages().errors.missingToken);
  return { ...parsed, url: url.href.replace(/\/+$/, ""), token: parsed.token.trim() };
}

export class BotClient {
  readonly connection: Connection;
  constructor(
    connection: Connection,
    private readonly fetcher: typeof fetch,
    private readonly timeoutMs = 15000,
    private readonly channel?: DesktopChannel,
  ) {
    this.connection = normalizeConnection(connection);
    if (this.connection.desktop && !channel) throw new Error(getMessages().errors.invalidUrl);
  }

  private async response(
    path: string,
    body: object | undefined,
    signal: AbortSignal,
    streaming = false,
  ) {
    try {
      const response = await this.fetcher(this.connection.url + path, {
        method: body === undefined ? "GET" : "POST",
        redirect: "error",
        signal,
        headers: {
          authorization: `Bearer ${this.connection.token}`,
          "content-type": "application/json",
          accept: streaming ? "text/event-stream" : "application/json",
          ...(streaming ? { "x-eta-snapshot": "delta-v1" } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (!response.ok) {
        const { errors } = getMessages();
        if (response.status === 401) {
          void response.body?.cancel().catch(() => {});
          throw new BotError(errors.unauthorized, "Unauthorized", 401);
        }
        const error = ErrorSchema.safeParse(await response.json().catch(() => null));
        throw new BotError(
          error.success ? error.data.error.message : errors.requestFailed(response.status),
          error.success ? error.data.error.code : "HttpError",
          response.status,
        );
      }
      return response;
    } catch (error) {
      if (error instanceof BotError || signal.aborted) throw error;
      throw new BotError(getMessages().errors.networkError, "NetworkError");
    }
  }

  private async request<T>(
    path: string,
    schema: z.ZodType<T>,
    body?: object,
    signal?: AbortSignal,
  ) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) controller.abort();
    const timer = setTimeout(abort, this.timeoutMs);
    try {
      let value: unknown;
      if (this.connection.desktop && this.channel) {
        value = await this.channel(this.connection, path, body, controller.signal);
      } else {
        const response = await this.response(path, body, controller.signal);
        try {
          value = await response.json();
        } catch (error) {
          if (controller.signal.aborted) throw error;
          if (error instanceof SyntaxError)
            throw new BotError(getMessages().errors.invalidResponse, "InvalidResponse");
          throw new BotError(getMessages().errors.networkError, "NetworkError");
        }
      }
      const parsed = schema.safeParse(value);
      if (!parsed.success)
        throw new BotError(getMessages().errors.invalidResponse, "InvalidResponse");
      return parsed.data;
    } catch (error) {
      if (controller.signal.aborted && !signal?.aborted)
        throw new BotError(getMessages().errors.timeout, "Timeout");
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }

  get cacheKey() {
    return this.connection.desktop
      ? `desktop:${this.connection.desktop.hostId}`
      : this.connection.url;
  }
  async watchLibrary(signal: AbortSignal, changed: () => void, failed: (error: Error) => void) {
    if (!this.connection.desktop || !this.channel) return;
    let attempt = 0;
    while (!signal.aborted) {
      try {
        await this.channel(
          this.connection,
          "/v1/library/events",
          undefined,
          signal,
          ({ event }) => {
            if (signal.aborted) return;
            attempt = 0;
            if (event === "changed") changed();
          },
        );
      } catch (error) {
        if (signal.aborted) return;
        failed(error instanceof Error ? error : new Error(getMessages().errors.networkError));
        if (error instanceof BotError && error.status === 401) return;
      }
      await delay(Math.min(1000 * 2 ** attempt++, 30000), signal);
    }
  }
  async library(signal?: AbortSignal) {
    const library = await this.request("/v1/library", LibrarySchema, undefined, signal);
    if (this.connection.desktop) library.workspaces.unshift(rootGroup);
    return library;
  }
  project(name: string, requestId: string) {
    return this.request("/v1/projects", ProjectSchema, { name, requestId });
  }
  private route(id: string) {
    return `/v1/threads/${encodeURIComponent(id)}`;
  }
  open(id: string, signal?: AbortSignal) {
    return this.request(this.route(id), OpenThreadSchema, undefined, signal);
  }
  create(workspaceId: string | null, requestId: string, configuration: Configuration) {
    return this.request("/v1/threads", OpenThreadSchema, { workspaceId, requestId, configuration });
  }
  send(
    id: string,
    prompt: string,
    requestId: string,
    images?: readonly ImageAttachment[],
    whenBusy?: "reject" | "steer" | "followUp",
  ) {
    return this.request(this.route(id) + "/messages", AdmissionSchema, {
      prompt,
      requestId,
      ...(whenBusy ? { whenBusy } : {}),
      ...(images?.length
        ? {
            images: images.map(({ type, data, mimeType, name, note }) => ({
              type,
              data,
              mimeType,
              name,
              note,
            })),
          }
        : {}),
    });
  }
  withdrawInput(id: string, operationId: string) {
    return this.request(this.route(id) + "/inputs/withdraw", WithdrawnInputSchema, { operationId });
  }
  operation(id: string, operationId: string) {
    return this.request(
      this.route(id) + `/operations/${encodeURIComponent(operationId)}`,
      OperationSchema,
    );
  }
  stop(id: string) {
    return this.request(this.route(id) + "/stop", z.object({ stopped: z.boolean() }), {});
  }
  resume(id: string) {
    return this.request(this.route(id) + "/resume", z.object({ resumed: z.boolean() }), {});
  }
  configure(id: string, configuration: Configuration) {
    const { sandboxMode: _mode, ...model } = configuration;
    return this.request(this.route(id) + "/configure", OpenThreadSchema, model);
  }
  sandbox(id: string, mode: Configuration["sandboxMode"]) {
    return this.request(this.route(id) + "/sandbox", OpenThreadSchema, { mode });
  }
  approve(id: string, requestId: string, approved: boolean, reuse?: "call" | "run") {
    return this.request(
      this.route(id) + `/approvals/${encodeURIComponent(requestId)}`,
      OpenThreadSchema,
      { approved, ...(reuse ? { reuse } : {}) },
    );
  }
  rename(id: string, title: string) {
    return this.request(this.route(id) + "/metadata", ThreadSchema, { action: "rename", title });
  }
  archive(id: string, archived: boolean) {
    return this.request(this.route(id) + "/metadata", ThreadSchema, {
      action: "archive",
      archived,
    });
  }

  /** The server sends authoritative snapshots; reconnect does not replay missed events. */
  async watch(
    id: string,
    signal: AbortSignal,
    snapshot: (value: z.infer<typeof SnapshotResponseSchema>) => void,
    status: (error?: string, fatal?: boolean) => void,
  ) {
    let attempt = 0;
    while (!signal.aborted) {
      // The server emits a transport heartbeat every 15s; three missed frames mean the stream is silent.
      const alive = new AbortController();
      const forward = () => alive.abort(signal.reason);
      signal.addEventListener("abort", forward, { once: true });
      let deadline: ReturnType<typeof setTimeout> | undefined;
      const arm = () => {
        clearTimeout(deadline);
        deadline = setTimeout(
          () => alive.abort(new Error(getMessages().errors.streamLostReconnecting)),
          45_000,
        );
      };
      arm();
      try {
        let lastSnapshot: z.infer<typeof SnapshotResponseSchema> | undefined;
        let revision = 0;
        const parseFrameJson = (raw: string): unknown => {
          try {
            return JSON.parse(raw);
          } catch {
            throw new Error(getMessages().errors.streamLostReconnecting);
          }
        };
        const receive = ({ event, data }: ServerEvent) => {
          if (alive.signal.aborted) return;
          // Any frame, including a heartbeat, proves the transport is still delivering.
          arm();
          if (event === "snapshot") {
            const parsed = SnapshotResponseSchema.safeParse(parseFrameJson(data));
            if (!parsed.success)
              throw new BotError(
                this.connection.desktop
                  ? getMessages().errors.invalidResponse
                  : getMessages().errors.streamIncompatible,
                "InvalidResponse",
              );
            lastSnapshot = parsed.data;
            revision = 0;
            attempt = 0;
            snapshot(parsed.data);
            status();
          }
          if (event === "snapshot-delta") {
            const decoded = parseFrameJson(data);
            if (typeof decoded !== "object" || decoded === null || Array.isArray(decoded)) {
              throw new Error(getMessages().errors.streamLostReconnecting);
            }
            const raw = decoded as {
              version?: unknown;
              base?: unknown;
              revision?: unknown;
              contextTokens?: unknown;
              snapshot?: unknown;
              transcript?: { prefix?: unknown; suffix?: unknown; insert?: unknown };
            };
            const previous = lastSnapshot?.snapshot.transcript;
            const change =
              typeof raw.transcript === "object" &&
              raw.transcript !== null &&
              !Array.isArray(raw.transcript)
                ? raw.transcript
                : undefined;
            if (
              !previous ||
              raw.version !== 1 ||
              raw.base !== revision ||
              raw.revision !== revision + 1 ||
              typeof raw.snapshot !== "object" ||
              raw.snapshot === null ||
              Array.isArray(raw.snapshot) ||
              !change ||
              typeof change.prefix !== "number" ||
              typeof change.suffix !== "number" ||
              !Number.isSafeInteger(change.prefix) ||
              !Number.isSafeInteger(change.suffix) ||
              change.prefix < 0 ||
              change.suffix < 0 ||
              change.prefix + change.suffix > previous.length ||
              !Array.isArray(change.insert)
            ) {
              throw new Error(getMessages().errors.streamLostReconnecting);
            }
            const parsed = SnapshotDeltaPayloadSchema.safeParse({
              contextTokens: raw.contextTokens,
              snapshot: raw.snapshot,
              insert: change.insert,
            });
            if (!parsed.success)
              throw new BotError(
                this.connection.desktop
                  ? getMessages().errors.invalidResponse
                  : getMessages().errors.streamIncompatible,
                "InvalidResponse",
              );
            const unchangedTranscript =
              parsed.data.insert.length === 0 && change.prefix + change.suffix === previous.length;
            const transcript = unchangedTranscript
              ? previous
              : [
                  ...previous.slice(0, change.prefix),
                  ...parsed.data.insert,
                  ...previous.slice(previous.length - change.suffix),
                ];
            const next: SnapshotResponse = {
              contextTokens: parsed.data.contextTokens,
              snapshot: {
                ...parsed.data.snapshot,
                transcript,
              },
            };
            lastSnapshot = next;
            revision = raw.revision;
            attempt = 0;
            snapshot(next);
            status();
          }
          if (event === "error") {
            const parsed = z.object({ message: z.string() }).safeParse(parseFrameJson(data));
            throw new Error(
              parsed.success ? parsed.data.message : getMessages().errors.streamLostReconnecting,
            );
          }
        };
        const path = this.route(id) + "/events";
        if (this.connection.desktop && this.channel) {
          await this.channel(this.connection, path, undefined, alive.signal, receive);
        } else {
          const response = await this.response(path, undefined, alive.signal, true);
          if (!response.body) throw new Error(getMessages().errors.streamMissingBody);
          await readEvents(response.body, receive, alive.signal);
        }
        if (!signal.aborted) throw new Error(getMessages().errors.streamLostReconnecting);
      } catch (error) {
        if (signal.aborted) return;
        const fatal =
          error instanceof BotError &&
          (error.status === 401 ||
            error.status === 403 ||
            error.status === 404 ||
            error.code === "InvalidResponse");
        status(
          error instanceof Error ? error.message : getMessages().errors.streamInterrupted,
          fatal,
        );
        if (fatal) return;
      } finally {
        clearTimeout(deadline);
        signal.removeEventListener("abort", forward);
      }
      await delay(Math.min(1000 * 2 ** attempt++, 30000), signal);
    }
  }
}

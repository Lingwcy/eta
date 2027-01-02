import { expect, test, vi } from "vite-plus/test";
import { BotClient, normalizeConnection } from "./client.ts";
import { json, library, requestUrl } from "./fixtures.test-support.ts";

test("connection validation rejects credential URLs, query strings and unsupported schemes", () => {
  for (const url of [
    "ftp://bot",
    "https://name:secret@bot",
    "https://bot?token=secret",
    "https://bot#hash",
    "bad",
  ])
    expect(() => normalizeConnection({ url, token: "secret" })).toThrow();
  expect(normalizeConnection({ url: " https://bot/base/// ", token: " secret " })).toEqual({
    url: "https://bot/base",
    token: "secret",
  });
});

test("HTTP requests use bearer authentication and safely encode thread IDs", async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const client = new BotClient({ url: "https://bot/base", token: "secret" }, async (url, init) => {
    calls.push({ url: requestUrl(url), init });
    return json({ stopped: true });
  });
  await client.stop("id/with space");
  expect(calls[0]?.url).toBe("https://bot/base/v1/threads/id%2Fwith%20space/stop");
  expect(calls[0]?.init?.headers).toMatchObject({ authorization: "Bearer secret" });
  expect(calls[0]?.init?.redirect).toBe("error");
});

test("invalid Bot responses fail at the transport boundary", async () => {
  const client = new BotClient({ url: "https://bot", token: "secret" }, async () =>
    json({ ...library, models: null }),
  );
  await expect(client.library()).rejects.toMatchObject({ code: "InvalidResponse" });
});

test("unauthorized SSE stops reconnecting and reports an actionable error", async () => {
  let requests = 0;
  const client = new BotClient({ url: "https://bot", token: "secret" }, async () => {
    ++requests;
    return json({ error: { code: "Unauthorized", message: "Unauthorized" } }, 401);
  });
  const errors: { fatal?: boolean; message?: string }[] = [];
  await client.watch(
    "thread",
    new AbortController().signal,
    () => {},
    (message, fatal) => errors.push({ message, fatal }),
  );
  expect(requests).toBe(1);
  expect(errors).toEqual([
    { fatal: true, message: "Invalid Bot token, update connection settings" },
  ]);
});

test.each([
  { streaming: false, cancelFails: false },
  { streaming: true, cancelFails: false },
  { streaming: true, cancelFails: true },
])("401 rejects without reading a stalled body: %j", async ({ streaming, cancelFails }) => {
  const read = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>(
    {
      start(value) {
        controller = value;
      },
      pull() {
        read.resolve();
        return release.promise;
      },
      cancel() {
        cancelled = true;
        if (cancelFails) throw new Error("Body cancellation failed");
      },
    },
    { highWaterMark: 0 },
  );
  const client = new BotClient(
    { url: "https://bot", token: "secret" },
    async () => new Response(body, { status: 401 }),
  );
  const abort = new AbortController();
  const errors: { message?: string; fatal?: boolean }[] = [];
  const work = streaming
    ? client
        .watch(
          "thread",
          abort.signal,
          () => {},
          (message, fatal) => errors.push({ message, fatal }),
        )
        .then(() => errors[0])
    : client.library(abort.signal).then(
        () => undefined,
        (error: unknown) => error,
      );
  try {
    const outcome = await Promise.race([
      work.then((value) => ({ kind: "done" as const, value })),
      read.promise.then(() => ({ kind: "body-read" as const })),
    ]);
    expect(outcome.kind).toBe("done");
    if (outcome.kind !== "done") throw new Error("The client waited for an unauthorized body");
    if (streaming)
      expect(outcome.value).toEqual({
        message: "Invalid Bot token, update connection settings",
        fatal: true,
      });
    else expect(outcome.value).toMatchObject({ code: "Unauthorized", status: 401 });
    expect(cancelled).toBe(true);
  } finally {
    abort.abort();
    if (!cancelled) controller.close();
    release.resolve();
    await work;
  }
});

test.each([400, 503])("non-401 HTTP %s retains its error code and diagnostic", async (status) => {
  const response = json(
    { error: { code: "ServerDiagnostic", message: "Controlled diagnostic" } },
    status,
  );
  const client = new BotClient({ url: "https://bot", token: "secret" }, async () => response);
  await expect(client.library()).rejects.toMatchObject({
    code: "ServerDiagnostic",
    message: "Controlled diagnostic",
    status,
  });
  expect(response.bodyUsed).toBe(true);
});

test.each([false, true])(
  "invalid SSE is fatal before source cancellation settles (late rejection=%s)",
  async (rejectCleanup) => {
    vi.useFakeTimers();
    const cleanup = Promise.withResolvers<void>();
    const cancelled = Promise.withResolvers<void>();
    const abort = new AbortController();
    let settled = false;
    let requests = 0;
    const statuses: { message?: string; fatal?: boolean }[] = [];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("event: snapshot\ndata: {}\n\n"));
      },
      cancel() {
        cancelled.resolve();
        return cleanup.promise;
      },
    });
    const client = new BotClient({ url: "https://bot", token: "fake-token" }, async () => {
      requests++;
      return new Response(body);
    });
    const work = client
      .watch(
        "thread",
        abort.signal,
        () => {
          throw new Error("Unexpected snapshot");
        },
        (message, fatal) => statuses.push({ message, fatal }),
      )
      .then(() => {
        settled = true;
      });
    try {
      await cancelled.promise;
      await vi.advanceTimersByTimeAsync(0);
      expect(statuses).toEqual([{ message: "Incompatible Bot live stream format", fatal: true }]);
      expect(settled).toBe(true);
      expect(body.locked).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(120000);
      expect(requests).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      abort.abort();
      if (rejectCleanup) cleanup.reject(new Error("Late source cancellation failure"));
      else cleanup.resolve();
      await work;
      vi.useRealTimers();
    }
  },
);

test("a JSON response stalled after headers still times out", async () => {
  const client = new BotClient(
    { url: "https://bot", token: "secret" },
    async (_url, init) =>
      new Response(
        new ReadableStream({
          start(controller) {
            init?.signal?.addEventListener("abort", () => controller.error(new Error("Aborted")), {
              once: true,
            });
          },
        }),
        { headers: { "content-type": "application/json" } },
      ),
    10,
  );
  await expect(client.library()).rejects.toMatchObject({ code: "Timeout" });
});

test("older and newer Bot snapshots both decode while automatic review details survive HTTP", async () => {
  const { thread } = await import("./fixtures.test-support.ts");
  const approval = {
    id: "request",
    tool: "bash",
    args: { command: "git commit" },
    reason: "Commit",
    status: "consumed",
    networkAccess: false,
    readableRoots: ["/repo/.git"],
    writableRoots: ["/repo/.git/objects"],
    decidedBy: "auto",
    reuse: "run",
    review: {
      status: "approved",
      rationale: "Routine",
      reviewer: { provider: "test", modelId: "one" },
      toolCalls: [{ tool: "git", summary: "git status" }],
    },
  };
  let response: unknown = thread;
  const client = new BotClient({ url: "https://bot", token: "secret" }, async () => json(response));
  expect((await client.open("thread")).snapshot.approvalHistory).toBeUndefined();
  response = {
    ...thread,
    snapshot: { ...thread.snapshot, approvalHistory: [approval] },
  };
  const opened = await client.open("thread");
  expect(opened.snapshot.approvalHistory).toMatchObject([
    {
      decidedBy: "auto",
      reuse: "run",
      review: { reviewer: { modelId: "one" }, toolCalls: [{ summary: "git status" }] },
    },
  ]);
});

test("a silent stream is replaced after three missed heartbeats", async () => {
  vi.useFakeTimers();
  try {
    let requests = 0;
    const controller = new AbortController();
    const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
    const client = new BotClient({ url: "https://bot", token: "secret" }, async (url) => {
      if (!new URL(requestUrl(url)).pathname.endsWith("/events")) return json({});
      requests += 1;
      return new Response(
        new ReadableStream<Uint8Array>({
          start(stream) {
            streams.push(stream);
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    });
    const statuses: { message?: string; fatal?: boolean }[] = [];
    void client.watch(
      "thread",
      controller.signal,
      () => {},
      (message, fatal) => statuses.push({ message, fatal }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toBe(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(requests).toBe(1);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(requests).toBe(2);
    expect(statuses).toEqual([{ message: "Live connection lost, reconnecting", fatal: false }]);
    controller.abort();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(requests).toBe(2);
    expect(streams.length).toBe(2);
  } finally {
    vi.useRealTimers();
  }
});

test("transport heartbeats keep a quiet stream alive", async () => {
  vi.useFakeTimers();
  try {
    let requests = 0;
    const controller = new AbortController();
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const client = new BotClient({ url: "https://bot", token: "secret" }, async (url) => {
      if (!new URL(requestUrl(url)).pathname.endsWith("/events")) return json({});
      requests += 1;
      return new Response(
        new ReadableStream<Uint8Array>({
          start(value) {
            stream = value;
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    });
    const statuses: unknown[] = [];
    void client.watch(
      "thread",
      controller.signal,
      () => {},
      (...status) => statuses.push(status),
    );
    await vi.advanceTimersByTimeAsync(0);
    const encoder = new TextEncoder();
    for (let frame = 0; frame < 6; frame++) {
      stream.enqueue(encoder.encode("event: heartbeat\ndata: {}\n\n"));
      await vi.advanceTimersByTimeAsync(15_000);
    }
    expect(requests).toBe(1);
    expect(statuses).toEqual([]);
    controller.abort();
  } finally {
    vi.useRealTimers();
  }
});

test("watch requests delta-v1 snapshots, applies incremental updates, and reconnects on sequence gaps", async () => {
  const { thread } = await import("./fixtures.test-support.ts");
  const baseSnapshot = {
    contextTokens: thread.contextTokens,
    snapshot: {
      ...thread.snapshot,
      transcript: [
        {
          id: "1",
          message: { role: "user" as const, content: "hi" },
        },
        {
          id: "2",
          message: { role: "assistant" as const, content: [{ type: "text" as const, text: "a" }] },
        },
      ],
    },
  };
  const { transcript: _ignored, ...snapshotMeta } = baseSnapshot.snapshot;
  const delta1 = {
    version: 1,
    base: 0,
    revision: 1,
    contextTokens: 42,
    snapshot: snapshotMeta,
    transcript: {
      prefix: 1,
      suffix: 0,
      insert: [
        {
          id: "2",
          message: { role: "assistant", content: [{ type: "text", text: "ab" }] },
        },
      ],
    },
  };
  const gapDelta = {
    ...delta1,
    base: 5,
    revision: 6,
  };

  const seenHeaders: Array<string | null> = [];
  let attemptCount = 0;
  const controller = new AbortController();
  const received: unknown[] = [];
  const statuses: Array<{ message?: string; fatal?: boolean }> = [];
  const encoder = new TextEncoder();

  const client = new BotClient({ url: "https://bot", token: "secret" }, async (_url, init) => {
    seenHeaders.push(new Headers(init?.headers).get("x-eta-snapshot"));
    attemptCount++;
    const frames =
      attemptCount === 1
        ? [
            `event: snapshot\ndata: ${JSON.stringify(baseSnapshot)}\n\n`,
            `event: snapshot-delta\ndata: ${JSON.stringify(delta1)}\n\n`,
            `event: snapshot-delta\ndata: ${JSON.stringify(gapDelta)}\n\n`,
          ]
        : [`event: snapshot\ndata: ${JSON.stringify(baseSnapshot)}\n\n`];
    return new Response(
      new ReadableStream<Uint8Array>({
        start(stream) {
          for (const frame of frames) stream.enqueue(encoder.encode(frame));
          stream.close();
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
  });

  await client.watch(
    "thread",
    controller.signal,
    (value) => {
      received.push(value);
      if (received.length === 3) controller.abort();
    },
    (message, fatal) => statuses.push({ message, fatal }),
  );

  expect(seenHeaders).toEqual(["delta-v1", "delta-v1"]);
  expect(received).toHaveLength(3);
  expect(received[1]).toMatchObject({
    contextTokens: 42,
    snapshot: {
      transcript: [
        { id: "1", message: { role: "user", content: "hi" } },
        { id: "2", message: { role: "assistant", content: [{ type: "text", text: "ab" }] } },
      ],
    },
  });
  expect(statuses).toContainEqual({
    message: "Live connection lost, reconnecting",
    fatal: false,
  });
});

test("watch reconnects with localized status on null or malformed JSON SSE frames instead of leaking JS errors", async () => {
  const { thread } = await import("./fixtures.test-support.ts");
  const baseSnapshot = {
    contextTokens: thread.contextTokens,
    snapshot: {
      ...thread.snapshot,
      transcript: [{ id: "1", message: { role: "user" as const, content: "hi" } }],
    },
  };
  const encoder = new TextEncoder();

  for (const badFrame of [
    "event: snapshot-delta\ndata: null\n\n",
    'event: snapshot-delta\ndata: {"version":1\n\n',
    "event: snapshot\ndata: {truncated\n\n",
    "event: error\ndata: not-json\n\n",
  ]) {
    let attempts = 0;
    const controller = new AbortController();
    const received: unknown[] = [];
    const statuses: Array<{ message?: string; fatal?: boolean }> = [];

    const client = new BotClient({ url: "https://bot", token: "secret" }, async () => {
      attempts++;
      const frames =
        attempts === 1
          ? [`event: snapshot\ndata: ${JSON.stringify(baseSnapshot)}\n\n`, badFrame]
          : [`event: snapshot\ndata: ${JSON.stringify(baseSnapshot)}\n\n`];
      return new Response(
        new ReadableStream<Uint8Array>({
          start(stream) {
            for (const frame of frames) stream.enqueue(encoder.encode(frame));
            stream.close();
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    });

    await client.watch(
      "thread",
      controller.signal,
      (value) => {
        received.push(value);
        if (received.length === 2) controller.abort();
      },
      (message, fatal) => statuses.push({ message, fatal }),
    );

    expect(received).toHaveLength(2);
    expect(statuses).toContainEqual({
      message: "Live connection lost, reconnecting",
      fatal: false,
    });
  }
});

test("snapshot-delta preserves unchanged transcript references and still rejects invalid delta payloads", async () => {
  const { thread } = await import("./fixtures.test-support.ts");
  const baseSnapshot = {
    contextTokens: 10,
    snapshot: {
      ...thread.snapshot,
      transcript: [
        { id: "u1", message: { role: "user" as const, content: "Hello" } },
        {
          id: "a1",
          message: {
            role: "assistant" as const,
            content: [{ type: "text" as const, text: "Earlier reply" }],
            stopReason: "stop",
          },
        },
      ],
    },
  };
  const { transcript: _ignored, ...snapshotMeta } = baseSnapshot.snapshot;
  const noopDelta = {
    version: 1,
    base: 0,
    revision: 1,
    contextTokens: 12,
    snapshot: {
      ...snapshotMeta,
      operation: {
        id: "op-1",
        status: "running",
        runningTools: [],
        streamingMessage: {
          role: "assistant",
          content: [{ type: "text", text: "Token 1" }],
        },
      },
    },
    transcript: { prefix: 2, suffix: 0, insert: [] },
  };
  const appendDelta = {
    version: 1,
    base: 1,
    revision: 2,
    contextTokens: 15,
    snapshot: {
      ...snapshotMeta,
      operation: null,
    },
    transcript: {
      prefix: 2,
      suffix: 0,
      insert: [
        {
          id: "a2",
          message: { role: "assistant", content: [{ type: "text", text: "Token 1 done" }] },
        },
      ],
    },
  };
  const invalidInsertDelta = {
    version: 1,
    base: 2,
    revision: 3,
    contextTokens: 16,
    snapshot: snapshotMeta,
    transcript: {
      prefix: 3,
      suffix: 0,
      insert: [{ id: "bad", message: { role: "invalid-role", content: "x" } }],
    },
  };

  const encoder = new TextEncoder();
  const received: Array<import("./contracts.ts").SnapshotResponse> = [];
  const statuses: Array<{ message?: string; fatal?: boolean }> = [];
  const controller = new AbortController();

  const client = new BotClient({ url: "https://bot", token: "secret" }, async () => {
    const frames = [
      `event: snapshot\ndata: ${JSON.stringify(baseSnapshot)}\n\n`,
      `event: snapshot-delta\ndata: ${JSON.stringify(noopDelta)}\n\n`,
      `event: snapshot-delta\ndata: ${JSON.stringify(appendDelta)}\n\n`,
      `event: snapshot-delta\ndata: ${JSON.stringify(invalidInsertDelta)}\n\n`,
    ];
    return new Response(
      new ReadableStream<Uint8Array>({
        start(stream) {
          for (const frame of frames) stream.enqueue(encoder.encode(frame));
          stream.close();
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
  });

  await client.watch(
    "thread",
    controller.signal,
    (value) => received.push(value),
    (message, fatal) => statuses.push({ message, fatal }),
  );

  expect(received).toHaveLength(3);
  // Pure streaming delta reuses the exact transcript array reference.
  expect(received[1]!.snapshot.transcript).toBe(received[0]!.snapshot.transcript);
  // Appending delta preserves object identity of every unchanged historical entry.
  expect(received[2]!.snapshot.transcript).toHaveLength(3);
  expect(received[2]!.snapshot.transcript[0]).toBe(received[0]!.snapshot.transcript[0]);
  expect(received[2]!.snapshot.transcript[1]).toBe(received[0]!.snapshot.transcript[1]);
  // Invalid insert entry still triggers a fatal InvalidResponse error.
  expect(statuses).toContainEqual({
    message: "Incompatible Bot live stream format",
    fatal: true,
  });
});

test("malformed 200 OK JSON responses fail with BotError InvalidResponse instead of raw SyntaxError", async () => {
  const client = new BotClient(
    { url: "https://bot", token: "secret" },
    async () => new Response("<html>proxy error</html>", { status: 200 }),
  );
  await expect(client.library()).rejects.toMatchObject({
    code: "InvalidResponse",
  });
});

test("mid-body stream failures during JSON parsing fail with BotError NetworkError", async () => {
  const client = new BotClient(
    { url: "https://bot", token: "secret" },
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new TypeError("network reset"));
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
  );
  await expect(client.library()).rejects.toMatchObject({
    code: "NetworkError",
  });
});

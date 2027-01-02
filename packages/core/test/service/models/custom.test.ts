import { createServer, type RequestListener } from "node:http";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels } from "@earendil-works/pi-ai";
import { Layer, ManagedRuntime } from "effect";
import { afterEach, expect, test } from "vite-plus/test";
import { AppPathsService } from "../../../src/platform/app-paths.ts";
import {
  deriveDefaultModelCatalogUrl,
  isOwnNetworkUrl,
  isSecretHeaderName,
  isValidCustomProviderApiKey,
  maskCustomProviderSecret,
  normalizeCustomProviderBaseUrl,
  normalizeCustomProviderCatalogUrl,
  toCustomProviderSummary,
  type CustomProviderConfig,
} from "../../../src/shared/custom-providers.ts";
import {
  allocateCustomProviderId,
  createCustomProvider,
  discoverCustomProviderModels,
  parseRemoteErrorMessage,
  probeCustomProvider,
  resolveCustomProviderChatModels,
  resolveCustomProviderDraft,
  scrubCustomProviderSecrets,
  validatePersistedCustomProvider,
} from "../../../src/service/models/custom.ts";
import { CustomProviderService } from "../../../src/service/models/custom-store.ts";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function startFixtureServer(
  handler: RequestListener,
): Promise<{ readonly url: string; readonly close: () => Promise<void> }> {
  const server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  cleanup.push(close);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing fixture server address");
  return { url: `http://127.0.0.1:${address.port}`, close };
}

async function makeTempDir(prefix = "eta-custom-provider-") {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("normalizes URLs per wire API and rejects credentials, non-http, and control chars", () => {
  expect(normalizeCustomProviderBaseUrl("https://relay.example.com/v1/", "openai-responses")).toBe(
    "https://relay.example.com/v1",
  );
  expect(
    normalizeCustomProviderBaseUrl("https://relay.example.com/v1/responses", "openai-responses"),
  ).toBe("https://relay.example.com/v1");
  expect(
    normalizeCustomProviderBaseUrl(
      "https://relay.example.com/v1/chat/completions",
      "openai-completions",
    ),
  ).toBe("https://relay.example.com/v1");
  expect(normalizeCustomProviderBaseUrl("https://relay.example.com/v1", "anthropic-messages")).toBe(
    "https://relay.example.com",
  );
  expect(
    normalizeCustomProviderBaseUrl(
      "https://relay.example.com/anthropic/v1/messages",
      "anthropic-messages",
    ),
  ).toBe("https://relay.example.com/anthropic");
  expect(
    normalizeCustomProviderBaseUrl(
      "https://generativelanguage.googleapis.com",
      "google-generative-ai",
    ),
  ).toBe("https://generativelanguage.googleapis.com/v1beta");
  expect(
    normalizeCustomProviderBaseUrl(
      "https://relay.example.com/v1beta/models/gemini-2.5-pro:streamGenerateContent",
      "google-generative-ai",
    ),
  ).toBe("https://relay.example.com/v1beta");

  for (const invalid of [
    "",
    "file:///etc/passwd",
    "ftp://relay.example.com/v1",
    "https://user:pass@relay.example.com/v1",
    "https://relay.example.com/v1?foo=1",
    "https://relay.example.com/v1#frag",
    "https://relay.example.com/v1\nHeader: x",
    "https://relay.example.com/v1 bad",
  ]) {
    expect(normalizeCustomProviderBaseUrl(invalid, "openai-responses")).toBeUndefined();
  }

  expect(normalizeCustomProviderCatalogUrl("https://relay.example.com/v1/models?type=chat")).toBe(
    "https://relay.example.com/v1/models?type=chat",
  );
  expect(normalizeCustomProviderCatalogUrl("https://user:pass@relay.example.com/v1/models")).toBe(
    undefined,
  );
  expect(deriveDefaultModelCatalogUrl("https://relay.example.com/v1", "openai-responses")).toBe(
    "https://relay.example.com/v1/models",
  );
  expect(deriveDefaultModelCatalogUrl("https://relay.example.com/v1", "anthropic-messages")).toBe(
    "https://relay.example.com/v1/models",
  );
});

test("validates secrets verbatim without trimming and enforces public vs local key rules", () => {
  expect(isValidCustomProviderApiKey("sk-abc_123.+/==")).toBe(true);
  for (const bad of ["", " sk-abc", "sk-abc ", "sk abc", "sk\tabc", "sk\nabc", "sk-中文"]) {
    expect(isValidCustomProviderApiKey(bad)).toBe(false);
  }
  expect(isOwnNetworkUrl("http://127.0.0.1:11434/v1")).toBe(true);
  expect(isOwnNetworkUrl("http://localhost:8080/v1")).toBe(true);
  expect(isOwnNetworkUrl("http://[::1]:8080/v1")).toBe(true);
  expect(isOwnNetworkUrl("http://192.168.1.50:8000/v1")).toBe(true);
  expect(isOwnNetworkUrl("http://100.64.0.9:8000/v1")).toBe(true);
  expect(isOwnNetworkUrl("http://ollama.local:11434/v1")).toBe(true);
  expect(isOwnNetworkUrl("https://relay.example.com/v1")).toBe(false);

  // Public host without key or auth header is rejected.
  expect(() =>
    resolveCustomProviderDraft(
      {
        name: "Public",
        wireApi: "openai-responses",
        baseUrl: "https://relay.example.com/v1",
      },
      undefined,
    ),
  ).toThrow("API Key");

  // Leading/trailing spaces on API key are rejected rather than silently trimmed.
  expect(() =>
    resolveCustomProviderDraft(
      {
        name: "Spaces",
        wireApi: "openai-responses",
        baseUrl: "https://relay.example.com/v1",
        apiKey: " sk-valid-looking ",
      },
      undefined,
    ),
  ).toThrow("API Key");

  // Public host with explicit Authorization header succeeds without apiKey.
  const authHeaderOnly = resolveCustomProviderDraft(
    {
      name: "Header Auth",
      wireApi: "openai-responses",
      baseUrl: "https://relay.example.com/v1",
      headers: [{ name: "Authorization", value: "Bearer custom-scheme-token==" }],
    },
    undefined,
  );
  expect(authHeaderOnly.apiKey).toBeUndefined();
  expect(authHeaderOnly.headers).toEqual([
    { name: "Authorization", value: "Bearer custom-scheme-token==" },
  ]);

  // Forbidden and duplicate headers are rejected.
  expect(() =>
    resolveCustomProviderDraft(
      {
        name: "Bad Header",
        wireApi: "openai-responses",
        baseUrl: "http://127.0.0.1:8080/v1",
        headers: [{ name: "Host", value: "evil.example" }],
      },
      undefined,
    ),
  ).toThrow();
  expect(() =>
    resolveCustomProviderDraft(
      {
        name: "Dup Header",
        wireApi: "openai-responses",
        baseUrl: "http://127.0.0.1:8080/v1",
        headers: [
          { name: "X-Custom", value: "one" },
          { name: "x-custom", value: "two" },
        ],
      },
      undefined,
    ),
  ).toThrow("重复");

  // Slug generation deduplicates and rejects reserved built-in / harness IDs.
  expect(allocateCustomProviderId("中转站", "https://relay.example.com/v1", new Set())).toBe(
    "relay-example-com",
  );
  expect(allocateCustomProviderId("OpenAI", "https://relay.example.com/v1", new Set())).toBe(
    "openai-2",
  );
  expect(allocateCustomProviderId("Magpie", "https://relay.example.com/v1", new Set())).toBe(
    "magpie-2",
  );
  expect(
    allocateCustomProviderId("My Relay", "https://relay.example.com/v1", new Set(["my-relay"])),
  ).toBe("my-relay-2");
});

test("hydrates bare /v1/models entries from built-in pi-ai metadata without copying experimental compat flags", () => {
  const config: CustomProviderConfig = {
    id: "acme-relay",
    name: "Acme Relay",
    wireApi: "openai-responses",
    baseUrl: "https://relay.example.com/v1",
    apiKey: "sk-test-12345678",
    headers: [{ name: "x-relay-authorization", value: "fixture-header-token" }],
    modelDiscovery: true,
    manualModels: [
      {
        id: "custom-override",
        name: "Override Name",
        contextWindow: 64_000,
        maxTokens: 8_192,
        reasoning: true,
        vision: false,
      },
      { id: "gpt-image-1" }, // manual models are exempt from non-chat filtering
      { id: "__proto__" },
      { id: "constructor" },
    ],
    cachedModels: [
      { id: "gpt-6.1-sol", name: "GPT-6.1 Sol" },
      { id: "gpt-6-luna", name: "GPT-6 Luna" },
      { id: "unknown-relay-model", name: "Unknown Relay Model" },
    ],
  };

  const models = resolveCustomProviderChatModels(config, config.cachedModels);
  const sol = models.find((model) => model.id === "gpt-6.1-sol");
  expect(sol).toMatchObject({
    id: "gpt-6.1-sol",
    name: "GPT-6.1 Sol",
    provider: "acme-relay",
    api: "openai-responses",
    contextWindow: 272_000,
    maxTokens: 128_000,
    reasoning: true,
    input: ["text", "image"],
  });
  expect(sol?.compat).toBeUndefined();

  const unknown = models.find((model) => model.id === "unknown-relay-model");
  expect(unknown).toMatchObject({
    contextWindow: 128_000,
    maxTokens: 16_384,
    reasoning: false,
    input: ["text", "image"],
  });

  const override = models.find((model) => model.id === "custom-override");
  expect(override).toMatchObject({
    name: "Override Name",
    contextWindow: 64_000,
    maxTokens: 8_192,
    reasoning: true,
    input: ["text"],
  });

  expect(models.some((model) => model.id === "gpt-image-1")).toBe(true);
  expect(models.some((model) => model.id === "__proto__")).toBe(true);
  expect(models.some((model) => model.id === "constructor")).toBe(true);
});

test("streams openai-responses with custom headers and probes discover/probe end-to-end", async () => {
  const received: Array<{
    url?: string;
    auth?: string;
    actor?: string | string[];
    model?: string;
  }> = [];

  const server = await startFixtureServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const bodyText = Buffer.concat(chunks).toString("utf8");
      const body = bodyText ? (JSON.parse(bodyText) as { model?: string }) : undefined;
      received.push({
        url: req.url,
        auth: req.headers.authorization,
        actor: req.headers["x-relay-authorization"],
        model: body?.model,
      });

      if (req.url === "/v1/models") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            object: "list",
            data: [
              { id: "gpt-6.1-sol", display_name: "GPT-6.1 Sol" },
              { id: "gpt-6-luna", display_name: "GPT-6 Luna" },
              { id: "gpt-image-1", display_name: "GPT Image 1" },
              { id: "gpt-4o-realtime-preview", display_name: "Realtime" },
              { id: "__proto__", display_name: "Proto Model" },
              { id: "constructor", display_name: "Constructor Model" },
            ],
          }),
        );
        return;
      }

      if (req.url === "/v1/responses") {
        const model = body?.model ?? "gpt-6.1-sol";
        res.writeHead(200, { "content-type": "text/event-stream" });
        const events = [
          {
            type: "response.created",
            response: {
              id: "resp_1",
              object: "response",
              status: "in_progress",
              model,
              output: [],
            },
          },
          {
            type: "response.output_item.added",
            output_index: 0,
            item: {
              type: "message",
              id: "msg_1",
              role: "assistant",
              status: "in_progress",
              content: [],
            },
          },
          {
            type: "response.content_part.added",
            item_id: "msg_1",
            output_index: 0,
            content_index: 0,
            part: { type: "output_text", text: "" },
          },
          {
            type: "response.output_text.delta",
            item_id: "msg_1",
            output_index: 0,
            content_index: 0,
            delta: "OK",
          },
          {
            type: "response.output_text.done",
            item_id: "msg_1",
            output_index: 0,
            content_index: 0,
            text: "OK",
          },
          {
            type: "response.output_item.done",
            output_index: 0,
            item: {
              type: "message",
              id: "msg_1",
              role: "assistant",
              status: "completed",
              content: [{ type: "output_text", text: "OK" }],
            },
          },
          {
            type: "response.completed",
            response: {
              id: "resp_1",
              object: "response",
              status: "completed",
              model,
              output: [
                {
                  type: "message",
                  id: "msg_1",
                  role: "assistant",
                  status: "completed",
                  content: [{ type: "output_text", text: "OK" }],
                },
              ],
              usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
            },
          },
        ];
        res.end(
          events
            .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
            .join(""),
        );
        return;
      }

      res.writeHead(404).end();
    });
  });

  const config: CustomProviderConfig = {
    id: "acme-relay",
    name: "Acme Relay",
    wireApi: "openai-responses",
    baseUrl: `${server.url}/v1`,
    apiKey: "sk-fixture-secret-token",
    headers: [{ name: "x-relay-authorization", value: "fixture-header-token" }],
    modelDiscovery: true,
    manualModels: [],
    cachedModels: [],
  };

  // Discover filters out non-chat models (gpt-image-1, realtime) and keeps __proto__/constructor.
  const discoverResult = await probeCustomProvider(config, { mode: "discover" });
  expect(discoverResult.ok).toBe(true);
  expect(discoverResult.discoveredModels.map((model) => model.id)).toEqual([
    "gpt-6.1-sol",
    "gpt-6-luna",
    "__proto__",
    "constructor",
  ]);

  // Live probe hits /v1/responses with Bearer + extra custom header.
  const probeResult = await probeCustomProvider(config, {
    mode: "probe",
    testModelId: "gpt-6.1-sol",
  });
  expect(probeResult.ok).toBe(true);
  expect(probeResult.probeOk).toBe(true);
  expect(probeResult.testedModelId).toBe("gpt-6.1-sol");

  // Streaming through pi-ai Models works for special own-data-key IDs too.
  const models = createModels();
  models.setProvider(createCustomProvider(config));
  expect((await models.refresh({ force: true })).errors.size).toBe(0);
  for (const id of ["gpt-6.1-sol", "__proto__", "constructor"]) {
    const model = models.getModel("acme-relay", id);
    expect(model).toBeDefined();
    const reply = await models
      .streamSimple(model!, {
        messages: [
          { role: "user", content: [{ type: "text", text: "hi" }], timestamp: Date.now() },
        ],
      })
      .result();
    expect(reply.stopReason).toBe("stop");
    expect(reply.content).toMatchObject([{ type: "text", text: "OK" }]);
  }

  expect(received.filter((entry) => entry.url === "/v1/responses")).toEqual(
    expect.arrayContaining([
      {
        url: "/v1/responses",
        auth: "Bearer sk-fixture-secret-token",
        actor: "fixture-header-token",
        model: "gpt-6.1-sol",
      },
      {
        url: "/v1/responses",
        auth: "Bearer sk-fixture-secret-token",
        actor: "fixture-header-token",
        model: "__proto__",
      },
      {
        url: "/v1/responses",
        auth: "Bearer sk-fixture-secret-token",
        actor: "fixture-header-token",
        model: "constructor",
      },
    ]),
  );
});

test("supports anthropic-messages x-api-key and bearer modes, keyless local completions, and gemini pagination", async () => {
  const requests: Array<{
    url?: string;
    apiKey?: string | string[];
    xApiKey?: string | string[];
    authorization?: string;
    xGoogApiKey?: string | string[];
  }> = [];

  const server = await startFixtureServer((req, res) => {
    req.resume();
    requests.push({
      url: req.url,
      apiKey: req.headers["api-key"],
      xApiKey: req.headers["x-api-key"],
      authorization: req.headers.authorization,
      xGoogApiKey: req.headers["x-goog-api-key"],
    });

    if (req.url === "/v1/responses") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const events = [
        {
          type: "response.created",
          response: {
            id: "resp_hdr",
            object: "response",
            status: "in_progress",
            model: "gpt-6-luna",
            output: [],
          },
        },
        {
          type: "response.output_item.added",
          output_index: 0,
          item: {
            type: "message",
            id: "msg_h",
            role: "assistant",
            status: "in_progress",
            content: [],
          },
        },
        {
          type: "response.content_part.added",
          item_id: "msg_h",
          output_index: 0,
          content_index: 0,
          part: { type: "output_text", text: "" },
        },
        {
          type: "response.output_text.delta",
          item_id: "msg_h",
          output_index: 0,
          content_index: 0,
          delta: "OK",
        },
        {
          type: "response.output_text.done",
          item_id: "msg_h",
          output_index: 0,
          content_index: 0,
          text: "OK",
        },
        {
          type: "response.output_item.done",
          output_index: 0,
          item: {
            type: "message",
            id: "msg_h",
            role: "assistant",
            status: "completed",
            content: [{ type: "output_text", text: "OK" }],
          },
        },
        {
          type: "response.completed",
          response: {
            id: "resp_hdr",
            object: "response",
            status: "completed",
            model: "gpt-6-luna",
            output: [
              {
                type: "message",
                id: "msg_h",
                role: "assistant",
                status: "completed",
                content: [{ type: "output_text", text: "OK" }],
              },
            ],
            usage: { input_tokens: 4, output_tokens: 1, total_tokens: 5 },
          },
        },
      ];
      res.end(
        events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
      );
      return;
    }

    if (req.url?.split("?")[0] === "/v1/messages") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(
        [
          'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_a","type":"message","role":"assistant","content":[],"model":"claude-sonnet-4-5","stop_reason":null,"usage":{"input_tokens":5,"output_tokens":1}}}\n\n',
          'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"OK"}}\n\n',
          'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
          'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}\n\n',
          'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        ].join(""),
      );
      return;
    }

    if (req.url === "/v1/chat/completions") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(
        'data: {"id":"c1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      );
      return;
    }

    if (req.url === "/v1beta/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          models: [
            {
              name: "models/gemini-2.5-pro",
              displayName: "Gemini 2.5 Pro",
              inputTokenLimit: 1_000_000,
              outputTokenLimit: 65_536,
              supportedGenerationMethods: ["generateContent"],
            },
            {
              name: "models/text-embedding-004",
              displayName: "Embed",
              supportedGenerationMethods: ["embedContent"],
            },
          ],
          nextPageToken: "page-2",
        }),
      );
      return;
    }

    if (req.url === "/v1beta/models?pageToken=page-2") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          models: [
            {
              name: "models/gemini-2.5-flash",
              displayName: "Gemini 2.5 Flash",
              supportedGenerationMethods: ["generateContent"],
            },
          ],
        }),
      );
      return;
    }

    res.writeHead(404).end();
  });

  // 1. Anthropic with trailing /v1 normalized + x-api-key mode.
  const anthKeyDraft = resolveCustomProviderDraft(
    {
      name: "Anthropic Key",
      wireApi: "anthropic-messages",
      baseUrl: `${server.url}/v1`,
      apiKey: "sk-ant-key-1",
      authHeader: "x-api-key",
      modelDiscovery: false,
      manualModels: [{ id: "claude-sonnet-4-5" }],
    },
    undefined,
  );
  expect(anthKeyDraft.baseUrl).toBe(server.url);
  const anthKeyProbe = await probeCustomProvider(anthKeyDraft, { mode: "probe" });
  expect(anthKeyProbe.ok).toBe(true);

  // 2. Anthropic with bearer mode sends Authorization: Bearer and NO x-api-key.
  const anthBearerDraft = resolveCustomProviderDraft(
    {
      name: "Anthropic Bearer",
      wireApi: "anthropic-messages",
      baseUrl: `${server.url}/v1`,
      apiKey: "sk-ant-bearer-2",
      authHeader: "bearer",
      modelDiscovery: false,
      manualModels: [{ id: "claude-sonnet-4-5" }],
    },
    undefined,
  );
  const anthBearerProbe = await probeCustomProvider(anthBearerDraft, { mode: "probe" });
  expect(anthBearerProbe.ok).toBe(true);

  // 3. Local keyless openai-completions succeeds without an API key.
  const localDraft = resolveCustomProviderDraft(
    {
      name: "Local Ollama",
      wireApi: "openai-completions",
      baseUrl: `${server.url}/v1`,
      modelDiscovery: false,
      manualModels: [{ id: "llama3" }],
    },
    undefined,
  );
  const localProbe = await probeCustomProvider(localDraft, { mode: "probe" });
  expect(localProbe.ok).toBe(true);

  // 4. Gemini discovery strips models/ prefix, follows nextPageToken, and filters non-chat.
  const geminiDraft = resolveCustomProviderDraft(
    {
      name: "Gemini Relay",
      wireApi: "google-generative-ai",
      baseUrl: server.url,
      apiKey: "AIza-test-key",
      modelDiscovery: true,
    },
    undefined,
  );
  expect(geminiDraft.baseUrl).toBe(`${server.url}/v1beta`);
  const geminiModels = await discoverCustomProviderModels(geminiDraft);
  expect(geminiModels.map((model) => model.id)).toEqual(["gemini-2.5-pro", "gemini-2.5-flash"]);

  // 5. Explicit auth-header-only configs (no apiKey) work without crashing or leaking placeholder headers.
  const responsesHeaderOnly = resolveCustomProviderDraft(
    {
      name: "Responses Api-Key Header",
      wireApi: "openai-responses",
      baseUrl: `${server.url}/v1`,
      headers: [{ name: "api-key", value: "test-placeholder-1" }],
      modelDiscovery: false,
      manualModels: [{ id: "gpt-6-luna" }],
    },
    undefined,
  );
  expect((await probeCustomProvider(responsesHeaderOnly, { mode: "probe" })).ok).toBe(true);

  const completionsHeaderOnly = resolveCustomProviderDraft(
    {
      name: "Completions X-Api-Key Header",
      wireApi: "openai-completions",
      baseUrl: `${server.url}/v1`,
      headers: [{ name: "x-api-key", value: "test-placeholder-2" }],
      modelDiscovery: false,
      manualModels: [{ id: "llama3" }],
    },
    undefined,
  );
  expect((await probeCustomProvider(completionsHeaderOnly, { mode: "probe" })).ok).toBe(true);

  const anthApiKeyHeaderOnly = resolveCustomProviderDraft(
    {
      name: "Anthropic Api-Key Header",
      wireApi: "anthropic-messages",
      baseUrl: `${server.url}/v1`,
      headers: [{ name: "api-key", value: "test-placeholder-3" }],
      modelDiscovery: false,
      manualModels: [{ id: "claude-sonnet-4-5" }],
    },
    undefined,
  );
  expect((await probeCustomProvider(anthApiKeyHeaderOnly, { mode: "probe" })).ok).toBe(true);

  const anthropicCalls = requests.filter((entry) => entry.url?.split("?")[0] === "/v1/messages");
  expect(anthropicCalls[0]?.xApiKey).toBe("sk-ant-key-1");
  expect(anthropicCalls[0]?.authorization).toBeUndefined();
  expect(anthropicCalls[1]?.xApiKey).toBeUndefined();
  expect(anthropicCalls[1]?.authorization).toBe("Bearer sk-ant-bearer-2");
  expect(anthropicCalls[2]?.apiKey).toBe("test-placeholder-3");
  expect(anthropicCalls[2]?.xApiKey).toBeUndefined();
  expect(anthropicCalls[2]?.authorization).toBeUndefined();

  const responsesHeaderCall = requests.find((entry) => entry.url === "/v1/responses");
  expect(responsesHeaderCall?.apiKey).toBe("test-placeholder-1");
  expect(responsesHeaderCall?.authorization).toBeUndefined();

  const completionsHeaderCall = requests.find(
    (entry) => entry.url === "/v1/chat/completions" && entry.xApiKey === "test-placeholder-2",
  );
  expect(completionsHeaderCall).toBeDefined();
  expect(completionsHeaderCall?.authorization).toBeUndefined();

  expect(
    requests.some(
      (entry) => entry.url === "/v1beta/models" && entry.xGoogApiKey === "AIza-test-key",
    ),
  ).toBe(true);
});

test("scrubs secrets from errors, enforces pagination/size/TTL bounds, and cancels on abort", async () => {
  const secretKey = "sk-super-secret-value-9999";
  const secretHeader = "actor-secret-token-8888";
  let calls = 0;
  let mode: "paged" | "oversized" | "error" | "hang" = "paged";
  let abortSeen = false;

  const fetcher: typeof fetch = async (input, init) => {
    calls++;
    const url = input instanceof Request ? input.url : input.toString();
    if (mode === "error") {
      return new Response(
        JSON.stringify({
          error: { message: `Invalid token ${secretKey} and header ${secretHeader}` },
        }),
        { status: 401, headers: { "content-type": "application/json" } },
      );
    }
    if (mode === "oversized") {
      return new Response("x".repeat(2 * 1024 * 1024 + 32), { status: 200 });
    }
    if (mode === "hang") {
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => {
            abortSeen = true;
            reject(new Error("aborted"));
          },
          { once: true },
        );
      });
    }
    if (url.includes("after_id=m1")) {
      return Response.json({ data: [{ id: "m2" }], has_more: false });
    }
    return Response.json({ data: [{ id: "m1" }], has_more: true, last_id: "m1" });
  };

  let clock = 10_000;
  const config: CustomProviderConfig = {
    id: "relay",
    name: "Relay",
    wireApi: "openai-responses",
    baseUrl: "https://relay.example.com/v1",
    apiKey: secretKey,
    headers: [{ name: "x-openai-actor-authorization", value: secretHeader }],
    modelDiscovery: true,
    manualModels: [],
    cachedModels: [],
  };

  const models = createModels();
  models.setProvider(
    createCustomProvider(config, { fetch: fetcher, now: () => clock, ttlMs: 60_000 }),
  );

  // First refresh fetches both pages.
  expect((await models.refresh()).errors.size).toBe(0);
  expect(models.getModels("relay").map((model) => model.id)).toEqual(["m1", "m2"]);
  expect(calls).toBe(2);

  // Within TTL, non-forced refresh skips network.
  clock += 10_000;
  expect((await models.refresh()).errors.size).toBe(0);
  expect(calls).toBe(2);

  // Oversized response fails cleanly while retaining prior models.
  mode = "oversized";
  expect((await models.refresh({ force: true })).errors.size).toBe(1);
  expect(models.getModels("relay").map((model) => model.id)).toEqual(["m1", "m2"]);

  // Error messages scrub secrets completely.
  mode = "error";
  const errorProbe = await probeCustomProvider(config, { mode: "discover", fetch: fetcher });
  expect(errorProbe.ok).toBe(false);
  expect(errorProbe.discoveryError).toContain("[redacted]");
  expect(errorProbe.discoveryError).not.toContain(secretKey);
  expect(errorProbe.discoveryError).not.toContain(secretHeader);

  // Aborted refresh propagates AbortSignal to fetch.
  mode = "hang";
  const controller = new AbortController();
  const pending = models.refresh({ force: true, signal: controller.signal });
  setTimeout(() => controller.abort(), 15);
  expect((await pending).aborted).toBe(true);
  expect(abortSeen).toBe(true);
});

test("CustomProviderService persists 0o600, preserves secrets on edit, isolates corrupt files, and drops stale refreshes", async () => {
  const dir = await makeTempDir();
  const filePath = join(dir, "custom-providers.json");

  let remoteModels = [{ id: "gpt-6.1-sol", display_name: "GPT-6.1 Sol" }];
  let holdRefresh: PromiseWithResolvers<void> | undefined;
  let refreshEntered: PromiseWithResolvers<void> | undefined;
  let online = true;
  const seenHeaders: Array<{ auth: string | null; actor: string | null }> = [];

  const fetcher: typeof fetch = async (_input, init) => {
    const headers = new Headers(init?.headers);
    seenHeaders.push({
      auth: headers.get("authorization"),
      actor: headers.get("x-relay-authorization"),
    });
    if (holdRefresh) {
      refreshEntered?.resolve();
      await holdRefresh.promise;
    }
    if (!online) throw new Error("network down");
    return Response.json({ object: "list", data: remoteModels });
  };

  const openRuntime = () => {
    const layer = CustomProviderService.layerWith({ fetch: fetcher }).pipe(
      Layer.provide(AppPathsService.layer(dir)),
    );
    const runtime = ManagedRuntime.make(layer);
    cleanup.push(() => runtime.dispose());
    return runtime;
  };

  const rt1 = openRuntime();
  const service1 = await rt1.runPromise(CustomProviderService);
  const models1 = createModels();
  await rt1.runPromise(service1.attachCatalog(models1));

  // Save a custom provider with apiKey + secret header + non-secret header + catalogUrl + enabledModelIds.
  const created = await rt1.runPromise(
    service1.save({
      name: "Acme Relay",
      wireApi: "openai-responses",
      baseUrl: "https://relay.example.com/v1",
      modelCatalogUrl: "https://relay.example.com/v1/models",
      apiKey: "sk-fixture-secret-key-9999",
      headers: [
        { name: "x-relay-authorization", value: "fixture-header-token" },
        { name: "X-Region", value: "us-east" },
      ],
      modelDiscovery: true,
      manualModels: [{ id: "gpt-6-luna" }],
      enabledModelIds: ["gpt-6.1-sol"],
    }),
  );

  expect(created.id).toBe("acme-relay");
  expect(created.hasApiKey).toBe(true);
  expect(created.apiKeyPreview).toBe(maskCustomProviderSecret("sk-fixture-secret-key-9999"));
  expect(JSON.stringify(created)).not.toContain("sk-fixture-secret-key-9999");
  expect(JSON.stringify(created)).not.toContain("fixture-header-token");
  expect(created.headers).toEqual([
    {
      name: "x-relay-authorization",
      maskedValue: maskCustomProviderSecret("fixture-header-token"),
      secret: true,
    },
    { name: "X-Region", value: "us-east", secret: false },
  ]);
  expect(isSecretHeaderName("x-relay-authorization")).toBe(true);
  expect(created.discoveredModels.map((model) => model.id)).toEqual(["gpt-6.1-sol"]);
  expect(created.availableModelCount).toBe(2);

  // Verify 0o600 permissions on disk.
  const fileStat = await stat(filePath);
  expect(fileStat.mode & 0o777).toBe(0o600);

  // Partial update omitting optional fields preserves modelCatalogUrl, headers, manualModels, and enabledModelIds.
  seenHeaders.length = 0;
  const partiallyEdited = await rt1.runPromise(
    service1.save({
      id: created.id,
      name: "Acme Partial Rename",
      wireApi: "openai-responses",
      baseUrl: "https://relay.example.com/v1",
    }),
  );
  expect(partiallyEdited.name).toBe("Acme Partial Rename");
  expect(partiallyEdited.modelCatalogUrl).toBe("https://relay.example.com/v1/models");
  expect(partiallyEdited.manualModels).toEqual([{ id: "gpt-6-luna" }]);
  expect(partiallyEdited.enabledModelIds).toEqual(["gpt-6.1-sol"]);
  expect(partiallyEdited.headers).toEqual(created.headers);
  expect(seenHeaders.at(-1)).toEqual({
    auth: "Bearer sk-fixture-secret-key-9999",
    actor: "fixture-header-token",
  });

  // Edit omitting apiKey and using preserveExisting: true retains secrets; null clears catalogUrl & enabledModelIds.
  seenHeaders.length = 0;
  const edited = await rt1.runPromise(
    service1.save({
      id: created.id,
      name: "Acme Renamed",
      wireApi: "openai-responses",
      baseUrl: "https://relay.example.com/v1",
      modelCatalogUrl: null,
      headers: [
        { name: "x-relay-authorization", preserveExisting: true },
        { name: "X-Region", value: "eu-west" },
      ],
      modelDiscovery: true,
      manualModels: [{ id: "gpt-6-luna" }],
      enabledModelIds: null,
    }),
  );
  expect(edited.id).toBe(created.id);
  expect(edited.name).toBe("Acme Renamed");
  expect(edited.hasApiKey).toBe(true);
  expect(edited.modelCatalogUrl).toBeUndefined();
  expect(edited.enabledModelIds).toBeUndefined();
  expect(seenHeaders.at(-1)).toEqual({
    auth: "Bearer sk-fixture-secret-key-9999",
    actor: "fixture-header-token",
  });

  // test() with existingProviderId inherits stored secrets in edit mode.
  seenHeaders.length = 0;
  const tested = await rt1.runPromise(
    service1.test({
      existingProviderId: created.id,
      wireApi: "openai-responses",
      baseUrl: "https://relay.example.com/v1",
      headers: [{ name: "x-relay-authorization", preserveExisting: true }],
      mode: "discover",
    }),
  );
  expect(tested.ok).toBe(true);
  expect(seenHeaders.at(-1)).toEqual({
    auth: "Bearer sk-fixture-secret-key-9999",
    actor: "fixture-header-token",
  });

  // Invalid update fails with typed CoreError InvalidInput and leaves durable bytes untouched.
  const bytesBeforeInvalid = await readFile(filePath, "utf8");
  await expect(
    rt1.runPromise(
      service1.save({
        id: created.id,
        name: "Invalid Key",
        wireApi: "openai-responses",
        baseUrl: "https://relay.example.com/v1",
        apiKey: " has-space ",
      }),
    ),
  ).rejects.toMatchObject({ code: "InvalidInput" });
  expect(await readFile(filePath, "utf8")).toBe(bytesBeforeInvalid);

  // Stale refresh race: start a refresh, delete the provider while held, release refresh -> must not resurrect!
  remoteModels = [{ id: "ghost-model", display_name: "Ghost" }];
  holdRefresh = Promise.withResolvers<void>();
  refreshEntered = Promise.withResolvers<void>();
  const staleRefresh = rt1.runPromise(service1.refresh(created.id)).catch(() => undefined);
  await refreshEntered.promise;
  await rt1.runPromise(service1.remove(created.id));
  holdRefresh.resolve();
  holdRefresh = undefined;
  await staleRefresh;
  expect(await rt1.runPromise(service1.list)).toEqual([]);
  expect(models1.getProvider(created.id)).toBeUndefined();

  // Save again, dispose, go offline, and reopen -> cachedModels immediately resolve synchronously!
  remoteModels = [{ id: "gpt-6.1-sol", display_name: "GPT-6.1 Sol" }];
  const savedForRestart = await rt1.runPromise(
    service1.save({
      name: "Offline Proof",
      wireApi: "openai-responses",
      baseUrl: "https://relay.example.com/v1",
      apiKey: "sk-restart-secret-key",
      modelDiscovery: true,
    }),
  );
  await rt1.dispose();

  online = false;
  const rt2 = openRuntime();
  const service2 = await rt2.runPromise(CustomProviderService);
  const models2 = createModels();
  await rt2.runPromise(service2.attachCatalog(models2));
  expect(models2.getModel(savedForRestart.id, "gpt-6.1-sol")).toBeDefined();
  expect((await models2.getAvailable(savedForRestart.id)).map((model) => model.id)).toEqual([
    "gpt-6.1-sol",
  ]);
  await rt2.dispose();

  // Corrupt file on disk does not break startup and refuses destructive overwrite.
  await writeFile(filePath, "{corrupt-json");
  const rt3 = openRuntime();
  const service3 = await rt3.runPromise(CustomProviderService);
  expect(await rt3.runPromise(service3.list)).toEqual([]);
  await expect(
    rt3.runPromise(
      service3.save({
        name: "Should Not Clobber",
        wireApi: "openai-responses",
        baseUrl: "http://127.0.0.1:8080/v1",
      }),
    ),
  ).rejects.toMatchObject({ code: "StorageCorrupt" });
  expect(await readFile(filePath, "utf8")).toBe("{corrupt-json");

  // Also verify summary helper on arbitrary config.
  const summary = toCustomProviderSummary({
    id: "sum",
    name: "Sum",
    wireApi: "openai-completions",
    baseUrl: "http://127.0.0.1:8080/v1",
    headers: [],
    modelDiscovery: false,
    manualModels: [{ id: "m1" }],
    cachedModels: [],
  });
  expect(summary.keyOptional).toBe(true);
  expect(summary.availableModelCount).toBe(1);
});

test("model discovery follows same-origin redirects, blocks cross-origin redirects, and hardens IPv6 and secret scrubbing", async () => {
  // 1. Shortened IPv6 hextets (0x00fc, 0x0fd0, 0x0fe8) are NOT fc00::/7 or fe80::/10.
  expect(isOwnNetworkUrl("http://[fc00::1]/v1")).toBe(true);
  expect(isOwnNetworkUrl("http://[fd12:3456::1]/v1")).toBe(true);
  expect(isOwnNetworkUrl("http://[fe80::1]/v1")).toBe(true);
  expect(isOwnNetworkUrl("http://[febf::1]/v1")).toBe(true);
  expect(isOwnNetworkUrl("http://[fc::1]/v1")).toBe(false);
  expect(isOwnNetworkUrl("http://[fd0::1]/v1")).toBe(false);
  expect(isOwnNetworkUrl("http://[fe8::1]/v1")).toBe(false);

  // 2. Secret scrubbing matches longer secrets before shorter substrings.
  expect(
    scrubCustomProviderSecrets("Auth failed for sk-tok1-live-secret", [
      "tok1",
      "sk-tok1-live-secret",
    ]),
  ).toBe("Auth failed for [redacted]");

  // 3. Same-origin redirects succeed with redirect: "manual".
  const sameOriginVisited: string[] = [];
  const sameOriginConfig: CustomProviderConfig = {
    id: "anth",
    name: "Anthropic Relay",
    wireApi: "anthropic-messages",
    baseUrl: "https://relay.example.com",
    modelCatalogUrl: "https://relay.example.com/v1/models",
    apiKey: "sk-ant-secret-key",
    headers: [{ name: "x-custom-token", value: "tok-custom-secret" }],
    modelDiscovery: true,
    manualModels: [],
    cachedModels: [],
  };
  const sameOriginModels = await discoverCustomProviderModels(sameOriginConfig, {
    fetch: async (input, init) => {
      const url = input instanceof Request ? input.url : input.toString();
      sameOriginVisited.push(url);
      expect(init?.redirect).toBe("manual");
      if (url === "https://relay.example.com/v1/models") {
        return new Response(null, { status: 302, headers: { location: "/v1/models/" } });
      }
      return Response.json({ data: [{ id: "claude-sonnet-4-5" }] });
    },
  });
  expect(sameOriginVisited).toEqual([
    "https://relay.example.com/v1/models",
    "https://relay.example.com/v1/models/",
  ]);
  expect(sameOriginModels.map((model) => model.id)).toEqual(["claude-sonnet-4-5"]);

  // 4. Cross-origin and scheme-downgrade redirects are rejected without contacting the target.
  for (const location of ["https://evil.example.com/steal", "http://relay.example.com/v1/models"]) {
    const visited: string[] = [];
    await expect(
      discoverCustomProviderModels(sameOriginConfig, {
        fetch: async (input) => {
          const url = input instanceof Request ? input.url : input.toString();
          visited.push(url);
          return new Response(null, { status: 302, headers: { location } });
        },
      }),
    ).rejects.toThrow("模型目录拒绝跨源重定向以保护认证凭据");
    expect(visited).toEqual(["https://relay.example.com/v1/models"]);
  }

  // 5. Redirect loops fail cleanly at the hop cap.
  let hops = 0;
  await expect(
    discoverCustomProviderModels(sameOriginConfig, {
      fetch: async () => {
        hops++;
        return new Response(null, { status: 302, headers: { location: `/loop-${hops}` } });
      },
    }),
  ).rejects.toThrow("模型目录重定向次数过多");
  expect(hops).toBe(6);
});

test("parseRemoteErrorMessage avoids splitting UTF-16 surrogates, discovery enforces Content-Length, and probe propagates caller aborts", async () => {
  const emojiError = parseRemoteErrorMessage(`${"x".repeat(199)}😀overflow`, 500, []);
  expect(emojiError.startsWith("HTTP 500: ")).toBe(true);
  expect(emojiError.isWellFormed()).toBe(true);

  const config: CustomProviderConfig = {
    id: "size-check",
    name: "Size Check",
    wireApi: "openai-responses",
    baseUrl: "https://relay.example.com/v1",
    apiKey: "sk-size-secret",
    headers: [],
    modelDiscovery: true,
    manualModels: [{ id: "gpt-test" }],
    cachedModels: [],
  };

  let cancelled = false;
  await expect(
    discoverCustomProviderModels(config, {
      fetch: async () =>
        new Response(
          new ReadableStream({
            cancel() {
              cancelled = true;
            },
          }),
          { status: 200, headers: { "content-length": String(5 * 1024 * 1024) } },
        ),
    }),
  ).rejects.toThrow("模型列表响应体积超出限制");
  expect(cancelled).toBe(true);

  const controller = new AbortController();
  controller.abort();
  await expect(
    probeCustomProvider(
      { ...config, modelDiscovery: false },
      {
        mode: "probe",
        testModelId: "gpt-test",
        signal: controller.signal,
        fetch: async () => new Response("{}", { status: 200 }),
      },
    ),
  ).rejects.toThrow();

  // validatePersistedCustomProvider honors custom errorCode for save-time validation.
  expect(() =>
    validatePersistedCustomProvider({ ...config, id: "openai" }, undefined, "InvalidInput"),
  ).toThrow(expect.objectContaining({ code: "InvalidInput" }));
});

import { describe, expect, test } from "vite-plus/test";
import type { Credential, CredentialStore } from "@earendil-works/pi-ai";
import { normalizeWebSearchModelId } from "../../../src/shared/web-search.ts";
import { createWebSearchEngine } from "../../../src/service/websearch/index.ts";
import { parseExaMcpBlocks } from "../../../src/service/websearch/providers/exa.ts";
import {
  extractCodexAccountId,
  parseDeepSeekSearchBody,
  parseGeminiGroundingBody,
  parseResponsesSearchBody,
} from "../../../src/service/websearch/providers/native.ts";
import {
  WebSearchProviderError,
  type WebSearchAdapter,
} from "../../../src/service/websearch/providers/types.ts";

function memoryCredentials(initial: Record<string, Credential> = {}): CredentialStore {
  const store = new Map<string, Credential>(Object.entries(initial));
  return {
    async read(provider) {
      return store.get(provider);
    },
    async list() {
      return [...store.entries()].map(([providerId, value]) => ({
        providerId,
        type: value.type,
      }));
    },
    async modify(provider, fn) {
      const next = await fn(store.get(provider));
      if (next === undefined) return store.get(provider);
      store.set(provider, next);
      return next;
    },
    async delete(provider) {
      store.delete(provider);
    },
  };
}

function makeFakeAdapter(
  id: WebSearchAdapter["id"],
  opts: {
    name?: string;
    category?: "search" | "native";
    authSource?: "credential" | "env" | "keyless" | "url" | "none";
    available?: boolean;
    onSearch: WebSearchAdapter["search"];
  },
): WebSearchAdapter {
  return {
    id,
    name: opts.name ?? id,
    category: opts.category ?? "search",
    requiresKey: opts.authSource !== "keyless",
    async availability() {
      return {
        available: opts.available ?? true,
        authSource: opts.authSource ?? "credential",
      };
    },
    search: opts.onSearch,
  };
}

describe("WebSearchEngine routing, failover, and caching", () => {
  test("prioritizes configured/fast search > matching native > other native > keyless fallback", async () => {
    const calls: string[] = [];
    const okResult = (domain: string) => [
      { url: `https://${domain}/doc`, title: domain, domain, snippet: "ok" },
    ];

    const engine = createWebSearchEngine({
      readSettings: async () => ({ provider: "auto" }),
      adapters: [
        makeFakeAdapter("exa", {
          category: "search",
          authSource: "keyless",
          onSearch: async () => {
            calls.push("exa-keyless");
            return okResult("exa.ai");
          },
        }),
        makeFakeAdapter("openai-codex", {
          category: "native",
          authSource: "credential",
          onSearch: async () => {
            calls.push("openai-codex");
            return okResult("openai.com");
          },
        }),
        makeFakeAdapter("google", {
          category: "native",
          authSource: "credential",
          onSearch: async () => {
            calls.push("google");
            return okResult("google.com");
          },
        }),
      ],
    });

    // When chatting on google with no fast search keys, auto prefers matching native provider.
    const r1 = await engine.search(
      { query: "vite plus release" },
      { sessionId: "s1", preferredModelProvider: "google" },
    );
    expect(r1.provider).toBe("google");
    expect(calls).toEqual(["google"]);

    // When chatting on an unsupported model (e.g. local ollama), auto uses other logged-in native provider before keyless Exa.
    const r2 = await engine.search(
      { query: "effect v4 schema" },
      { sessionId: "s2", preferredModelProvider: "ollama" },
    );
    expect(r2.provider).toBe("openai-codex");

    // DeepSeek's standalone search endpoint is fast and token-free, so auto prioritizes it as Tier-1 over LLM-backed native providers.
    const fastEngine = createWebSearchEngine({
      readSettings: async () => ({ provider: "auto" }),
      adapters: [
        makeFakeAdapter("openai-codex", {
          category: "native",
          authSource: "credential",
          onSearch: async () => okResult("openai.com"),
        }),
        makeFakeAdapter("deepseek", {
          category: "native",
          authSource: "credential",
          onSearch: async () => okResult("deepseek.com"),
        }),
      ],
    });
    const r3 = await fastEngine.search(
      { query: "ssd prices" },
      { sessionId: "s3", preferredModelProvider: "openai-codex" },
    );
    expect(r3.provider).toBe("deepseek");
  });

  test("fails over on 429 rate-limit with Retry-After cooldown and respects session affinity", async () => {
    let clock = 1_000_000;
    const hits: string[] = [];
    const engine = createWebSearchEngine({
      now: () => clock,
      readSettings: async () => ({ provider: "auto" }),
      adapters: [
        makeFakeAdapter("tavily", {
          name: "Tavily",
          category: "search",
          authSource: "credential",
          onSearch: async () => {
            hits.push("tavily");
            if (hits.filter((h) => h === "tavily").length === 1) {
              throw new WebSearchProviderError({
                providerId: "tavily",
                kind: "rate_limit",
                status: 429,
                retryAfterMs: 30_000,
                message: "Tavily rate limited (HTTP 429)",
              });
            }
            return [{ url: "https://tavily.com/a", title: "A", domain: "tavily.com" }];
          },
        }),
        makeFakeAdapter("brave", {
          name: "Brave",
          category: "search",
          authSource: "credential",
          onSearch: async () => {
            hits.push("brave");
            return [
              { url: "https://example.com/p?utm_source=1", title: "Dup 1", domain: "example.com" },
              { url: "https://www.example.com/p/", title: "Dup 2", domain: "example.com" },
            ];
          },
        }),
      ],
    });

    const first = await engine.search({ query: "query 1" }, { sessionId: "thread-1" });
    expect(first.provider).toBe("brave");
    expect(first.results).toHaveLength(1); // deduplicated

    // Tavily is cooling down and session-1 stays sticky on Brave.
    const status = await engine.status();
    expect(status.providers.find((p) => p.id === "tavily")?.coolingDownUntil).toBe(1_030_000);

    const second = await engine.search({ query: "query 2" }, { sessionId: "thread-1" });
    expect(second.provider).toBe("brave");
    expect(hits).toEqual(["tavily", "brave", "brave"]);

    // After cooldown expires & session clears, Tavily recovers.
    clock += 31_000;
    engine.clearSession("thread-1");
    const third = await engine.search({ query: "query 3" }, { sessionId: "thread-1" });
    expect(third.provider).toBe("tavily");
  });

  test("never fails over a pinned provider and surfaces auth errors clearly", async () => {
    const engine = createWebSearchEngine({
      readSettings: async () => ({ provider: "tavily" }),
      adapters: [
        makeFakeAdapter("tavily", {
          name: "Tavily",
          onSearch: async () => {
            throw new WebSearchProviderError({
              providerId: "tavily",
              kind: "auth",
              status: 401,
              message: "Tavily authentication failed (HTTP 401)",
            });
          },
        }),
        makeFakeAdapter("exa", {
          name: "Exa",
          authSource: "keyless",
          onSearch: async () => [{ url: "https://exa.ai/1", title: "Exa", domain: "exa.ai" }],
        }),
      ],
    });

    await expect(engine.search({ query: "hello" })).rejects.toThrow("HTTP 401");
  });

  test("coalesces concurrent identical queries and serves cached entries until invalidated", async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const engine = createWebSearchEngine({
      readSettings: async () => ({ provider: "exa" }),
      adapters: [
        makeFakeAdapter("exa", {
          authSource: "keyless",
          onSearch: async () => {
            calls++;
            await gate;
            return [{ url: "https://eta.dev", title: "Eta", domain: "eta.dev" }];
          },
        }),
      ],
    });

    const p1 = engine.search({ query: "Eta docs" });
    const p2 = engine.search({ query: "eta   docs" });
    release();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(calls).toBe(1);
    expect(r1.results).toHaveLength(1);
    expect(r2.results).toHaveLength(1);

    const r3 = await engine.search({ query: "Eta docs" });
    expect(calls).toBe(1);
    expect(r3.cached).toBe(true);

    engine.invalidateCache();
    const r4 = await engine.search({ query: "Eta docs" });
    expect(calls).toBe(2);
    expect(r4.cached).toBe(false);
  });

  test("reuses stored Codex/DeepSeek/Gemini credentials end-to-end and parses provider payloads", async () => {
    const jwtPayload = Buffer.from(
      JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "acct_123" } }),
    ).toString("base64url");
    const fakeCodexJwt = `hdr.${jwtPayload}.sig`;
    expect(extractCodexAccountId(fakeCodexJwt)).toBe("acct_123");

    const creds = memoryCredentials({
      "openai-codex": {
        type: "oauth",
        access: fakeCodexJwt,
        refresh: "ref",
        expires: Date.now() + 60_000,
      },
    });

    let requestedUrl = "";
    let requestedAccount = "";
    const engine = createWebSearchEngine({
      credentials: creds,
      env: {},
      readSettings: async () => ({ provider: "auto" }),
      fetchImpl: async (input, init) => {
        requestedUrl = String(input);
        requestedAccount = new Headers(init?.headers).get("chatgpt-account-id") ?? "";
        const sseBody = [
          `event: response.completed\ndata: ${JSON.stringify({
            type: "response.completed",
            response: {
              output: [
                {
                  type: "message",
                  content: [
                    {
                      type: "output_text",
                      text: "Vite+ unifies Vite, Vitest, and Oxlint into one CLI.",
                      annotations: [
                        {
                          type: "url_citation",
                          url: "https://viteplus.dev/guide/",
                          title: "Vite+ Guide",
                          start_index: 0,
                          end_index: 50,
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          })}`,
        ].join("\n\n");
        return new Response(sseBody, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      },
    });

    const result = await engine.search(
      { query: "Vite+ guide" },
      { preferredModelProvider: "openai-codex" },
    );
    expect(result.provider).toBe("openai-codex");
    expect(requestedUrl).toBe("https://chatgpt.com/backend-api/codex/responses");
    expect(requestedAccount).toBe("acct_123");
    expect(result.results[0]).toMatchObject({
      url: "https://viteplus.dev/guide/",
      title: "Vite+ Guide",
      domain: "viteplus.dev",
    });
  });

  test("parses Exa MCP blocks, Responses JSON, and Gemini grounding chunks cleanly", () => {
    const exaText = [
      "Title: Effect v4\nURL: https://effect.website/docs\nPublished: 2026-06-01\nHighlights:\nTyped errors and layers.",
      "Title: Ignored JS\nURL: javascript:alert(1)\nText: bad",
    ].join("\n\n---\n\n");
    const exaItems = parseExaMcpBlocks(exaText);
    expect(exaItems).toEqual([
      {
        url: "https://effect.website/docs",
        title: "Effect v4",
        domain: "effect.website",
        snippet: "Typed errors and layers.",
        publishedAt: "2026-06-01",
      },
    ]);

    const geminiItems = parseGeminiGroundingBody(
      JSON.stringify({
        candidates: [
          {
            content: { parts: [{ text: "Bun 1.3 adds built-in tools." }] },
            groundingMetadata: {
              groundingChunks: [
                { web: { uri: "https://bun.sh/blog/bun-v1.3", title: "Bun v1.3" } },
              ],
              groundingSupports: [
                { segment: { text: "Bun 1.3 adds built-in tools." }, groundingChunkIndices: [0] },
              ],
            },
          },
        ],
      }),
      5,
    );
    expect(geminiItems).toEqual([
      {
        url: "https://bun.sh/blog/bun-v1.3",
        title: "Bun v1.3",
        domain: "bun.sh",
        snippet: "Bun 1.3 adds built-in tools.",
      },
    ]);

    const responsesItems = parseResponsesSearchBody(
      JSON.stringify({
        output: [
          {
            type: "web_search_call",
            action: {
              sources: [
                {
                  url: "https://api-docs.deepseek.com/",
                  title: "DeepSeek API Docs",
                  snippet: "Supports server-side web search.",
                },
              ],
            },
          },
        ],
      }),
      5,
    );
    expect(responsesItems).toHaveLength(1);
    expect(responsesItems[0]?.domain).toBe("api-docs.deepseek.com");

    // Codex SSE sends response.output_item.done with citations, followed by response.completed with output: [].
    const codexSse = [
      `event: response.output_item.done\ndata: ${JSON.stringify({
        type: "response.output_item.done",
        item: {
          type: "message",
          content: [
            {
              type: "output_text",
              text: "AMD 9800X3D is $429 at Best Buy.",
              annotations: [
                {
                  type: "url_citation",
                  url: "https://www.bestbuy.com/9800x3d",
                  title: "Best Buy 9800X3D",
                  start_index: 0,
                  end_index: 32,
                },
              ],
            },
          ],
        },
      })}`,
      `event: response.completed\ndata: ${JSON.stringify({
        type: "response.completed",
        response: { output: [] },
      })}`,
    ].join("\n\n");
    const codexParsed = parseResponsesSearchBody(codexSse, 5);
    expect(codexParsed).toHaveLength(1);
    expect(codexParsed[0]).toMatchObject({
      url: "https://www.bestbuy.com/9800x3d",
      title: "Best Buy 9800X3D",
      domain: "bestbuy.com",
    });

    // DeepSeek standalone /v1/tools/search JSON response.
    const dsItems = parseDeepSeekSearchBody(
      JSON.stringify({
        type: "text",
        results: [
          {
            title: "AMD 9800X3D 行情",
            url: "https://www.163.com/dy/article/test.html",
            date: "2026-11-09T00:00:00+08:00",
            snippet: "实付约 2878 元",
          },
        ],
      }),
      5,
    );
    expect(dsItems).toEqual([
      {
        url: "https://www.163.com/dy/article/test.html",
        title: "AMD 9800X3D 行情",
        domain: "163.com",
        snippet: "实付约 2878 元",
        publishedAt: "2026-11-09",
      },
    ]);
  });

  test("honors custom per-provider search models, reports active models in status/results, and validates IDs", async () => {
    expect(normalizeWebSearchModelId("gpt-5.6-luna")).toBe("gpt-5.6-luna");
    expect(normalizeWebSearchModelId(" gemini-3-flash-preview ")).toBe("gemini-3-flash-preview");
    expect(normalizeWebSearchModelId("../evil")).toBeUndefined();
    expect(normalizeWebSearchModelId("model?foo=1")).toBeUndefined();
    expect(normalizeWebSearchModelId("model with spaces")).toBeUndefined();
    expect(normalizeWebSearchModelId("")).toBeUndefined();

    const jwtPayload = Buffer.from(
      JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "acct_luna" } }),
    ).toString("base64url");
    const creds = memoryCredentials({
      "openai-codex": {
        type: "oauth",
        access: `hdr.${jwtPayload}.sig`,
        refresh: "ref",
        expires: Date.now() + 60_000,
      },
      google: { type: "api_key", key: "gm-key" },
      openai: { type: "api_key", key: "oa-key" },
    });

    let codexModel = "gpt-5.6-luna";
    const seenRequests: Array<{ url: string; model?: string }> = [];
    const engine = createWebSearchEngine({
      credentials: creds,
      env: {},
      readSettings: async () => ({
        provider: "auto",
        models: {
          "openai-codex": codexModel,
          google: "gemini-3-flash-preview",
          openai: "gpt-5.4-mini",
        },
      }),
      fetchImpl: async (input, init) => {
        const url = String(input);
        const parsedBody =
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as { model?: string })
            : undefined;
        seenRequests.push({ url, model: parsedBody?.model });

        if (url.includes("/codex/responses")) {
          const sse = `event: response.completed\ndata: ${JSON.stringify({
            type: "response.completed",
            response: {
              output: [
                {
                  type: "web_search_call",
                  action: {
                    sources: [{ url: "https://codex.example/a", title: "Codex Hit" }],
                  },
                },
              ],
            },
          })}`;
          return new Response(sse, {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          });
        }
        if (url.includes("generativelanguage.googleapis.com")) {
          return new Response(
            JSON.stringify({
              candidates: [
                {
                  content: { parts: [{ text: "Gemini hit" }] },
                  groundingMetadata: {
                    groundingChunks: [
                      { web: { uri: "https://gemini.example/b", title: "Gemini" } },
                    ],
                  },
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            output: [
              {
                type: "web_search_call",
                action: {
                  sources: [{ url: "https://openai.example/c", title: "OpenAI Hit" }],
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });

    const snap = await engine.status();
    expect(snap.providers.find((p) => p.id === "openai-codex")).toMatchObject({
      defaultModel: "gpt-6-luna",
      model: "gpt-5.6-luna",
    });
    expect(snap.providers.find((p) => p.id === "google")).toMatchObject({
      defaultModel: "gemini-2.5-flash",
      model: "gemini-3-flash-preview",
    });
    expect(snap.providers.find((p) => p.id === "deepseek")?.defaultModel).toBeUndefined();

    const rCodex = await engine.search({ query: "ssd prices", providerOverride: "openai-codex" });
    expect(rCodex.model).toBe("gpt-5.6-luna");
    expect(seenRequests[0]).toEqual({
      url: "https://chatgpt.com/backend-api/codex/responses",
      model: "gpt-5.6-luna",
    });

    // Switching the configured model misses the previous model's cache entry and dispatches the new model.
    codexModel = "gpt-6.2-sol";
    const rCodex2 = await engine.search({ query: "ssd prices", providerOverride: "openai-codex" });
    expect(rCodex2.cached).toBe(false);
    expect(rCodex2.model).toBe("gpt-6.2-sol");
    expect(seenRequests[1]?.model).toBe("gpt-6.2-sol");

    const rGemini = await engine.search({ query: "ssd prices", providerOverride: "google" });
    expect(rGemini.model).toBe("gemini-3-flash-preview");
    expect(seenRequests[2]?.url).toContain("/models/gemini-3-flash-preview:generateContent");

    const rOpenAi = await engine.search({ query: "ssd prices", providerOverride: "openai" });
    expect(rOpenAi.model).toBe("gpt-5.4-mini");
    expect(seenRequests[3]?.model).toBe("gpt-5.4-mini");
  });

  test("aborting the first coalesced caller does not cancel peer callers, and aborts upstream once all callers cancel", async () => {
    let calls = 0;
    let firstStarted!: () => void;
    const onFirstStarted = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let secondStarted!: () => void;
    const onSecondStarted = new Promise<void>((resolve) => {
      secondStarted = resolve;
    });
    let upstreamAbortedCount = 0;
    const engine = createWebSearchEngine({
      readSettings: async () => ({ provider: "exa" }),
      adapters: [
        makeFakeAdapter("exa", {
          authSource: "keyless",
          onSearch: async (_input, ctx) => {
            const callIndex = ++calls;
            ctx.signal?.addEventListener(
              "abort",
              () => {
                upstreamAbortedCount++;
              },
              { once: true },
            );
            if (callIndex === 1) {
              firstStarted();
              await firstGate;
              if (ctx.signal?.aborted) {
                throw new WebSearchProviderError({
                  providerId: "exa",
                  kind: "aborted",
                  message: "Web search cancelled",
                });
              }
              return [{ url: "https://eta.dev/peer", title: "Peer", domain: "eta.dev" }];
            }
            secondStarted();
            return await new Promise((_resolve, reject) => {
              ctx.signal?.addEventListener(
                "abort",
                () =>
                  reject(
                    new WebSearchProviderError({
                      providerId: "exa",
                      kind: "aborted",
                      message: "Web search cancelled",
                    }),
                  ),
                { once: true },
              );
            });
          },
        }),
      ],
    });

    try {
      const controllerA = new AbortController();
      const controllerB = new AbortController();
      const pA = engine.search({ query: "shared query" }, { signal: controllerA.signal });
      await onFirstStarted;
      const pB = engine.search({ query: "shared query" }, { signal: controllerB.signal });
      // Allow pB's readSettings() microtask to join pA's in-flight entry before aborting pA.
      await Promise.resolve();
      await Promise.resolve();
      controllerA.abort();
      await expect(pA).rejects.toMatchObject({ kind: "aborted" });
      expect(upstreamAbortedCount).toBe(0);

      releaseFirst();
      const resultB = await pB;
      expect(resultB.results[0]?.url).toBe("https://eta.dev/peer");
      expect(calls).toBe(1);

      // When every coalesced caller aborts, the shared upstream request must also be cancelled.
      const controllerC = new AbortController();
      const controllerD = new AbortController();
      const pC = engine.search({ query: "cancel all" }, { signal: controllerC.signal });
      await onSecondStarted;
      const pD = engine.search({ query: "cancel all" }, { signal: controllerD.signal });
      await Promise.resolve();
      await Promise.resolve();
      controllerC.abort();
      await expect(pC).rejects.toMatchObject({ kind: "aborted" });
      expect(upstreamAbortedCount).toBe(0);
      controllerD.abort();
      await expect(pD).rejects.toMatchObject({ kind: "aborted" });
      expect(upstreamAbortedCount).toBe(1);
    } finally {
      releaseFirst();
    }
  });

  test("invalidateCache isolates in-flight searches so stale completions neither coalesce nor repopulate cache", async () => {
    let calls = 0;
    let staleStarted!: () => void;
    const onStaleStarted = new Promise<void>((resolve) => {
      staleStarted = resolve;
    });
    let releaseStale!: () => void;
    const staleGate = new Promise<void>((resolve) => {
      releaseStale = resolve;
    });
    const engine = createWebSearchEngine({
      readSettings: async () => ({ provider: "exa" }),
      adapters: [
        makeFakeAdapter("exa", {
          authSource: "keyless",
          onSearch: async () => {
            const attempt = ++calls;
            if (attempt === 1) {
              staleStarted();
              await staleGate;
              return [
                { url: "https://stale.example/old", title: "Stale", domain: "stale.example" },
              ];
            }
            return [{ url: "https://fresh.example/new", title: "Fresh", domain: "fresh.example" }];
          },
        }),
      ],
    });

    try {
      const stalePromise = engine.search({ query: "invalidation race" });
      await onStaleStarted;
      // Settings or credentials changed while the first search is still in flight.
      engine.invalidateCache();

      const fresh = await engine.search({ query: "invalidation race" });
      expect(calls).toBe(2);
      expect(fresh.results[0]?.url).toBe("https://fresh.example/new");

      // Once the stale pre-invalidation search finishes, it must not overwrite the fresh cache entry.
      releaseStale();
      await stalePromise;
      const cached = await engine.search({ query: "invalidation race" });
      expect(cached.cached).toBe(true);
      expect(cached.results[0]?.url).toBe("https://fresh.example/new");
    } finally {
      releaseStale();
    }
  });

  test("isolates cached/coalesced results from caller mutations, keys cache by searxngUrl, and truncates snippets without splitting surrogates", async () => {
    let searxngUrl = "http://localhost:8080";
    let calls = 0;
    const engine = createWebSearchEngine({
      readSettings: async () => ({ provider: "searxng", searxngUrl }),
      adapters: [
        makeFakeAdapter("searxng", {
          authSource: "url",
          onSearch: async (_input, ctx) => {
            calls++;
            // 998 ASCII chars + 🚀 (2 UTF-16 code units) + tail: slicing at 999 would split 🚀.
            return [
              {
                url: `${ctx.searxngUrl}/doc`,
                title: `Result ${calls}`,
                domain: "localhost",
                snippet: `${"a".repeat(998)}🚀${"b".repeat(50)}`,
              },
            ];
          },
        }),
      ],
    });

    const first = await engine.search({ query: "unicode snippet" });
    expect(first.results[0]?.snippet?.isWellFormed()).toBe(true);
    expect(first.results[0]?.snippet).toBe(`${"a".repeat(998)}…`);

    // Mutating the returned result array/object must not corrupt cached entries.
    (first.results[0] as { title: string }).title = "MUTATED";
    const cached = await engine.search({ query: "unicode snippet" });
    expect(cached.cached).toBe(true);
    expect(cached.results[0]?.title).toBe("Result 1");
    expect(calls).toBe(1);

    // Changing searxngUrl must miss the previous instance's cache entry.
    searxngUrl = "http://localhost:9090";
    const nextInstance = await engine.search({ query: "unicode snippet" });
    expect(nextInstance.cached).toBe(false);
    expect(nextInstance.results[0]?.url).toBe("http://localhost:9090/doc");
    expect(calls).toBe(2);
  });
});

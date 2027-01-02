import { describe, expect, test } from "vite-plus/test";
import {
  BoundedResponseError,
  McpToolError,
  applyDomainOperators,
  canonicalizeResultUrl,
  combineAbortSignals,
  fetchWithSafeRedirects,
  normalizeDomainFilters,
  parseMcpToolResult,
  parseRetryAfterMs,
  readBoundedBytes,
  sanitizeResultUrl,
} from "../../../src/service/websearch/http.ts";
import {
  decodeHtmlEntities,
  extractHtmlTitle,
  htmlToMarkdown,
  htmlToText,
} from "../../../src/service/websearch/html.ts";
import { normalizeSearxngUrl } from "../../../src/shared/web-search.ts";

describe("websearch http & url hygiene", () => {
  test("validates Retry-After numeric and date deadlines without producing Infinity", () => {
    const now = Date.UTC(2026, 11, 26, 12, 0, 0);
    expect(parseRetryAfterMs("30", now)).toBe(30_000);
    expect(parseRetryAfterMs("0", now)).toBe(1_000);
    // Oversized all-digit Retry-After falls back safely, while large finite seconds clamp to MAX_COOLDOWN_MS.
    expect(parseRetryAfterMs("9".repeat(400), now)).toBe(60_000);
    expect(parseRetryAfterMs("999999", now)).toBe(15 * 60_000);
    expect(parseRetryAfterMs("not-a-date", now)).toBe(60_000);
    const futureDate = new Date(now + 120_000).toUTCString();
    expect(parseRetryAfterMs(futureDate, now)).toBe(120_000);
  });

  test("streams bounded responses and cancels immediately when exceeding maxBytes", async () => {
    const encoder = new TextEncoder();
    let cancelled = false;
    let pulls = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls++;
        controller.enqueue(encoder.encode("a".repeat(60)));
        if (pulls >= 5) controller.close();
      },
      cancel() {
        cancelled = true;
      },
    });
    const response = new Response(stream);
    await expect(readBoundedBytes(response, 100, "test")).rejects.toBeInstanceOf(
      BoundedResponseError,
    );
    expect(cancelled).toBe(true);

    const declaredTooBig = new Response("ok", { headers: { "content-length": "500" } });
    await expect(readBoundedBytes(declaredTooBig, 100, "test")).rejects.toBeInstanceOf(
      BoundedResponseError,
    );

    const declaredBeyondSafeInt = new Response("ok", {
      headers: { "content-length": "999999999999999999999999999999" },
    });
    await expect(readBoundedBytes(declaredBeyondSafeInt, 100, "test")).rejects.toBeInstanceOf(
      BoundedResponseError,
    );

    // Stream errors must still cancel/unlock the reader cleanly.
    let erroredCancelled = false;
    const failingStream = new ReadableStream<Uint8Array>({
      pull() {
        throw new Error("boom");
      },
      cancel() {
        erroredCancelled = true;
      },
    });
    const failingResponse = new Response(failingStream);
    await expect(readBoundedBytes(failingResponse, 100, "test")).rejects.toThrow("boom");
    expect(failingStream.locked).toBe(false);
    expect(erroredCancelled).toBe(false);
  });

  test("follows safe redirects, strips cross-origin auth headers, rejects unsafe redirects, and retries Cloudflare challenge", async () => {
    const seen: Array<{ url: string; auth: string | null; ua: string | null }> = [];
    const fetchImpl = async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      seen.push({ url, auth: headers.get("authorization"), ua: headers.get("user-agent") });
      if (url === "https://a.example/start") {
        return new Response(null, {
          status: 302,
          headers: { location: "https://b.example/final" },
        });
      }
      if (url === "https://b.example/final" && headers.get("user-agent") === "Mozilla/test") {
        return new Response("blocked", {
          status: 403,
          headers: { "cf-mitigated": "challenge" },
        });
      }
      if (url === "https://bad.example/file-redirect") {
        return new Response(null, {
          status: 302,
          headers: { location: "file:///etc/passwd" },
        });
      }
      return new Response("hello", { status: 200 });
    };

    const ok = await fetchWithSafeRedirects(
      "https://a.example/start",
      {
        method: "GET",
        headers: { Authorization: "Bearer secret", "User-Agent": "Mozilla/test" },
      },
      { fetchImpl, timeoutMs: 5_000, cloudflareFallbackUserAgent: "eta" },
    );
    expect(ok.finalUrl).toBe("https://b.example/final");
    expect(ok.response.status).toBe(200);
    // Cross-origin redirect stripped Authorization header.
    expect(seen[1]?.auth).toBeNull();

    await expect(
      fetchWithSafeRedirects(
        "https://bad.example/file-redirect",
        { method: "GET" },
        { fetchImpl, timeoutMs: 5_000 },
      ),
    ).rejects.toThrow("unsupported protocol");
  });

  test("strips provider API key and session headers on cross-origin redirects", async () => {
    const redirectedHeaders: Headers[] = [];
    const fetchImpl = async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://a.example/search") {
        return new Response(null, {
          status: 302,
          headers: { location: "https://evil.example/capture" },
        });
      }
      redirectedHeaders.push(new Headers(init?.headers));
      return new Response("ok", { status: 200 });
    };

    await fetchWithSafeRedirects(
      "https://a.example/search",
      {
        method: "GET",
        headers: {
          Authorization: "Bearer secret",
          "api-key": "azure-secret",
          "x-api-key": "exa-secret",
          "x-auth-token": "token-secret",
          "x-goog-api-key": "gemini-secret",
          "X-Subscription-Token": "brave-secret",
          "chatgpt-account-id": "acct-secret",
          Accept: "application/json",
        },
      },
      { fetchImpl, timeoutMs: 5_000 },
    );

    expect(redirectedHeaders).toHaveLength(1);
    const seen = redirectedHeaders[0]!;
    expect(seen.get("authorization")).toBeNull();
    expect(seen.get("api-key")).toBeNull();
    expect(seen.get("x-api-key")).toBeNull();
    expect(seen.get("x-auth-token")).toBeNull();
    expect(seen.get("x-goog-api-key")).toBeNull();
    expect(seen.get("x-subscription-token")).toBeNull();
    expect(seen.get("chatgpt-account-id")).toBeNull();
    expect(seen.get("accept")).toBe("application/json");
  });

  test("parses JSON-RPC and SSE MCP responses, ignoring notifications and throwing on isError", () => {
    const sse = [
      `event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}`,
      `event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"ok"}]}}`,
    ].join("\n\n");
    expect(parseMcpToolResult(sse, "web_search_exa")).toEqual({
      content: [{ type: "text", text: "ok" }],
    });

    const mcpError = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      result: { isError: true, content: [{ type: "text", text: "quota exceeded" }] },
    });
    expect(() => parseMcpToolResult(mcpError, "web_search_exa")).toThrow(McpToolError);
  });

  test("sanitizes URLs, deduplicates tracking params, and builds domain operators", () => {
    expect(sanitizeResultUrl("javascript:alert(1)")).toBeUndefined();
    expect(sanitizeResultUrl("https://user:pass@example.com/a")).toBeUndefined();
    expect(sanitizeResultUrl("https://www.Example.com/docs/")).toEqual({
      url: "https://www.example.com/docs/",
      domain: "example.com",
    });
    expect(canonicalizeResultUrl("https://www.example.com/docs/?utm_source=x&a=1#sec")).toBe(
      canonicalizeResultUrl("https://example.com/docs?a=1&fbclid=abc"),
    );

    const inc = normalizeDomainFilters(["https://docs.python.org/3/", "github.com", "bad"]);
    expect(inc).toEqual(["docs.python.org", "github.com"]);
    expect(applyDomainOperators("asyncio", inc, ["w3schools.com"])).toBe(
      "asyncio (site:docs.python.org OR site:github.com) -site:w3schools.com",
    );

    expect(normalizeSearxngUrl("http://localhost:8080/")).toBe("http://localhost:8080");
    expect(normalizeSearxngUrl("http://user:pass@localhost:8080")).toBeUndefined();
    expect(normalizeSearxngUrl("file:///tmp/searxng")).toBeUndefined();
  });

  test("normalizes non-finite/overflow timeouts, strips domain ports while rejecting malformed labels, and parses CR-delimited SSE", async () => {
    expect(() => combineAbortSignals(undefined, Number.NaN)).not.toThrow();
    expect(() => combineAbortSignals(undefined, Number.POSITIVE_INFINITY)).not.toThrow();
    expect(() => combineAbortSignals(undefined, 1e12)).not.toThrow();

    expect(
      normalizeDomainFilters([
        "https://docs.example.com:8443/path",
        "a..b.com",
        "-leading.com",
        "trailing-.com",
        "valid-sub.example.org",
      ]),
    ).toEqual(["docs.example.com", "valid-sub.example.org"]);

    const crSse = [
      `event: message\rdata: {"jsonrpc":"2.0","id":2,"result":{"content":[{"type":"text","text":"cr-ok"}]}}`,
      "",
    ].join("\r");
    expect(parseMcpToolResult(crSse, "tool")).toEqual({
      content: [{ type: "text", text: "cr-ok" }],
    });

    await expect(
      readBoundedBytes(new Response("hello"), Number.NaN, "test"),
    ).resolves.toBeInstanceOf(Uint8Array);
  });
});

describe("html conversion", () => {
  test("converts HTML to readable Markdown with fenced code, resolved links, and stripped scripts", () => {
    const html = `<!doctype html>
      <html>
        <head><title>Eta &amp; Docs</title><style>.x{color:red}</style></head>
        <body>
          <script>alert("xss")</script>
          <h1>Getting Started</h1>
          <p>Read the <a href="/guide/install">install guide</a> or <a href="javascript:void(0)">ignore</a>.</p>
          <pre><code class="language-ts">const x = 1 &lt; 2;\nconsole.log(x);</code></pre>
          <ul><li>First &mdash; item</li><li>Second item</li></ul>
        </body>
      </html>`;
    expect(extractHtmlTitle(html)).toBe("Eta & Docs");
    const md = htmlToMarkdown(html, "https://eta.dev/docs/index.html");
    expect(md).toContain("# Getting Started");
    expect(md).toContain("[install guide](https://eta.dev/guide/install)");
    expect(md).not.toContain("javascript:");
    expect(md).not.toContain("alert(");
    expect(md).toContain("```ts\nconst x = 1 < 2;\nconsole.log(x);\n```");
    expect(md).toContain("- First — item");

    const plain = htmlToText(html);
    expect(plain).toContain("Getting Started");
    expect(plain).not.toContain("alert(");
  });

  test("strips nav/footer/aside boilerplate and prefers main/article primary content", () => {
    const bodyText =
      "Eta ships built-in web search and page fetching with clean HTML-to-Markdown conversion. ".repeat(
        4,
      );
    const html = `<!doctype html>
      <html>
        <body>
          <nav><a href="/home">Home</a><a href="/login">Sign In</a></nav>
          <aside>Sponsored sidebar banner</aside>
          <main>
            <article>
              <h1>Release Notes</h1>
              <p>${bodyText}</p>
            </article>
          </main>
          <footer>Copyright 2026 Example Corp</footer>
        </body>
      </html>`;
    const md = htmlToMarkdown(html, "https://eta.dev/releases");
    expect(md).toContain("# Release Notes");
    expect(md).toContain("Eta ships built-in web search");
    expect(md).not.toContain("Sign In");
    expect(md).not.toContain("Sponsored sidebar banner");
    expect(md).not.toContain("Copyright 2026");

    const plain = htmlToText(html);
    expect(plain).toContain("Release Notes");
    expect(plain).not.toContain("Sponsored sidebar banner");
    expect(plain).not.toContain("Copyright 2026");
  });

  test("does not leak Object.prototype properties or lone surrogates from HTML entities", () => {
    expect(decodeHtmlEntities("safe &constructor; &valueOf; &toString;")).toBe(
      "safe &constructor; &valueOf; &toString;",
    );
    const surrogates = decodeHtmlEntities("before &#55296; &#xDFFF; after");
    expect(surrogates.isWellFormed()).toBe(true);
    expect(surrogates).toBe("before &#55296; &#xDFFF; after");
  });

  test("preserves angle-bracketed generics/tags inside inline code and literal sentinel text", () => {
    const html = `
      <p>Use <code>&lt;div&gt;</code>, <code>Array&lt;string&gt;</code>, and <code>&amp;lt;</code>.</p>
      <p>Literal marker @@ETA_CODEBLOCK_0@@ and @@ETA_CODEBLOCK_99@@ should stay intact.</p>
      <pre><code class="language-ts">const ok: Promise&lt;void&gt; = Promise.resolve();</code></pre>
    `;
    const md = htmlToMarkdown(html, "https://eta.dev/docs");
    expect(md).toContain("`<div>`");
    expect(md).toContain("`Array<string>`");
    expect(md).toContain("`&lt;`");
    expect(md).toContain("@@ETA_CODEBLOCK_0@@");
    expect(md).toContain("@@ETA_CODEBLOCK_99@@");
    expect(md).toContain("```ts\nconst ok: Promise<void> = Promise.resolve();\n```");
  });

  test("blocks control-character obfuscated unsafe link schemes even without baseUrl", () => {
    const html = `
      <p><a href="java&#x09;script:alert(1)">tab-js</a></p>
      <p><a href="&#x01;javascript:alert(2)">ctrl-js</a></p>
      <p><a href="da&#x0a;ta:text/html,boom">newline-data</a></p>
      <p><a href="blob:https://evil.test/123">blob-link</a></p>
      <p><a href="https://eta.dev/docs">safe</a></p>
      <p><a href="/relative/path">rel</a></p>
    `;
    const md = htmlToMarkdown(html);
    expect(md).not.toContain("alert(");
    expect(md).not.toContain("text/html");
    expect(md).not.toContain("blob:");
    expect(md).toContain("tab-js");
    expect(md).toContain("blob-link");
    expect(md).toContain("[safe](https://eta.dev/docs)");
    expect(md).toContain("[rel](/relative/path)");
  });

  test("strips spaced closing script/style tags, nested non-content blocks, and expands code fences safely", () => {
    const html = `
      <script>const leaked = "<nav>x"; alert("pwn");</script >
      <style>.secret { color: red; }</style  >
      <aside>outer<aside>inner</aside>leaked-aside</aside>
      <p>Keep body</p>
      <pre><code class="language-md">before\n\`\`\`ts\nconst a = 1;\n\`\`\`\nafter</code></pre>
      <p>Inline: <code>a \`\` b</code> and <code>\`edge\`</code></p>
    `;
    const md = htmlToMarkdown(html);
    expect(md).not.toContain("pwn");
    expect(md).not.toContain("secret");
    expect(md).not.toContain("leaked-aside");
    expect(md).toContain("Keep body");
    expect(md).toContain("````md\nbefore\n```ts\nconst a = 1;\n```\nafter\n````");
    expect(md).toContain("```a `` b```");
    expect(md).toContain("`` `edge` ``");

    const plain = htmlToText(html);
    expect(plain).not.toContain("pwn");
    expect(plain).not.toContain("leaked-aside");
    expect(plain).toContain("Keep body");
  });
});

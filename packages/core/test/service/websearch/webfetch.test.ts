import { describe, expect, test } from "vite-plus/test";
import { createWebFetchEngine } from "../../../src/service/webfetch/index.ts";
import { formatWebSearchMarkdown } from "../../../src/agent/extension/websearch/index.ts";

describe("WebFetchEngine", () => {
  test("sends format-aware Accept header, converts HTML to Markdown, and extracts title", async () => {
    let seenAccept = "";
    const engine = createWebFetchEngine({
      fetchImpl: async (_url, init) => {
        seenAccept = new Headers(init?.headers).get("accept") ?? "";
        return new Response(
          `<html><head><title>Release Notes</title></head><body><h1>v2.0</h1><p>Added <a href="/docs">docs</a>.</p></body></html>`,
          { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
        );
      },
    });

    const result = await engine.fetch({ url: "https://eta.dev/releases" });
    expect(seenAccept.startsWith("text/markdown")).toBe(true);
    expect(result.details).toMatchObject({
      kind: "web_fetch",
      finalUrl: "https://eta.dev/releases",
      status: 200,
      format: "markdown",
      title: "Release Notes",
      truncated: false,
    });
    const text = result.content[0]?.type === "text" ? result.content[0].text : "";
    expect(text).toContain("# Release Notes");
    expect(text).toContain("[docs](https://eta.dev/docs)");
  });

  test("truncates oversized text content cleanly and rejects binary payloads", async () => {
    const engine = createWebFetchEngine({
      fetchImpl: async (url) => {
        if (String(url).includes("binary")) {
          return new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00]), {
            status: 200,
            headers: { "content-type": "application/pdf" },
          });
        }
        return new Response("x".repeat(5_000), {
          status: 200,
          headers: { "content-type": "text/plain" },
        });
      },
    });

    const truncated = await engine.fetch({ url: "https://eta.dev/long", maxChars: 1_000 });
    expect(truncated.details.truncated).toBe(true);
    const text = truncated.content[0]?.type === "text" ? truncated.content[0].text : "";
    expect(text).toContain("[Content truncated: showing 1000 of 5000 characters]");

    await expect(engine.fetch({ url: "https://eta.dev/binary" })).rejects.toThrow(
      "Unsupported binary content type",
    );
  });

  test("returns prepared image blocks for fetched images", async () => {
    const engine = createWebFetchEngine({
      fetchImpl: async () =>
        new Response(new Uint8Array([137, 80, 78, 71]), {
          status: 200,
          headers: { "content-type": "image/png" },
        }),
    });

    const fetched = await engine.fetch(
      { url: "https://eta.dev/logo.png" },
      {
        processImage: async () => ({
          type: "image" as const,
          data: "AQID",
          mimeType: "image/png",
        }),
      },
    );
    expect(fetched.content[0]).toEqual({
      type: "image",
      data: "AQID",
      mimeType: "image/png",
    });
  });

  test("formats web_search markdown cleanly and enforces aggregate character budget", () => {
    const empty = formatWebSearchMarkdown({
      query: "nothing",
      providerName: "Exa",
      cached: false,
      results: [],
    });
    expect(empty).toContain("No web search results found");

    const hugeResults = Array.from({ length: 20 }, (_, i) => ({
      url: `https://example.com/${i}`,
      title: `Result ${i}`,
      domain: "example.com",
      snippet: "a".repeat(950),
    }));
    const md = formatWebSearchMarkdown({
      query: "huge",
      providerName: "Tavily",
      cached: true,
      results: hugeResults,
    });
    expect(md).toContain("via Tavily (cached)");
    expect(md).toContain("omitted for length");
    expect(md.length).toBeLessThan(12_500);
  });

  test("decodes GBK/GB18030 Chinese HTML pages and currency entities without mojibake", async () => {
    // GBK bytes for "酷睿" (0xbf 0xe1 0xee 0xa3)
    const prefix = Buffer.from(
      '<html><head><meta charset="gbk"><title>CPU</title></head><body><p>Intel ',
      "ascii",
    );
    const gbkKuRui = Buffer.from([0xbf, 0xe1, 0xee, 0xa3]);
    const suffix = Buffer.from(" &yen;1619</p></body></html>", "ascii");
    const body = Buffer.concat([prefix, gbkKuRui, suffix]);

    const engine = createWebFetchEngine({
      fetchImpl: async () =>
        new Response(body, {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
    });

    const fetched = await engine.fetch({ url: "https://detail.zol.com.cn/cpu/test.html" });
    const text = fetched.content[0]?.type === "text" ? fetched.content[0].text : "";
    expect(text).toContain("Intel 酷睿 ¥1619");
  });

  test("sniffs charset from meta http-equiv even when content precedes http-equiv", async () => {
    const prefix = Buffer.from(
      '<html><head><meta content="text/html; charset=gbk" http-equiv="Content-Type"></head><body><p>',
      "ascii",
    );
    const gbkKuRui = Buffer.from([0xbf, 0xe1, 0xee, 0xa3]);
    const suffix = Buffer.from("</p></body></html>", "ascii");
    const body = Buffer.concat([prefix, gbkKuRui, suffix]);

    const engine = createWebFetchEngine({
      fetchImpl: async () =>
        new Response(body, {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
    });

    const fetched = await engine.fetch({ url: "https://legacy.example.cn/item.html" });
    const text = fetched.content[0]?.type === "text" ? fetched.content[0].text : "";
    expect(text).toContain("酷睿");
  });

  test("classifies mid-body abort and timeout errors cleanly", async () => {
    const controller = new AbortController();
    const cancelEngine = createWebFetchEngine({
      fetchImpl: async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(stream) {
              controller.abort();
              stream.error(Object.assign(new Error("aborted"), { name: "AbortError" }));
            },
          }),
          { status: 200, headers: { "content-type": "text/plain" } },
        ),
    });

    await expect(
      cancelEngine.fetch({ url: "https://eta.dev/slow" }, { signal: controller.signal }),
    ).rejects.toThrow("Web fetch cancelled");

    const timeoutEngine = createWebFetchEngine({
      fetchImpl: async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(stream) {
              stream.error(Object.assign(new Error("timed out"), { name: "TimeoutError" }));
            },
          }),
          { status: 200, headers: { "content-type": "text/plain" } },
        ),
    });

    await expect(
      timeoutEngine.fetch({ url: "https://eta.dev/stall", timeoutSeconds: 5 }),
    ).rejects.toThrow("Web fetch timed out after 5s");
  });

  test("truncation never splits a UTF-16 surrogate pair across maxChars", async () => {
    // 999 ASCII chars + 🚀 (2 UTF-16 code units) + tail: cutting at 1000 would split the emoji.
    const payload = `${"a".repeat(999)}🚀${"b".repeat(500)}`;
    const engine = createWebFetchEngine({
      fetchImpl: async () =>
        new Response(payload, {
          status: 200,
          headers: { "content-type": "text/plain; charset=utf-8" },
        }),
    });

    const fetched = await engine.fetch({ url: "https://eta.dev/emoji", maxChars: 1_000 });
    expect(fetched.details.truncated).toBe(true);
    const text = fetched.content[0]?.type === "text" ? fetched.content[0].text : "";
    expect(text.isWellFormed()).toBe(true);
    expect(text).toContain(`[Content truncated: showing 999 of ${payload.length} characters]`);
  });
});
